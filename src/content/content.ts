import { normalize, normalizeWithMap } from "../shared/text.ts";
import { extractPage, type Extraction, type LiveBlock } from "./extract.ts";

declare global { interface Window { __topicJumpLoaded?: boolean } }

const HIGHLIGHT = "topicjump";
let current: Extraction | null = null;
let home: { el: Element; top: number } | null = null;
let lastJumpTop: number | null = null;

const extract = (): Extraction => (current = extractPage(document, location.href));

/** Maps a quote back onto the live text nodes, even when it spans links or bold text. */
function findRange(block: LiveBlock, quote: string): Range | null {
  if (!block.nodes.every((n) => n.isConnected)) return null;
  const { text, map } = normalizeWithMap(block.nodes.map((n) => n.data).join(""));
  const q = normalize(quote);
  const at = q ? text.indexOf(q) : -1;
  if (at < 0) return null;
  const position = (offset: number): [Text, number] => {
    for (const n of block.nodes) {
      if (offset < n.data.length) return [n, offset];
      offset -= n.data.length;
    }
    throw new Error("offset outside block");
  };
  const range = document.createRange();
  range.setStart(...position(map[at]!));
  const [endNode, endOffset] = position(map[at + q.length - 1]!);
  range.setEnd(endNode, endOffset + 1);
  return range;
}

function locate(blockId: string, quote: string): Range | null {
  const search = (e: Extraction) => {
    const preferred = e.live.find((b) => b.id === blockId);
    for (const b of preferred ? [preferred, ...e.live] : e.live) {
      const range = findRange(b, quote);
      if (range) return range;
    }
    return null;
  };
  // Pages that re-render replace their text nodes, so look again before giving up.
  return (current && search(current)) || search(extract());
}

/** The element that scrolls this text: usually the page itself, but many apps scroll an inner panel. */
function scrollerOf(el: Element): Element {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (p.scrollHeight > p.clientHeight + 1 && p.clientHeight > innerHeight / 2 && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
  }
  return document.scrollingElement ?? document.documentElement;
}

function jump(blockId: string, quote: string): boolean {
  const range = locate(blockId, quote);
  if (!range) return false;
  const el = range.startContainer.parentElement!;
  const scroller = scrollerOf(el);
  // Remember where the reader was, but not the spot a previous jump took them to.
  if (!home || home.el !== scroller || (lastJumpTop !== null && Math.abs(scroller.scrollTop - lastJumpTop) > 200)) {
    home = { el: scroller, top: scroller.scrollTop };
  }
  for (let d = el.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
  CSS.highlights.set(HIGHLIGHT, new Highlight(range));
  el.scrollIntoView({ block: "center", behavior: "instant" }); // also scrolls any smaller scroll areas inside
  scroller.scrollBy({ top: range.getBoundingClientRect().top - innerHeight / 3, behavior: "instant" });
  lastJumpTop = scroller.scrollTop;
  return true;
}

if (!window.__topicJumpLoaded) {
  window.__topicJumpLoaded = true;
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === "extract") reply(extract().page);
    else if (msg.type === "address") reply(location.href);
    else if (msg.type === "jump") reply({ ok: jump(msg.blockId, msg.quote) });
    else if (msg.type === "return") {
      CSS.highlights.delete(HIGHLIGHT);
      home?.el.scrollTo({ top: home.top, behavior: "instant" });
      home = lastJumpTop = null;
      reply({ ok: true });
    }
  });
}
