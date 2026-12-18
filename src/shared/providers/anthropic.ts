import Anthropic from "@anthropic-ai/sdk";
import { ProviderError, type Provider } from "../types.ts";

export const anthropicProvider: Provider = {
  async stream(req, onText) {
    // The key belongs to the user and is kept in their own browser, so calling the
    // API straight from the extension page is intended here.
    const client = new Anthropic({ apiKey: req.apiKey, dangerouslyAllowBrowser: true });
    const started = performance.now();
    let ttftMs = 0;
    let text = "";
    try {
      const stream = client.messages.stream(
        {
          model: req.model,
          max_tokens: 16000,
          system: req.system,
          messages: [{ role: "user", content: req.user }],
          output_config: { effort: "low", format: { type: "json_schema", schema: req.schema } },
        },
        { signal: req.signal },
      );
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          if (!ttftMs) ttftMs = performance.now() - started;
          text += event.delta.text;
          onText(event.delta.text);
        }
      }
      const message = await stream.finalMessage();
      if (message.stop_reason === "refusal") throw new ProviderError("Claude declined to outline this page.");
      const u = message.usage;
      return {
        text, ttftMs, totalMs: performance.now() - started,
        usage: {
          inputTokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0),
          outputTokens: u.output_tokens,
          cachedTokens: u.cache_read_input_tokens ?? 0,
        },
      };
    } catch (e) {
      if (e instanceof Anthropic.APIUserAbortError) throw new DOMException("Aborted", "AbortError");
      if (e instanceof Anthropic.AuthenticationError) throw new ProviderError("Anthropic rejected this API key.", 401);
      if (e instanceof Anthropic.RateLimitError) throw new ProviderError("Anthropic rate limit reached. Wait a moment and try again.", 429);
      if (e instanceof Anthropic.APIConnectionError) throw new ProviderError("Could not reach Anthropic. Check your connection.");
      if (e instanceof Anthropic.APIError) throw new ProviderError(`Anthropic error: ${e.message}`, e.status);
      throw e;
    }
  },
};
