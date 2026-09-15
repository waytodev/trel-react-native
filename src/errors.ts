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

/** `{ type, message, stack }` from anything that was thrown. Stack stays in Hermes/V8 format. */
export function describeError(err: unknown): { type: string; message: string; stack: string } {
  if (err instanceof Error) {
    const type = err.name && err.name !== "Error" ? err.name : (err.constructor?.name || "Error");
    const stack = typeof err.stack === "string" && err.stack ? err.stack : `${type}: ${err.message}`;
    return { type, message: err.message || type, stack };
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

export function installRejectionTracking(onCapture: (err: unknown) => void): void {
  const hermes = g.HermesInternal;
  if (hermes?.enablePromiseRejectionTracker) {
    hermes.enablePromiseRejectionTracker({
      allRejections: true,
      onUnhandled: (_id, error) => onCapture(error),
    });
    return;
  }
  try {
    // JSC / polyfilled Promise: RN ships the `promise` package. Metro resolves this require.
    const req = (globalThis as unknown as { require?: (m: string) => unknown }).require;
    const tracking = req?.("promise/setimmediate/rejection-tracking") as
      | { enable: (o: { allRejections: boolean; onUnhandled: (id: number, error: unknown) => void }) => void }
      | undefined;
    tracking?.enable({ allRejections: true, onUnhandled: (_id, error) => onCapture(error) });
  } catch {
    // no tracker available
  }
}

export function reportToNative(err: unknown, mechanism: "unhandled" | "handled", attrs: Record<string, unknown> | undefined, fatal: boolean): void {
  const { type, message, stack } = describeError(err);
  TrelNative.captureException(type, message, stack, mechanism, serializeAttributes(attrs), fatal);
}
