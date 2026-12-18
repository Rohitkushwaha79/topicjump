import { ProviderError, type Provider, type Usage } from "../types.ts";

const BUSY = "Gemini is overloaded right now. Try again in a minute, or pick another model.";
const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/interactions";

interface GeminiEvent {
  event_type?: string;
  delta?: { type?: string; text?: string };
  interaction?: { status?: string; usage?: Record<string, number> };
  error?: { message?: string };
}

export const geminiProvider: Provider = {
  async stream(req, onText) {
    const started = performance.now();
    const res = await fetch(ENDPOINT, {
      method: "POST",
      signal: req.signal ?? null,
      headers: { "x-goog-api-key": req.apiKey, "content-type": "application/json", "api-revision": "2026-05-20" },
      body: JSON.stringify({
        model: req.model,
        system_instruction: req.system,
        input: req.user,
        stream: true,
        store: false, // do not keep page text as a saved interaction
        generation_config: { thinking_level: "low" },
        response_format: { type: "text", mime_type: "application/json", schema: req.schema },
      }),
    });
    if (!res.ok) throw await httpError(res);

    let ttftMs = 0;
    let text = "";
    let completed = false;
    let usage: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    for await (const data of sseData(res)) {
      if (data === "[DONE]") break;
      const event = JSON.parse(data) as GeminiEvent;
      if (event.event_type === "error") {
        const message = event.error?.message ?? "unknown error";
        // Overload can also arrive after the stream has started, with HTTP status 200.
        const busy = /high demand|overloaded|unavailable|try again/i.test(message);
        throw new ProviderError(busy ? BUSY : `Gemini error: ${message}`, busy ? 503 : undefined);
      }
      if (event.event_type === "step.delta" && event.delta?.type === "text" && event.delta.text) {
        if (!ttftMs) ttftMs = performance.now() - started;
        text += event.delta.text;
        onText(event.delta.text);
      }
      if (event.event_type === "interaction.completed") {
        completed = true;
        const u = event.interaction?.usage ?? {};
        const cached = u.total_cached_tokens ?? 0;
        usage = {
          inputTokens: (u.total_input_tokens ?? 0) - cached,
          outputTokens: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0), // thinking is billed as output
          cachedTokens: cached,
        };
      }
    }
    if (!completed) throw new ProviderError("Gemini's reply ended early. Try again.", 503);
    return { text, usage, ttftMs, totalMs: performance.now() - started };
  },
};

async function httpError(res: Response): Promise<ProviderError> {
  let detail = "";
  try { detail = ((await res.json()) as { error?: { message?: string } }).error?.message ?? ""; } catch { /* not JSON */ }
  if (res.status === 429) return new ProviderError(`Gemini rate limit reached. ${detail}`.trim(), 429);
  if (res.status === 503) return new ProviderError(BUSY, 503);
  if (res.status === 401 || res.status === 403 || /api key/i.test(detail)) return new ProviderError("Gemini rejected this API key.", 401);
  return new ProviderError(`Gemini error ${res.status}: ${detail || res.statusText}`, res.status);
}

async function* sseData(res: Response): AsyncGenerator<string> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).trimEnd();
        buffer = buffer.slice(end + 1);
        if (line.startsWith("data:")) yield line.slice(5).trim();
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
