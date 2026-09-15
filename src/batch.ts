import { TrelNative } from "./native";

/** Batches records (100 or 2 s) before handing them to the native queue, same as the Node SDK. */
export class Batcher {
  private logs: unknown[] = [];
  private spans: unknown[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly maxSize = 100,
    private readonly delayMs = 2000,
  ) {}

  log(record: unknown): void {
    this.logs.push(record);
    this.schedule(this.logs.length >= this.maxSize);
  }

  span(record: unknown): void {
    this.spans.push(record);
    this.schedule(this.spans.length >= this.maxSize);
  }

  private schedule(now: boolean): void {
    if (now) {
      this.flush();
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), this.delayMs);
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.logs.length) {
      const batch = this.logs;
      this.logs = [];
      try {
        TrelNative.enqueue("logs", JSON.stringify(batch));
      } catch {
        // native missing or serialization failure: drop
      }
    }
    if (this.spans.length) {
      const batch = this.spans;
      this.spans = [];
      try {
        TrelNative.enqueue("traces", JSON.stringify(batch));
      } catch {
        // drop
      }
    }
  }
}
