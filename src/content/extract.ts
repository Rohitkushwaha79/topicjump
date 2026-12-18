import type { PageData } from "../shared/types.ts";

/** A run of inline text, with the live text nodes it came from so a quote can be highlighted. */
export interface LiveBlock { id: string; tag: string; text: string; nodes: Text[] }
export interface Extraction { page: PageData; live: LiveBlock[] }

export const MAX_CHARS = 240_000;

const BLOCK_TAGS = new Set(("ADDRESS ARTICLE ASIDE BLOCKQUOTE BODY CAPTION DD DETAILS DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM " +
  "H1 H2 H3 H4 H5 H6 HEADER HR LI MAIN NAV OL P PRE SECTION SUMMARY TABLE TBODY TD TFOOT TH THEAD TR UL").split(" "));
const SKIP_TAGS = new Set(("SCRIPT STYLE NOSCRIPT TEMPLATE SVG IFRAME OBJECT CANVAS VIDEO AUDIO BUTTON SELECT TEXTAREA INPUT NAV FOOTER " +
  "DIALOG ANNOTATION ANNOTATION-XML").split(" "));
const SKIP_ROLES = new Set(["navigation", "banner", "contentinfo", "search", "dialog", "menu", "toolbar"]);

function pickRoot(doc: Document): Element {
  const size = (el: Element) => el.textContent?.trim().length ?? 0;
  const main = doc.querySelector("main, [role=main]");
  if (main && size(main) > 500) return main;
  const articles = doc.querySelectorAll("article");
  if (articles.length === 1 && size(articles[0]!) > 500) return articles[0]!;
  return doc.body;
}

function isHidden(el: Element): boolean {
  if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return true;
  // Collapsed <details> content counts as readable: the jump opens it.
  if (el.parentElement?.closest("details:not([open])")) return false;
  return typeof el.checkVisibility === "function" && !el.checkVisibility() && getComputedStyle(el).display !== "contents";
}

export function extractPage(doc: Document, url: string): Extraction {
  const root = pickRoot(doc);
  const live: LiveBlock[] = [];
  const headings: PageData["headings"] = [];
  let run: Text[] = [];
  let chars = 0;
  let truncated = false;

  const flush = (owner: Element) => {
    const nodes = run;
    run = [];
    const text = nodes.map((n) => n.data).join("").replace(/\s+/g, " ").trim();
    if (text.length < 2) return;
    if (chars + text.length > MAX_CHARS) { truncated = true; return; }
    chars += text.length;
    const heading = owner.closest("h1,h2,h3,h4,h5,h6");
    const tag = (heading ?? owner).tagName.toLowerCase();
    const id = `b${live.length + 1}`;
    live.push({ id, tag, text, nodes });
    if (heading) headings.push({ blockId: id, text, level: Number(tag[1]) });
  };

  const walk = (el: Element, owner: Element) => {
    for (const child of Array.from(el.childNodes)) {
      if (truncated) return;
      if (child.nodeType === 3) { run.push(child as Text); continue; }
      if (child.nodeType !== 1) continue;
      const c = child as Element;
      const tag = c.tagName.toUpperCase();
      if (tag === "BR") { if (c.nextElementSibling?.tagName === "BR") flush(owner); continue; }
      if (SKIP_TAGS.has(tag) || SKIP_ROLES.has(c.getAttribute("role") ?? "")) continue;
      if (root === doc.body && tag === "ASIDE") continue;
      if (isHidden(c)) continue;
      if (BLOCK_TAGS.has(tag)) {
        flush(owner);
        walk(c, c);
        flush(c);
      } else walk(c, owner);
    }
  };
  walk(root, root);
  flush(root);

  return {
    live,
    page: { title: doc.title.trim(), url, truncated, headings, blocks: live.map(({ id, tag, text }) => ({ id, tag, text })) },
  };
}
