import { TrelNative } from "./native";

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;

interface ErrorUtilsLike {
  getGlobalHandler?: () => GlobalHandler | undefined;
  setGlobalHandler: (handler: GlobalHandler) => void;
}

interface HermesInternalLike {
  enablePromiseRejectionTracker?: (options: {
    allRejections: boolean;
    onUnhandled: (id: number, error: unknown) => void;
    onHandled?: (id: number) => void;
  }) => void;
}

const g = globalThis as unknown as {
  ErrorUtils?: ErrorUtilsLike;
  HermesInternal?: HermesInternalLike;
  __DEV__?: boolean;
};

export interface DescribedError {
  type: string;
  message: string;
  stack: string;
}

/** `{ type, message, stack }` from anything that was thrown. Stack stays in Hermes/V8 format. */
export function describeError(err: unknown): DescribedError {
  if (err instanceof Error) {
    try {
      const type = String((err.name && err.name !== "Error" ? err.name : err.constructor?.name) || "Error");
      const message = typeof err.message === "string" ? err.message : String(err.message ?? "");
      const stack = typeof err.stack === "string" && err.stack ? err.stack : `${type}: ${message}`;
      return { type, message: message || type, stack };
    } catch {
      return { type: "Error", message: "Unreadable error", stack: "Error: Unreadable error" };
    }
  }
  if (typeof err === "string") return { type: "Error", message: err, stack: `Error: ${err}` };
  let message: string;
  try {
    message = JSON.stringify(err) ?? String(err);
  } catch {
    message = String(err);
  }
  return { type: "Error", message: message.slice(0, 1000), stack: `Error: ${message.slice(0, 1000)}` };
}

/** Walks `error.cause` up to `depth` frames. The outer error itself is not included. */
export function describeCauses(err: unknown, depth = 5): DescribedError[] {
  const out: DescribedError[] = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  for (let i = 0; i < depth; i++) {
    const cause = current && typeof current === "object" ? (current as { cause?: unknown }).cause : undefined;
    if (cause == null || seen.has(cause)) break;
    seen.add(cause);
    out.push(describeError(cause));
    current = cause;
  }
  return out;
}

export function serializeAttributes(attrs: Record<string, unknown> | undefined): string {
  if (!attrs) return "{}";
  try {
    return JSON.stringify(attrs);
  } catch {
    return "{}";
  }
}

export function installGlobalErrorHandler(onCapture: (err: unknown, fatal: boolean) => void): void {
  const errorUtils = g.ErrorUtils;
  if (!errorUtils?.setGlobalHandler) return;
  const previous = errorUtils.getGlobalHandler?.();
  errorUtils.setGlobalHandler((error, isFatal) => {
    try {
      onCapture(error, !!isFatal);
    } catch {
      // never mask the original error
    }
    previous?.(error, isFatal);
  });
}

const pendingRejections = new Map<number, ReturnType<typeof setTimeout>>();

/**
 * Reports a rejection only if it is still unhandled after `graceMs` (the batch window).
 * `onHandled` cancels it, so a `.catch` attached a moment later is not an issue.
 */
export function installRejectionTracking(onCapture: (err: unknown) => void, graceMs = 2000): void {
  const onUnhandled = (id: number, error: unknown) => {
    const existing = pendingRejections.get(id);
    if (existing) clearTimeout(existing);
    pendingRejections.set(
      id,
      setTimeout(() => {
        pendingRejections.delete(id);
        try {
          onCapture(error);
        } catch {
          // never surface SDK failures as app errors
        }
      }, graceMs),
    );
  };
  const onHandled = (id: number) => {
    const timer = pendingRejections.get(id);
    if (timer) clearTimeout(timer);
    pendingRejections.delete(id);
  };
  const hermes = g.HermesInternal;
  if (hermes?.enablePromiseRejectionTracker) {
    hermes.enablePromiseRejectionTracker({ allRejections: true, onUnhandled, onHandled });
    return;
  }
  try {
    // JSC / polyfilled Promise: RN ships the `promise` package. Metro resolves this require.
    const req = (globalThis as unknown as { require?: (m: string) => unknown }).require;
    const tracking = req?.("promise/setimmediate/rejection-tracking") as
      | { enable: (o: { allRejections: boolean; onUnhandled: (id: number, error: unknown) => void; onHandled?: (id: number) => void }) => void }
      | undefined;
    tracking?.enable({ allRejections: true, onUnhandled, onHandled });
  } catch {
    // no tracker available
  }
}

export function reportToNative(err: unknown, mechanism: "unhandled" | "handled", attrs: Record<string, unknown> | undefined, fatal: boolean): void {
  const { type, message, stack } = describeError(err);
  TrelNative.captureException(type, message, stack, mechanism, serializeAttributes(attrs), fatal);
}
