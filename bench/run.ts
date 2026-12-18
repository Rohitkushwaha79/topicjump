// Runs the frozen task set on every model that has a key (at least two) and writes the results table.
// Usage: npm run bench            all pages
//        npm run bench -- --smoke one short page per model, writes nothing
// Finished pages are saved as it goes. If a provider stays overloaded or a quota runs out,
// run it again later: only the pages that never got a reply are run, never ones with a poor one.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { costUsd, MODELS, PROVIDERS, type ModelInfo } from "../src/shared/models.ts";
import { generateOutline } from "../src/shared/outline.ts";
import { ProviderError, type PageData } from "../src/shared/types.ts";

interface Task { page: string; type: string; questions: { q: string; accept: string[] }[] }
interface Row {
  model: string; page: string; success: boolean; answered: number; questions: number; missed: string[];
  firstSchemaOk: boolean; firstOk: boolean; finalOk: boolean; retried: boolean;
  topics: number; grounded: number; returned: number;
  ttftMs: number; totalMs: number; costUsd: number; inputTokens: number; outputTokens: number;
  errors: string[]; outline: unknown[];
}

const smoke = process.argv.includes("--smoke");
const KEYS = { gemini: process.env.GEMINI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY };
const tasks = (JSON.parse(readFileSync("bench/tasks.json", "utf8")) as Task[]).slice(0, smoke ? 1 : undefined);
const loadPage = (name: string) => JSON.parse(readFileSync(`bench/pages/${name}.json`, "utf8")) as PageData;

/** A question is answered if a jump lands on an accepted block, or at most two blocks above one. */
function answered(task: Task, page: PageData, targets: string[]): boolean[] {
  const index = new Map(page.blocks.map((b, i) => [b.id, i]));
  const landed = targets.map((id) => index.get(id)!);
  return task.questions.map(({ accept }) => accept.some((id) => {
    const at = index.get(id);
    if (at === undefined) throw new Error(`${task.page}: no block ${id}`);
    return landed.some((t) => at - t >= 0 && at - t <= 2);
  }));
}

async function runOne(model: ModelInfo, task: Task): Promise<Row | null> {
  const page = loadPage(task.page);
  const blank: Row = {
    model: model.id, page: task.page, success: false, answered: 0, questions: task.questions.length, missed: task.questions.map((q) => q.q),
    firstSchemaOk: false, firstOk: false, finalOk: false, retried: false, topics: 0, grounded: 0, returned: 0,
    ttftMs: 0, totalMs: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, errors: [], outline: [],
  };
  for (let wait = 1; ; wait++) {
    try {
      const out = await generateOutline({ provider: PROVIDERS[model.provider], model: model.id, apiKey: KEYS[model.provider]!, page });
      const first = out.attempts[0]!;
      const hits = answered(task, page, out.topics.map((t) => t.block_id));
      const count = hits.filter(Boolean).length;
      return {
        ...blank, success: out.ok && count >= 2, answered: count, missed: task.questions.filter((_, i) => !hits[i]).map((q) => q.q),
        firstSchemaOk: first.validation.schemaOk, firstOk: first.validation.ok, finalOk: out.ok, retried: out.attempts.length > 1,
        topics: out.topics.length, grounded: first.validation.groundedTopics, returned: first.validation.totalTopics,
        ttftMs: first.result.ttftMs, totalMs: out.attempts.reduce((n, a) => n + a.result.totalMs, 0),
        costUsd: out.attempts.reduce((n, a) => n + costUsd(model, a.result.usage), 0),
        inputTokens: out.usage.inputTokens + out.usage.cachedTokens, outputTokens: out.usage.outputTokens,
        errors: out.attempts.flatMap((a) => a.validation.errors), outline: out.topics,
      };
    } catch (e) {
      const status = e instanceof ProviderError ? e.status : undefined;
      if (status === 401) throw e;
      // Rate limits and overload are the account's limits, not the model's answer: wait and start the page again.
      if ((status === 429 || status === 503 || status === 529) && wait <= 5) {
        console.log(`   ${(e as Error).message.slice(0, 200)} Waiting ${wait * 20}s.`);
        await new Promise((r) => setTimeout(r, wait * 20_000));
        continue;
      }
      console.log(`   No reply: ${(e as Error).message.slice(0, 300)}`);
      return null;
    }
  }
}

