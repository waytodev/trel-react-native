/** OTLP/JSON record builders for the JS half. Resource + envelope are added natively. */

export type Level = "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL";

export const SEVERITY: Record<Level, number> = { DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17, FATAL: 21 };

const MAX_STRING = 32 * 1024;

export function anyValue(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case "boolean":
      return { boolValue: v };
    case "number":
      return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
    case "string":
      return { stringValue: v.slice(0, MAX_STRING) };
    case "bigint":
      return { intValue: v.toString() };
    case "object":
      try {
        return { stringValue: JSON.stringify(v).slice(0, MAX_STRING) };
      } catch {
        return { stringValue: String(v) };
      }
    default:
      return { stringValue: String(v) };
  }
}

export function attributes(map: Record<string, unknown>): Array<{ key: string; value: Record<string, unknown> }> {
  const out: Array<{ key: string; value: Record<string, unknown> }> = [];
  for (const [key, raw] of Object.entries(map)) {
    const value = anyValue(raw);
    if (value) out.push({ key, value });
  }
  return out;
}

function nanos(ms: number): string {
  return `${Math.round(ms)}000000`;
}

export function logRecord(
  timestampMs: number,
  level: Level,
  body: string,
  attrs: Record<string, unknown>,
  link?: { traceId: string; spanId: string } | null,
) {
  const record: Record<string, unknown> = {
    timeUnixNano: nanos(timestampMs),
    severityNumber: SEVERITY[level],
    severityText: level,
    body: { stringValue: body.slice(0, MAX_STRING) },
    attributes: attributes(attrs),
  };
  // Top-level OTLP trace context: links the log to the screen/app trace it happened in.
  if (link?.traceId && link.spanId) {
    record.traceId = link.traceId;
    record.spanId = link.spanId;
  }
  return record;
}

export function span(input: {
  name: string;
  kind: number;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  startMs: number;
  endMs: number;
  ok: boolean;
  attrs: Record<string, unknown>;
}) {
  const record: Record<string, unknown> = {
    traceId: input.traceId,
    spanId: input.spanId,
    name: input.name.slice(0, 256),
    kind: input.kind,
    startTimeUnixNano: nanos(input.startMs),
    endTimeUnixNano: nanos(Math.max(input.startMs, input.endMs)),
    attributes: attributes(input.attrs),
    status: { code: input.ok ? 1 : 2 },
  };
  if (input.parentSpanId) record.parentSpanId = input.parentSpanId;
  return record;
}

export const SPAN_KIND_INTERNAL = 1;
export const SPAN_KIND_CLIENT = 3;

function hex(bytes: number): string {
  let out = "";
  for (let i = 0; i < bytes; i++) out += Math.floor(Math.random() * 256).toString(16).padStart(2, "0");
  return out;
}

export const traceId = () => hex(16);
export const spanId = () => hex(8);
