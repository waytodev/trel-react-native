import type { Batcher } from "./batch";
import { addBreadcrumb } from "./breadcrumbs";
import { logRecord, type Level } from "./otlp";
import { activeContext } from "./tracing";

type ConsoleMethod = "debug" | "log" | "info" | "warn" | "error";
const LEVELS: Record<ConsoleMethod, Level> = { debug: "DEBUG", log: "INFO", info: "INFO", warn: "WARN", error: "ERROR" };
const BREADCRUMB_LEVEL: Record<Level, string> = { DEBUG: "debug", INFO: "info", WARN: "warning", ERROR: "error", FATAL: "error" };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Error) && Object.getPrototypeOf(v) === Object.prototype;
}

function format(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

/**
 * Patches console.* → OTLP log records (`trel.source=console`) batched through native, plus a
 * `console` breadcrumb. Same rule as the Node SDK: a trailing plain object becomes attributes.
 */
export function patchConsole(batcher: Batcher, options: { minLevel: Level; breadcrumbs: boolean; sessionId: () => string | undefined }): () => void {
  const originals: Partial<Record<ConsoleMethod, (...args: unknown[]) => void>> = {};
  const order: Level[] = ["DEBUG", "INFO", "WARN", "ERROR", "FATAL"];
  const minIdx = order.indexOf(options.minLevel);
  let inside = false;

  for (const method of Object.keys(LEVELS) as ConsoleMethod[]) {
    const original = console[method] as (...args: unknown[]) => void;
    originals[method] = original;
    console[method] = (...args: unknown[]) => {
      original.apply(console, args);
      if (inside) return;
      inside = true;
      try {
        const level = LEVELS[method];
        if (order.indexOf(level) < minIdx) return;
        let attrs: Record<string, unknown> = {};
        let parts = args;
        const last = args[args.length - 1];
        if (args.length > 1 && isPlainObject(last)) {
          attrs = { ...last };
          parts = args.slice(0, -1);
        }
        const body = parts.map(format).join(" ").slice(0, 8000);
        if (!body) return;
        attrs["trel.source"] = "console";
        const sid = options.sessionId();
        if (sid) attrs["session.id"] = sid;
        batcher.log(logRecord(Date.now(), level, body, attrs, activeContext()));
        if (options.breadcrumbs) {
          addBreadcrumb({ message: body.slice(0, 500), category: "console", level: BREADCRUMB_LEVEL[level] as "debug" | "info" | "warning" | "error" });
        }
      } catch {
        // never break console
      } finally {
        inside = false;
      }
    };
  }

  return () => {
    for (const [method, fn] of Object.entries(originals) as Array<[ConsoleMethod, (...args: unknown[]) => void]>) {
      console[method] = fn;
    }
  };
}
