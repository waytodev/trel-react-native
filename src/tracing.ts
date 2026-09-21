/**
 * One trace for the process: `app.start` is the root, the visible screen is its child,
 * and HTTP / touch / stall spans parent to the screen.
 */
import type { Batcher } from "./batch";
import { SPAN_KIND_INTERNAL, span, spanId, traceId } from "./otlp";

export interface TraceParent {
  traceId: string;
  parentSpanId: string;
}

interface ScreenSpan {
  name: string;
  spanId: string;
  startMs: number;
}

let trace = "";
let appSpanId = "";
let appStartMs = 0;
let appEnded = false;
let screen: ScreenSpan | null = null;
let batcher: Batcher | null = null;
let sessionId: () => string | undefined = () => undefined;

export function bindTracing(b: Batcher, sid: () => string | undefined): void {
  batcher = b;
  sessionId = sid;
}

export function beginTrace(processStartMs: number): void {
  trace = traceId();
  appSpanId = spanId();
  appStartMs = processStartMs > 0 ? processStartMs : Date.now();
  appEnded = false;
  screen = null;
}

export function currentParent(): TraceParent | null {
  if (!trace) return null;
  return { traceId: trace, parentSpanId: screen?.spanId ?? appSpanId };
}

export function traceIdNow(): string {
  return trace;
}

function attrs(extra: Record<string, unknown>): Record<string, unknown> {
  const sid = sessionId();
  if (sid) extra["session.id"] = sid;
  return extra;
}

/** Closes `app.start`. Cold when the process is still in its first few seconds. */
export function endAppStart(now = Date.now()): void {
  if (!trace || appEnded || !batcher) return;
  appEnded = true;
  const cold = now - appStartMs < 15_000;
  batcher.span(
    span({
      name: "app.start",
      kind: SPAN_KIND_INTERNAL,
      traceId: trace,
      spanId: appSpanId,
      startMs: appStartMs,
      endMs: now,
      ok: true,
      attrs: attrs({ "app.start.type": cold ? "cold" : "warm" }),
    }),
  );
}

export function startScreen(name: string, now = Date.now()): void {
  if (!trace || !batcher || !name) return;
  endScreen(now);
  screen = { name, spanId: spanId(), startMs: now };
}

export function endScreen(now = Date.now(), frame?: { slow: number; frozen: number }): void {
  if (!screen || !batcher || !trace) return;
  const extra: Record<string, unknown> = { "screen.name": screen.name };
  if (frame) {
    extra["ui.frames.slow"] = frame.slow;
    extra["ui.frames.frozen"] = frame.frozen;
  }
  batcher.span(
    span({
      name: `screen ${screen.name}`,
      kind: SPAN_KIND_INTERNAL,
      traceId: trace,
      spanId: screen.spanId,
      parentSpanId: appSpanId,
      startMs: screen.startMs,
      endMs: now,
      ok: true,
      attrs: attrs(extra),
    }),
  );
  screen = null;
}

export function childSpan(input: {
  name: string;
  startMs: number;
  endMs: number;
  ok: boolean;
  kind?: number;
  attrs?: Record<string, unknown>;
}): void {
  const parent = currentParent();
  if (!parent || !batcher) return;
  batcher.span(
    span({
      name: input.name,
      kind: input.kind ?? SPAN_KIND_INTERNAL,
      traceId: parent.traceId,
      spanId: spanId(),
      parentSpanId: parent.parentSpanId,
      startMs: input.startMs,
      endMs: input.endMs,
      ok: input.ok,
      attrs: attrs({ ...(input.attrs ?? {}) }),
    }),
  );
}

export function screenName(): string | undefined {
  return screen?.name;
}
