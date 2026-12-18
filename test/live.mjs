// Maps real pages with a real model in a real browser, then tries every jump.
// Usage: npm run build && node --env-file=.env test/live.mjs <browser executable> <url>...
// It uses a fresh profile in the system temp folder and leaves that folder in place.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer from "puppeteer-core";
import { MODELS, overloadPolicy, PROVIDERS } from "../src/shared/models.ts";
import { generateOutline } from "../src/shared/outline.ts";
import { normalize } from "../src/shared/text.ts";

const [exe, ...urls] = process.argv.slice(2);
const model = MODELS[0];
const content = readFileSync("dist/content.js", "utf8");
const browser = await puppeteer.launch({
  executablePath: exe, headless: false, userDataDir: mkdtempSync(join(tmpdir(), "topicjump-live-")),
  args: ["--no-first-run", "--no-default-browser-check", "--window-size=1200,900"], defaultViewport: null,
});
try {
  for (const url of urls) {
    console.log(`\n=== ${url}`);
    const page = await browser.newPage();
    await page.setBypassCSP(true);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }).catch((e) => console.log("   load:", e.message));
    await new Promise((r) => setTimeout(r, 4000));
    // The content script, with only the extension's message channel replaced.
    await page.evaluate((code) => {
      const channel = {};
      new Function("chrome", code)({ runtime: { onMessage: { addListener: (f) => { channel.listener = f; } } } });
      window.__send = (msg) => new Promise((resolve) => channel.listener(msg, null, resolve));
    }, content);
    const data = await page.evaluate(() => window.__send({ type: "extract" }));
    const words = data.blocks.reduce((n, b) => n + b.text.split(" ").length, 0);
    console.log(`   "${data.title}": ${data.blocks.length} blocks, ${words} words, ${data.headings.length} headings`);
    if (!data.blocks.length) continue;
    let out;
    try {
      out = await generateOutline({ provider: PROVIDERS[model.provider], onOverload: overloadPolicy((m) => console.log("  ", m)), model: model.id, apiKey: process.env.GEMINI_API_KEY, page: data });
    } catch (e) { console.log("   model:", e.message); continue; }
    console.log(`   ${out.topics.length} topics, valid: ${out.ok}, replies: ${out.attempts.map((a) => `${a.model} ${(a.result.totalMs / 1000).toFixed(1)}s`).join(", ")}`);
    for (const a of out.attempts) for (const e of a.validation.errors.slice(0, 3)) console.log("     error:", e.slice(0, 220));
    for (const t of out.topics) {
      const r = await page.evaluate(async (t) => {
        const { ok } = await window.__send({ type: "jump", blockId: t.block_id, quote: t.anchor_quote });
        const range = [...(CSS.highlights.get("topicjump") ?? [])][0];
        const box = range?.getBoundingClientRect();
        return { ok, text: range?.toString(), top: Math.round(box?.top), visible: !!box && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight };
      }, t);
      const good = r.ok && r.visible && normalize(r.text) === normalize(t.anchor_quote);
      console.log(`   ${good ? "ok  " : "BAD "} ${t.section_type.padEnd(15)} ${t.label}${good ? "" : `  ${JSON.stringify(r)}`}`);
    }
  }
} finally {
  await browser.close();
}
