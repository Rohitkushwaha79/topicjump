// Opens a real PDF in the extension's reader, maps it with a real model, then tries every jump.
// Usage: npm run build && node --env-file=.env test/live-pdf.mjs <browser executable> <pdf url> [screenshot folder]
// It uses a fresh profile in the system temp folder and leaves that folder in place.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { MODELS, overloadPolicy, PROVIDERS } from "../src/shared/models.ts";
import { generateOutline } from "../src/shared/outline.ts";

const [exe, url, shots] = process.argv.slice(2);
const work = mkdtempSync(join(tmpdir(), "topicjump-pdf-"));
const ext = join(work, "ext");
cpSync("dist", ext, { recursive: true });
// Stands in for the toolbar click, which gives the extension access to this one site.
const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
manifest.host_permissions.push(`${new URL(url).origin}/*`);
writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));

const browser = await puppeteer.launch({
  executablePath: exe, headless: false, userDataDir: join(work, "profile"), enableExtensions: [ext], defaultViewport: null,
  args: ["--no-first-run", "--no-default-browser-check", "--window-size=1200,900"],
});
try {
  const tab = await browser.newPage();
  await tab.goto(url, { timeout: 60000 }).catch(() => { /* the PDF viewer can report an aborted navigation */ });
  const target = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().endsWith("/background.js"), { timeout: 15000 });
  const worker = await target.worker();
  const started = Date.now();
  const readerId = await worker.evaluate(async (u) => {
    let pdf;
    for (let i = 0; i < 150 && pdf?.status !== "complete"; i++) {
      await new Promise((r) => setTimeout(r, 200));
      pdf = (await chrome.tabs.query({})).find((t) => t.url === u);
    }
    await chrome.scripting.executeScript({ target: { tabId: pdf.id }, files: ["content.js"] });
    const reader = await chrome.tabs.create({ url: chrome.runtime.getURL(`reader.html?tab=${pdf.id}`) });
    while ((await chrome.tabs.get(reader.id)).status !== "complete") await new Promise((r) => setTimeout(r, 50));
    return reader.id;
  }, url);
  const send = (message) => worker.evaluate((id, m) => chrome.tabs.sendMessage(id, m), readerId, message);
  const data = await send({ type: "extract" });
  const reader = await (await browser.waitForTarget((t) => t.url().includes("/reader.html"))).page();
  console.log(`"${data.title}": ${data.blocks.length} blocks, ${data.headings.length} headings, read in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log("status:", await reader.$eval("#status", (e) => e.textContent) || "(none)");
  console.log("headings:", data.headings.map((h) => `${"#".repeat(h.level)} ${h.text}`).join(" | ").slice(0, 1800));
  console.log("sample blocks:");
  for (const b of data.blocks.filter((x) => x.text.length > 200).slice(1, 5)) console.log(`   [${b.tag}] ${b.text.slice(0, 260)} ... ${b.text.slice(-60)}`);

  const out = await generateOutline({
    provider: PROVIDERS[MODELS[0].provider], onOverload: overloadPolicy((m) => console.log("  ", m)), model: MODELS[0].id, apiKey: process.env.GEMINI_API_KEY, page: data,
  });
  console.log(`${out.topics.length} topics, valid: ${out.ok}, replies: ${out.attempts.map((a) => `${a.model} ${(a.result.totalMs / 1000).toFixed(1)}s`).join(", ")}`);
  for (const a of out.attempts) for (const e of a.validation.errors.slice(0, 3)) console.log("   error:", e.slice(0, 220));
  for (const [i, t] of out.topics.entries()) {
    const { ok } = await send({ type: "jump", blockId: t.block_id, quote: t.anchor_quote });
    const seen = await reader.evaluate(() => {
      const range = [...(CSS.highlights.get("topicjump") ?? [])][0];
      const box = range?.getBoundingClientRect();
      return { text: range?.toString(), visible: !!box && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight };
    });
    console.log(`   ${ok && seen.visible ? "ok  " : "BAD "} ${t.section_type.padEnd(15)} ${t.label}  ->  "${seen.text}"`);
    if (shots && i === 2) {
      await reader.bringToFront();
      await new Promise((r) => setTimeout(r, 1200));
      await reader.screenshot({ path: join(shots, "live-pdf.png") });
    }
  }
} finally {
  await browser.close();
}
