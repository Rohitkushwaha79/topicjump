import { extractPage } from "./extract.ts";
import { createJumper } from "./jump.ts";

const PDF_CHUNK = 8 * 2 ** 20; // messages between parts of an extension are limited to 64 MB

const jumper = createJumper(() => extractPage(document, location.href));
const isPdf = document.contentType === "application/pdf" || document.querySelector("body > embed[type='application/pdf']") !== null;
let pdf: Promise<Uint8Array> | null = null;

async function download(cache: RequestCache): Promise<Uint8Array> {
  const res = await fetch(location.href, { cache });
  if (!res.ok) throw new Error(`the site answered ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** The browser's PDF viewer can't be read, but this page may load its own file again (usually from the cache). */
async function pdfChunk(offset: number): Promise<{ size: number; data: string } | { error: string }> {
  try {
    pdf ??= download("default").then((bytes) => (bytes.length ? bytes : download("reload"))); // the cached copy can be empty
    const bytes = await pdf;
    let binary = "";
    const end = Math.min(bytes.length, offset + PDF_CHUNK);
    for (let i = offset; i < end; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, Math.min(end, i + 0x8000)));
    return { size: bytes.length, data: btoa(binary) };
  } catch (e) {
    pdf = null;
    return { error: (e as Error).message };
  }
}

// The panel injects this file only when no earlier copy answers, so there is never more than one listener.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type === "extract") reply({ ...jumper.read().page, isPdf });
  else if (msg.type === "address") reply(location.href);
  else if (msg.type === "jump") reply({ ok: jumper.jump(msg.blockId, msg.quote) });
  else if (msg.type === "return") { jumper.goBack(); reply({ ok: true }); }
  else if (msg.type === "pdf") { void pdfChunk(msg.offset).then(reply); return true; }
  return undefined;
});
