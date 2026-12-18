// Shows a PDF with a real text layer, so its topics can be mapped, jumped to and highlighted.
// The file is opened inside the browser and is not uploaded anywhere.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { MAX_CHARS, type Extraction, type LiveBlock } from "../content/extract.ts";
import { createJumper } from "../content/jump.ts";
import { toParagraphs, type PdfPage } from "./paragraphs.ts";

pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.min.mjs");

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const pagesEl = $("pages");
const empty = (): Extraction => ({ live: [], page: { title: document.title, url: location.href, blocks: [], headings: [], truncated: false } });

let extraction = empty();
let ready: Promise<void> = Promise.resolve();
const jumper = createJumper(() => extraction);

// Registered before anything else runs, so the panel always gets an answer, if need be once the PDF is read.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type === "extract") { void ready.then(() => reply(jumper.read().page)); return true; }
  if (msg.type === "address") reply(location.href);
  else if (msg.type === "jump") reply({ ok: jumper.jump(msg.blockId, msg.quote) });
  else if (msg.type === "return") { jumper.goBack(); reply({ ok: true }); }
  return undefined;
});

const setStatus = (text: string) => { $("status").textContent = text; };

/** Gets the PDF from the tab that is showing it, in pieces that fit in a message. */
async function bytesFromTab(tabId: number): Promise<Uint8Array> {
  let bytes: Uint8Array | null = null;
  for (let offset = 0; !bytes || offset < bytes.length;) {
    const part = await chrome.tabs.sendMessage(tabId, { type: "pdf", offset }) as { size: number; data: string } | { error: string };
    if ("error" in part) throw new Error(part.error);
    const binary = atob(part.data);
    if (!binary.length) throw new Error("the file is empty");
    bytes ??= new Uint8Array(part.size);
    for (let i = 0; i < binary.length; i++) bytes[offset + i] = binary.charCodeAt(i);
    offset += binary.length;
  }
  return bytes;
}

async function show(data: Uint8Array, name: string) {
  const asset = (folder: string) => chrome.runtime.getURL(`pdfjs/${folder}/`);
  const doc = await pdfjs.getDocument({
    data, cMapUrl: asset("cmaps"), cMapPacked: true, standardFontDataUrl: asset("standard_fonts"), wasmUrl: asset("wasm"), iccUrl: asset("iccs"),
  }).promise;
  const info = (await doc.getMetadata().catch(() => null))?.info as { Title?: string } | undefined;
  document.title = info?.Title?.trim() || name;
  $("title").textContent = document.title;
  pagesEl.replaceChildren();

  const width = Math.min(1000, document.documentElement.clientWidth - 32);
  const pages: PdfPage[] = [];
  const spans: HTMLElement[][] = [];
  let chars = 0;
  let truncated = false;
  for (let n = 1; n <= doc.numPages; n++) {
    setStatus(`Reading page ${n} of ${doc.numPages}…`);
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const el = document.createElement("div");
    el.className = "page";
    el.setAttribute("aria-label", `Page ${n}`);
    el.style.width = `${viewport.width}px`;
    el.style.height = `${viewport.height}px`;
    el.style.setProperty("--total-scale-factor", String(viewport.scale));
    pagesEl.append(el);
    drawWhenNear(el, page, viewport);
    if (chars > MAX_CHARS) { truncated = true; continue; }

    const content = await page.getTextContent();
    const layerEl = document.createElement("div");
    layerEl.className = "textLayer";
    el.append(layerEl);
    const layer = new pdfjs.TextLayer({ textContentSource: content, container: layerEl, viewport });
    await layer.render();
    const pieces = content.items.filter((i) => "str" in i);
    spans.push(layer.textDivs);
    pages.push({
      height: page.view[3]! - page.view[1]!,
      pieces: pieces.map((i) => {
        const [a, b, c, d, x, y] = i.transform as [number, number, number, number, number, number];
        return { str: i.str, x, y: y - page.view[1]!, width: i.width, size: Math.hypot(c, d), rotated: Math.abs(b) > Math.abs(a) * 0.1 };
      }),
    });
    chars += pieces.reduce((sum, i) => sum + i.str.length, 0);
  }

  const live: LiveBlock[] = [];
  const headings: Extraction["page"]["headings"] = [];
  for (const { tag, parts } of toParagraphs(pages)) {
    const nodes: Text[] = [];
    for (const part of parts) {
      const span = spans[part.page]?.[part.piece];
      const node = span?.firstChild;
      if (!(node instanceof Text)) continue;
      nodes.push(node);
      if (part.dropHyphen) node.splitText(node.data.trimEnd().length - 1); // the hyphen stays on the page, but not in the text
      else if (part.spaceAfter) {
        const space = document.createTextNode(" ");
        span!.append(space);
        nodes.push(space);
      }
    }
    const text = nodes.map((t) => t.data).join("").replace(/\s+/g, " ").trim();
    if (text.length < 2) continue;
    const id = `b${live.length + 1}`;
    live.push({ id, tag, text, nodes });
    if (/^h\d$/.test(tag)) headings.push({ blockId: id, text, level: Number(tag[1]) });
  }
  extraction = {
    live, page: { title: document.title, url: location.href, truncated, headings, blocks: live.map(({ id, tag, text }) => ({ id, tag, text })) },
  };
  setStatus(live.length ? "" : "This PDF has no text in it, so it is probably a scan. TopicJump can't map scanned pages.");
}

/** Draws a page when it comes near the screen, and frees its memory when it is far away. */
function drawWhenNear(el: HTMLElement, page: pdfjs.PDFPageProxy, viewport: pdfjs.PageViewport) {
  let canvas: HTMLCanvasElement | null = null;
  let task: pdfjs.RenderTask | null = null;
  new IntersectionObserver(([entry]) => {
    if (entry!.isIntersecting && !canvas) {
      const ratio = Math.min(2, devicePixelRatio || 1);
      canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      el.prepend(canvas);
      task = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
      task.promise.catch((e: Error) => { if (e.name !== "RenderingCancelledException") console.warn(e); });
    } else if (!entry!.isIntersecting && canvas) {
      task?.cancel();
      canvas.width = 0;
      canvas.remove();
      canvas = null;
    }
  }, { rootMargin: "1200px 0px" }).observe(el);
}

function open(load: () => Promise<{ data: Uint8Array; name: string }>): Promise<void> {
  extraction = empty();
  setStatus("Opening the PDF…");
  return (ready = load().then(({ data, name }) => show(data, name)).catch((e: Error) => {
    setStatus(e.name === "PasswordException"
      ? "This PDF is protected with a password, so TopicJump can't open it."
      : `This PDF could not be opened (${e.message}). You can download it and open the file here instead.`);
  }));
}

$<HTMLInputElement>("file").onchange = async (event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  await open(async () => ({ data: new Uint8Array(await file.arrayBuffer()), name: file.name }));
  const tab = await chrome.tabs.getCurrent();
  chrome.runtime.sendMessage({ type: "reader-ready", tabId: tab?.id }).catch(() => { /* the panel is closed */ });
};

const source = new URLSearchParams(location.search).get("tab");
if (source) {
  void open(async () => {
    const id = Number(source);
    const address = new URL(await chrome.tabs.sendMessage(id, { type: "address" }) as string);
    return { data: await bytesFromTab(id), name: decodeURIComponent(address.pathname.split("/").pop() || "PDF") };
  });
} else setStatus("Choose a PDF file to read and map it here.");
