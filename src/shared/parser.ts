/**
 * Emits each object of the top-level "topics" array as soon as its closing brace
 * arrives, so topics can be shown while the reply is still streaming.
 */
export class TopicStreamParser {
  private buffer = "";
  private pos = 0;
  private stack: string[] = [];
  private inString = false;
  private escaped = false;
  private start = -1;
  private onTopic: (value: unknown) => void;

  constructor(onTopic: (value: unknown) => void) { this.onTopic = onTopic; }

  push(delta: string): void {
    this.buffer += delta;
    for (; this.pos < this.buffer.length; this.pos++) {
      const ch = this.buffer[this.pos]!;
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (ch === "\\") this.escaped = true;
        else if (ch === '"') this.inString = false;
        continue;
      }
      if (ch === '"') this.inString = true;
      else if (ch === "{" || ch === "[") {
        if (ch === "{" && this.stack.join("") === "{[") this.start = this.pos;
        this.stack.push(ch);
      } else if (ch === "}" || ch === "]") {
        this.stack.pop();
        if (ch === "}" && this.start >= 0 && this.stack.join("") === "{[") {
          const slice = this.buffer.slice(this.start, this.pos + 1);
          this.start = -1;
          try { this.onTopic(JSON.parse(slice)); } catch { /* the full validator reports this */ }
        }
      }
    }
  }
}
