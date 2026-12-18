export interface Block { id: string; tag: string; text: string }

export interface PageData {
  title: string;
  url: string;
  blocks: Block[];
  headings: { blockId: string; text: string; level: number }[];
  /** True when the page was longer than the limit and its end was left out. */
  truncated: boolean;
  /** The tab shows a PDF in the browser's own viewer, which extensions can't read. */
  isPdf?: boolean;
}

export interface Topic {
  label: string;
  section_type: string;
  block_id: string;
  anchor_quote: string;
  short_note: string;
  importance: number;
}

export interface Usage { inputTokens: number; outputTokens: number; cachedTokens: number }

export interface StreamRequest {
  apiKey: string;
  model: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface StreamResult { text: string; usage: Usage; ttftMs: number; totalMs: number }

export interface Provider {
  stream(req: StreamRequest, onText: (delta: string) => void): Promise<StreamResult>;
}

export class ProviderError extends Error {
  status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}