const candidates = MODELS.filter((m) => !m.unbenchmarked);
const models = candidates.filter((m) => KEYS[m.provider]);
for (const m of candidates) if (!KEYS[m.provider]) console.log(`Skipping ${m.name}: no key in .env`);
if (models.length < 2) {
  console.log("Add a Gemini key to .env (it covers two models), or both keys for all three.");
  process.exit(1);
}

const FILE = "bench/results/results.json";
const date = new Date().toISOString().slice(0, 10);
const rows: Row[] = !smoke && existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as { rows: Row[] }).rows : [];
const save = () => { if (!smoke) writeFileSync(FILE, JSON.stringify({ date, rows }, null, 1)); };
let unfinished = 0;
// Models run side by side, so a slow one does not hold up the others. Each does one page at a time.
await Promise.all(models.map(async (model) => {
  for (const task of tasks) {
    if (rows.some((r) => r.model === model.id && r.page === task.page)) continue;
    const r = await runOne(model, task);
    if (!r) { unfinished++; continue; }
    rows.push(r);
    save();
    console.log(`${r.success ? "pass" : "FAIL"}  ${model.name.padEnd(17)} ${task.page.padEnd(26)} ${r.answered}/${r.questions} answered, ${r.topics} topics, ` +
      `${r.retried ? "retried, " : ""}${(r.ttftMs / 1000).toFixed(1)}s / ${(r.totalMs / 1000).toFixed(1)}s, $${r.costUsd.toFixed(5)}`);
    for (const e of r.errors.slice(0, 3)) console.log(`        ${e}`);
  }
}));

if (unfinished) {
  console.log(`\n${unfinished} page runs got no reply. Run the benchmark again later to finish them.`);
  process.exit(2);
}

const pct = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}% (${n}/${of})` : "n/a");
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2 : 0;
};
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const seconds = (v: number[]) => `${(median(v) / 1000).toFixed(1)} s`;

const columns = models.map((m) => rows.filter((r) => r.model === m.id));
const line = (name: string, f: (rs: Row[]) => string) => `| ${name} | ${columns.map(f).join(" | ")} |`;
const baseline = tasks.map((t) => {
  const page = loadPage(t.page);
  return answered(t, page, page.headings.map((h) => h.blockId)).filter(Boolean).length;
});
const questionCount = sum(tasks.map((t) => t.questions.length));
const table = [
  `| Metric | ${models.map((m) => m.name).join(" | ")} |`,
  `| :--- | ${models.map(() => "---:").join(" | ")} |`,
  line("**Task success**", (r) => pct(r.filter((x) => x.success).length, r.length)),
  line("Reader questions answered", (r) => pct(sum(r.map((x) => x.answered)), sum(r.map((x) => x.questions)))),
  line("**Valid JSON, first reply**", (r) => pct(r.filter((x) => x.firstSchemaOk).length, r.length)),
  line("Fully valid (JSON and quotes), first reply", (r) => pct(r.filter((x) => x.firstOk).length, r.length)),
  line("Fully valid after one retry", (r) => pct(r.filter((x) => x.finalOk).length, r.length)),
  line("Quotes found on the page, first reply", (r) => pct(sum(r.map((x) => x.grounded)), sum(r.map((x) => x.returned)))),
  line("**Latency**, first text (median)", (r) => seconds(r.filter((x) => x.ttftMs).map((x) => x.ttftMs))),
  line("**Latency**, complete (median)", (r) => seconds(r.filter((x) => x.totalMs).map((x) => x.totalMs))),
  line("**Cost** per page (average)", (r) => `$${(sum(r.map((x) => x.costUsd)) / r.length).toFixed(5)}`),
  line("Cost, all pages", (r) => `$${sum(r.map((x) => x.costUsd)).toFixed(4)}`),
].join("\n");
const summary = `${table}\n\nOne run per page and model on ${date}, ${tasks.length} pages, ${questionCount} reader questions. ` +
  `For comparison, the pages' own headings answered ${pct(sum(baseline), questionCount)} of the same questions.`;
console.log(`\n${summary}`);

if (!smoke) {
  writeFileSync("bench/results/table.md", `${summary}\n`);
  const readme = readFileSync("README.md", "utf8");
  writeFileSync("README.md", readme.replace(/(<!-- results:start -->)[\s\S]*(<!-- results:end -->)/, (_m, a: string, b: string) => `${a}\n${summary}\n${b}`));
  console.log("\nSaved bench/results/ and updated README.md");
}
