import { normalize } from "./text.ts";
import type { Block, Topic } from "./types.ts";

export const PAGE_TYPES = [
  "article", "research_paper", "documentation", "policy_terms", "discussion", "reference", "product", "other",
] as const;

export const SECTION_TYPES = [
  "overview", "key_finding", "method_steps", "code_formula", "data_numbers", "warning_caveat", "limitation",
  "definition", "example_case", "obligation_right", "cost_deadline", "answer", "opposing_view", "conclusion",
] as const;

export const MAX_TOPICS = 25;

/**
 * Sent to both providers. It only uses keywords that both support; limits such as
 * the topic count are enforced by validateReply instead.
 */
export const OUTLINE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["page_type", "topics"],
  properties: {
    page_type: { type: "string", enum: [...PAGE_TYPES] },
    topics: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "section_type", "block_id", "anchor_quote", "short_note", "importance"],
        properties: {
          label: { type: "string", description: "Specific topic label, 3-9 words" },
          section_type: { type: "string", enum: [...SECTION_TYPES] },
          block_id: { type: "string", description: "Id of the block containing anchor_quote, e.g. b12" },
          anchor_quote: { type: "string", description: "5-15 consecutive words copied exactly from that block" },
          short_note: { type: "string", description: "6-12 word preview of what the reader will find" },
          importance: { type: "integer", enum: [1, 2, 3], description: "3 = essential" },
        },
      },
    },
  },
};

const TOPIC_KEYS = ["label", "section_type", "block_id", "anchor_quote", "short_note", "importance"];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export class Grounder {
  private byId = new Map<string, { index: number; text: string }>();
  constructor(blocks: Block[]) {
    blocks.forEach((b, index) => this.byId.set(b.id, { index, text: normalize(b.text) }));
  }
  indexOf(id: string): number { return this.byId.get(id)?.index ?? Number.MAX_SAFE_INTEGER; }

  /** Id of the block that really contains the quote, preferring the one the model named. */
  locate(quote: string, claimedId: string): string | null {
    const q = normalize(quote);
    if (!q) return null;
    if (this.byId.get(claimedId)?.text.includes(q)) return claimedId;
    for (const [id, b] of this.byId) if (b.text.includes(q)) return id;
    return null;
  }
}

/** Validates one topic. A correct quote with a wrong block_id is repaired, not rejected. */
export function validateTopic(value: unknown, path: string, grounder: Grounder): { topic?: Topic; errors: string[]; drift: boolean } {
  if (!isObject(value)) return { errors: [`${path}: must be an object`], drift: false };
  const errors: string[] = [];
  for (const key of Object.keys(value)) if (!TOPIC_KEYS.includes(key)) errors.push(`${path}.${key}: unknown property`);
  for (const key of ["label", "section_type", "block_id", "anchor_quote", "short_note"]) {
    const v = value[key];
    if (typeof v !== "string" || !v.trim()) errors.push(`${path}.${key}: must be a non-empty string`);
  }
  if (typeof value.section_type === "string" && !(SECTION_TYPES as readonly string[]).includes(value.section_type)) {
    errors.push(`${path}.section_type: "${value.section_type}" is not one of ${SECTION_TYPES.join(", ")}`);
  }
  if (![1, 2, 3].includes(value.importance as number)) errors.push(`${path}.importance: must be 1, 2 or 3`);
  if (errors.length) return { errors, drift: false };

  const topic = value as unknown as Topic;
  if (normalize(topic.anchor_quote).length < 8) {
    return { errors: [`${path}.anchor_quote: "${topic.anchor_quote}" is too short to identify a passage`], drift: false };
  }
  const found = grounder.locate(topic.anchor_quote, topic.block_id);
  if (!found) {
    return { errors: [`${path}.anchor_quote: "${topic.anchor_quote}" does not appear verbatim in ${topic.block_id} or any other block`], drift: false };
  }
  return { topic: { ...topic, block_id: found }, errors: [], drift: found !== topic.block_id };
}

export interface ValidationResult {
  ok: boolean;
  /** The reply parsed as JSON and matched the schema (quotes may still be wrong). */
  schemaOk: boolean;
  pageType: string | null;
  topics: Topic[];
  totalTopics: number;
  groundedTopics: number;
  driftCount: number;
  errors: string[];
}

export function validateReply(raw: string, grounder: Grounder): ValidationResult {
  const result: ValidationResult = {
    ok: false, schemaOk: false, pageType: null, topics: [], totalTopics: 0, groundedTopics: 0, driftCount: 0, errors: [],
  };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    result.errors.push(`Reply is not valid JSON: ${(e as Error).message}`);
    return result;
  }
  if (!isObject(data)) { result.errors.push("Reply must be a JSON object"); return result; }

  let schemaOk = true;
  const schemaError = (message: string) => { schemaOk = false; result.errors.push(message); };
  for (const key of Object.keys(data)) if (key !== "page_type" && key !== "topics") schemaError(`${key}: unknown property`);
  if ((PAGE_TYPES as readonly unknown[]).includes(data.page_type)) result.pageType = data.page_type as string;
  else schemaError(`page_type: must be one of ${PAGE_TYPES.join(", ")}`);
  if (!Array.isArray(data.topics)) { schemaError("topics: must be an array"); return result; }

  result.totalTopics = data.topics.length;
  if (data.topics.length < 1) schemaError("topics: must contain at least 1 topic");
  if (data.topics.length > MAX_TOPICS) schemaError(`topics: must contain at most ${MAX_TOPICS} topics, got ${data.topics.length}`);

  data.topics.slice(0, MAX_TOPICS).forEach((value, i) => {
    const r = validateTopic(value, `topics[${i}]`, grounder);
    if (r.topic) {
      result.topics.push(r.topic);
      result.groundedTopics++;
      if (r.drift) result.driftCount++;
    } else {
      result.errors.push(...r.errors);
      if (r.errors.some((e) => !e.includes(".anchor_quote: \""))) schemaOk = false;
    }
  });
  result.schemaOk = schemaOk;
  result.ok = result.errors.length === 0;
  return result;
}
