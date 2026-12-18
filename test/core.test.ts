import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { extractPage } from "../src/content/extract.ts";
import { toParagraphs, type Piece } from "../src/reader/paragraphs.ts";
import { generateOutline } from "../src/shared/outline.ts";
import { TopicStreamParser } from "../src/shared/parser.ts";
import { Grounder, validateReply } from "../src/shared/schema.ts";
import { normalizeWithMap } from "../src/shared/text.ts";
import { ProviderError, type PageData, type Provider } from "../src/shared/types.ts";

const page: PageData = {
  title: "T", url: "https://example.com", headings: [], truncated: false,
  blocks: [
    { id: "b1", tag: "p", text: "The model\u2019s accuracy  drops on small datasets." },
    { id: "b2", tag: "p", text: "Cancel within 14 days to receive a full refund." },
  ],
};
const topic = (over = {}) => ({
  label: "Refund window", section_type: "cost_deadline", block_id: "b2",
  anchor_quote: "Cancel within 14 days", short_note: "How long you have to cancel", importance: 3, ...over,
});
const reply = (...topics: object[]) => JSON.stringify({ page_type: "policy_terms", topics });

function mockProvider(replies: string[]): Provider & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    prompts,
    async stream(req, onText) {
      prompts.push(req.user);
      const text = replies[prompts.length - 1]!;
      for (const ch of text) onText(ch);
      return { text, ttftMs: 1, totalMs: 2, usage: { inputTokens: 10, outputTokens: 5, cachedTokens: 0 } };
    },
  };
}

test("normalisation folds quotes and spaces and maps back to the source", () => {
  const { text, map } = normalizeWithMap("  A\u2019s  B");
  assert.equal(text, "a's b");
  assert.deepEqual(map, [2, 3, 4, 5, 7]);
});

test("parser emits each topic as it completes, even with brackets inside strings", () => {
  const seen: unknown[] = [];
  const parser = new TopicStreamParser((t) => seen.push(t));
  const json = reply(topic({ label: 'odd } ] " \\ label' }), topic());
  const cut = json.indexOf("},{") + 1;
  for (const ch of json.slice(0, cut)) parser.push(ch);
  assert.equal(seen.length, 1);
  parser.push(json.slice(cut));
  assert.deepEqual(seen, JSON.parse(json).topics);
});

test("validator accepts a good reply and repairs a wrong block id", () => {
  const r = validateReply(reply(topic(), topic({ anchor_quote: "model's accuracy drops" })), new Grounder(page.blocks));
  assert.equal(r.ok, true);
  assert.equal(r.topics[1]!.block_id, "b1");
  assert.equal(r.driftCount, 1);
});

test("validator reports bad JSON, bad enums and invented quotes", () => {
  const g = new Grounder(page.blocks);
  assert.match(validateReply('{"page_type":', g).errors[0]!, /not valid JSON/);
  assert.equal(validateReply(reply(topic({ section_type: "nope" })), g).schemaOk, false);
  const invented = validateReply(reply(topic({ anchor_quote: "never on this page" })), g);
  assert.equal(invented.schemaOk, true);
  assert.equal(invented.ok, false);
});

test("a failed reply is retried once with the validator's errors", async () => {
  const provider = mockProvider([reply(topic({ anchor_quote: "never on this page" })), reply(topic())]);
  const out = await generateOutline({ provider, model: "m", apiKey: "k", page });
  assert.equal(out.ok, true);
  assert.equal(provider.prompts.length, 2);
  assert.match(provider.prompts[1]!, /"never on this page" does not appear verbatim/);
});

test("there is never a second retry, and verified topics survive", async () => {
  const bad = reply(topic(), topic({ anchor_quote: "never on this page" }));
  const provider = mockProvider([bad, bad, reply(topic())]);
  const out = await generateOutline({ provider, model: "m", apiKey: "k", page });
  assert.equal(provider.prompts.length, 2);
  assert.equal(out.ok, false);
  assert.deepEqual(out.topics.map((t) => t.anchor_quote), ["Cancel within 14 days"]);
});

test("a reply cut off by overload is asked again on the backup model, keeping topics already found", async () => {
  const models: string[] = [];
  const provider: Provider = {
    async stream(req, onText) {
      models.push(req.model);
      const text = reply(topic(), topic({ anchor_quote: "accuracy drops on small" }));
      if (models.length === 1) { onText(text.slice(0, text.indexOf("},{") + 5)); throw new ProviderError("busy", 503); }
      onText(text);
      return { text, ttftMs: 1, totalMs: 2, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 } };
    },
  };
  const shown: string[] = [];
  const out = await generateOutline({ provider, model: "a", apiKey: "k", page, onTopic: (x) => shown.push(x.anchor_quote), onOverload: async () => "b" });
  assert.deepEqual(models, ["a", "b"]);
  assert.deepEqual(shown, ["Cancel within 14 days", "accuracy drops on small"]);
  assert.equal(out.ok, true);
  await assert.rejects(generateOutline({ provider: { stream: async () => { throw new ProviderError("busy", 503); } }, model: "a", apiKey: "k", page }), /busy/);
});

test("PDF text becomes paragraphs and headings, without running headers", () => {
  const line = (str: string, y: number, x = 100, size = 10): Piece => ({ str, x, y, size, width: str.length * 5, rotated: false });
  const pages = [1, 2, 3].map((n) => ({
    height: 800,
    pieces: [
      line(`Journal of Tests, page ${n}`, 780),
      line("2 Main Results", 700, 100, 12),
      line(`Page ${n} reports that the accuracy of our new method is far higher for trans-`, 670),
      line("lation tasks than it was before, in every one of the languages that we tried.", 658),
      line("A second paragraph starts after a larger gap and says something else entirely.", 630),
      line(String(n), 30, 300),
    ],
  }));
  const text = (p: { parts: { page: number; piece: number; spaceAfter: boolean; dropHyphen: boolean }[] }) => p.parts
    .map((x) => { const s = pages[x.page]!.pieces[x.piece]!.str; return x.dropHyphen ? s.slice(0, -1) : s + (x.spaceAfter ? " " : ""); }).join("");
  const out = toParagraphs(pages);
  assert.equal(out.length, 9);
  assert.deepEqual(out.slice(0, 3).map((p) => p.tag), ["h2", "p", "p"]);
  assert.match(text(out[1]!), /far higher for translation tasks/);
});

test("extraction keeps inline text together and skips navigation and hidden text", () => {
  const html = `<title>Doc</title><body><nav>Menu</nav><h2>Fees</h2><div>You pay <b>$5</b> a <a href="#">month</a>.<p>Second</p></div>
    <p hidden>secret</p><script>x()</script></body>`;
  const { page: p } = extractPage(new JSDOM(html).window.document, "https://example.com");
  assert.deepEqual(p.blocks.map((b) => b.text), ["Fees", "You pay $5 a month.", "Second"]);
  assert.deepEqual(p.headings, [{ blockId: "b1", text: "Fees", level: 2 }]);
});
