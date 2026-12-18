// End-to-end check in a real Chromium browser, with the model's reply mocked.
// Usage: npm run build && node test/browser.mjs <browser executable> [screenshot folder]
// It uses a fresh profile in the system temp folder and leaves that folder in place.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer from "puppeteer-core";

const [exe, shots] = process.argv.slice(2);
const work = mkdtempSync(join(tmpdir(), "topicjump-"));
const ext = join(work, "ext");
cpSync(resolve("dist"), ext, { recursive: true });
// Automation can't click the toolbar icon, so this copy is granted the local test page directly.
const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
manifest.host_permissions.push("http://127.0.0.1/*");
writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));

const filler = (n) => Array.from({ length: 25 }, (_, i) => `<p>Filler ${n}.${i} keeps the page long, so that scrolling is needed to reach anything useful below.</p>`).join("");
const html = `<!doctype html><title>Test article</title><style>p{max-width:600px;margin:60px auto;font:18px/1.6 serif}</style>
<main><p>Our team spent a year on this, and the opening has no headings at all.</p>${filler(1)}
<p>We found that the new method is <b>twice as fast</b> as the <a href="#">old one</a>, but only on small inputs.</p>${filler(2)}
<details><summary>Fine print</summary><p>You must cancel within 14 days or you will be charged the full price.</p></details></main>`;
let pdf;
const server = createServer((req, res) => {
  const isPdf = req.url === "/paper.pdf";
  res.setHeader("content-type", isPdf ? "application/pdf" : "text/html");
  res.end(isPdf ? pdf : html);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;

const browser = await puppeteer.launch({
  executablePath: exe, headless: false, userDataDir: join(work, "profile"), enableExtensions: [ext],
  args: ["--no-first-run", "--no-default-browser-check", "--window-size=1200,900"],
});
try {
  const page = await browser.newPage();
  await page.goto(url);
  const swTarget = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().endsWith("/background.js"), { timeout: 15000 });
  const worker = await swTarget.worker();
  const panel = await browser.newPage();
  const problems = [];
  panel.on("pageerror", (e) => problems.push(e.message));
  panel.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  await panel.setViewport({ width: 380, height: 800 });

  // Mocked Gemini stream: the first reply contains an invented quote, the second is right.
  const topic = (label, section_type, anchor_quote, importance = 2) =>
    ({ label, section_type, block_id: "b1", anchor_quote, short_note: "Short preview of what is there", importance });
  const good = [
    topic("New method is twice as fast", "key_finding", "is twice as fast as the old one", 3),
    topic("Cancel within 14 days", "cost_deadline", "cancel within 14 days or you will be charged"),
  ];
  const bad = [good[0], topic("Invented", "warning_caveat", "this was never on the page")];
  const bodies = [];
  await panel.setRequestInterception(true);
  panel.on("request", (req) => {
    if (!req.url().includes("generativelanguage")) return void req.continue();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (req.method() === "OPTIONS") return void req.respond({ status: 200, headers });
    bodies.push(JSON.parse(req.postData()));
    const json = JSON.stringify({ page_type: "article", topics: bodies.length === 1 ? bad : good });
    const events = json.match(/.{1,40}/gs).map((text) => ({ event_type: "step.delta", index: 0, delta: { type: "text", text } }));
    events.push({ event_type: "interaction.completed", interaction: { status: "completed", usage: { total_input_tokens: 900, total_output_tokens: 120, total_thought_tokens: 30 } } });
    const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
    void req.respond({ status: 200, contentType: "text/event-stream", headers, body });
  });
  await panel.goto(`chrome-extension://${new URL(swTarget.url()).host}/panel.html`);
  const waitStatus = (part) =>
    panel.waitForFunction((p) => document.querySelector("#status").textContent.includes(p), { timeout: 10000, polling: 100 }, part).catch(async () => {
      const seen = await panel.evaluate(() => `${document.querySelector("#status").textContent} | ${document.querySelector("#page-title").textContent}`);
      throw new Error(`Expected "${part}" but the panel says: ${seen} | open pages: ${browser.targets().map((t) => t.url()).join(", ")}`);
    });

  await waitStatus("Click the TopicJump icon"); // the panel has started, and has no page access yet
  await worker.evaluate(async (u) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === u);
    await chrome.runtime.sendMessage({ type: "activated", tabId: tab.id });
  }, url);
  await waitStatus("no headings");
  console.log("ok  page is read, and the no-heading message is shown");

  await panel.click("#run");
  await waitStatus("Add your Gemini API key");
  await panel.type("#key-gemini", "test-key");
  await panel.click("#save-keys");
  await waitStatus("Keys saved");
  await panel.click("#settings-toggle");
  console.log("ok  a missing key is explained, and a key can be saved");

  await panel.click("#run");
  await waitStatus("The retry passed validation");
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].store, false);
  assert.match(bodies[1].input, /"this was never on the page" does not appear verbatim/);
  assert.deepEqual(await panel.$$eval("#topics .label", (els) => els.map((e) => e.textContent)),
    ["New method is twice as fast", "Cancel within 14 days"]);
  console.log("ok  a failed reply is retried once with the error |", await panel.$eval("#stats", (e) => e.textContent));
  if (shots) await panel.screenshot({ path: join(shots, "panel.png") });

  // A single-page site changes its address without loading a new page: the topics must stay.
  await page.evaluate(() => history.pushState({}, "", "#section"));
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(await panel.$$eval("#topics .label", (els) => els.length), 2);
  console.log("ok  topics stay when the address changes without a new page");

  const highlighted = () => page.evaluate(() =>
    [...(CSS.highlights.get("topicjump") ?? [])].map((r) => ({ text: r.toString(), top: r.getBoundingClientRect().top })));
  const rows = await panel.$$("#topics button");
  await rows[0].evaluate((b) => b.click());
  await panel.waitForSelector("#return:not([hidden])");
  let [mark] = await highlighted();
  assert.equal(mark.text, "is twice as fast as the old one");
  assert.ok(mark.top > 0 && mark.top < 800, `highlight at ${mark.top}`);
  if (shots) { await page.bringToFront(); await page.screenshot({ path: join(shots, "page.png") }); }
  console.log("ok  a jump highlights a quote that spans bold text and a link");

  await rows[1].evaluate((b) => b.click());
  await page.waitForFunction(() => document.querySelector("details").open);
  [mark] = await highlighted();
  assert.equal(mark.text, "cancel within 14 days or you will be charged");
  await panel.$eval("#return", (b) => b.click());
  await page.waitForFunction(() => scrollY === 0 && !CSS.highlights.has("topicjump"));
  console.log("ok  a jump opens collapsed details, and Return restores the first position");

  // The same article as a PDF, shown in the browser's own viewer and then in TopicJump's reader.
  const source = await browser.newPage();
  await source.setContent(html.replace("<details>", "<details open>"));
  pdf = Buffer.from(await source.pdf());
  await source.goto(`${url}paper.pdf`).catch(() => { /* the PDF viewer can report an aborted navigation */ });
  await worker.evaluate(async (u) => {
    let tab;
    for (let i = 0; i < 50 && tab?.status !== "complete"; i++) {
      await new Promise((r) => setTimeout(r, 200));
      tab = (await chrome.tabs.query({})).find((t) => t.url === u);
    }
    await chrome.runtime.sendMessage({ type: "activated", tabId: tab.id });
  }, `${url}paper.pdf`);
  await waitStatus("This is a PDF");
  await panel.$eval("#run", (b) => b.click());
  const readerTarget = await browser.waitForTarget((t) => t.url().includes("/reader.html"), { timeout: 10000 });
  const reader = await readerTarget.page();
  reader.on("pageerror", (e) => problems.push(`reader: ${e.message}`));
  await waitStatus("no headings");
  await panel.$eval("#run", (b) => b.click());
  await waitStatus("2 topics, each checked");
  for (const [i, quote] of ["is twice as fast as the old one", "cancel within 14 days or you will be charged"].entries()) {
    await panel.$$eval("#topics button", (els, n) => els[n].click(), i);
    await reader.waitForFunction((q) => {
      const range = [...(CSS.highlights.get("topicjump") ?? [])][0];
      const top = range?.getBoundingClientRect().top;
      return range?.toString().replace(/\s+/g, " ").includes(q) && top > 0 && top < innerHeight;
    }, { timeout: 5000, polling: 100 }, quote);
  }
  if (shots) { await reader.bringToFront(); await new Promise((r) => setTimeout(r, 800)); await reader.screenshot({ path: join(shots, "reader.png") }); }
  console.log("ok  a PDF opens in the reader, is mapped, and its jumps are highlighted");

  writeFileSync(join(work, "local.pdf"), pdf);
  await (await reader.$("#file")).uploadFile(join(work, "local.pdf"));
  await waitStatus("no headings"); // the panel dropped the old topics and read the new file
  console.log("ok  a PDF file from the computer opens, and the panel follows");

  assert.deepEqual(problems, []);
  console.log("ok  no console errors");
} finally {
  await browser.close();
  server.close();
}
