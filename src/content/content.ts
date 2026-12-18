import { normalize, normalizeWithMap } from "../shared/text.ts";
import { extractPage, type Extraction, type LiveBlock } from "./extract.ts";

declare global { interface Window { __topicJumpLoaded?: boolean } }

const HIGHLIGHT = "topicjump";
let current: Extraction | null = null;
let returnY: number | null = null;
let lastJumpY: number | null = null;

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

function jump(blockId: string, quote: string): boolean {
  const range = locate(blockId, quote);
  if (!range) return false;
  // Remember where the reader was, but not the spot a previous jump took them to.
  if (returnY === null || (lastJumpY !== null && Math.abs(window.scrollY - lastJumpY) > 200)) returnY = window.scrollY;
  const el = range.startContainer.parentElement!;
  for (let d = el.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
  CSS.highlights.set(HIGHLIGHT, new Highlight(range));
  el.scrollIntoView({ block: "center", behavior: "instant" }); // also scrolls any inner scroll area
  const limit = document.documentElement.scrollHeight - innerHeight;
  const target = Math.max(0, Math.min(limit, window.scrollY + range.getBoundingClientRect().top - innerHeight / 3));
  window.scrollTo({ top: target, behavior: "instant" });
  lastJumpY = target;
  return true;
}

if (!window.__topicJumpLoaded) {
  window.__topicJumpLoaded = true;
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === "extract") reply(extract().page);
    else if (msg.type === "jump") reply({ ok: jump(msg.blockId, msg.quote) });
    else if (msg.type === "return") {
      CSS.highlights.delete(HIGHLIGHT);
      if (returnY !== null) window.scrollTo({ top: returnY, behavior: "instant" });
      returnY = lastJumpY = null;
      reply({ ok: true });
    }
  });
}
