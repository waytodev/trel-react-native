/**
 * @trel-to/react-native — JS crashes, unhandled rejections, console logs, network spans,
 * navigation breadcrumbs, plus native crash / ANR / app-hang reporting through the Trel Android
 * and iOS SDKs. One native transport: everything shares a session, user and breadcrumb trail.
 *
 * ```ts
 * import * as Trel from "@trel-to/react-native";
 * Trel.init({ apiKey: "trel_sk_…", environment: "production" });
 * ```
 */
import { Batcher } from "./batch";
import { patchConsole } from "./console";
import { describeError, installGlobalErrorHandler, installRejectionTracking, reportToNative, serializeAttributes } from "./errors";
import { isNativeAvailable, TrelNative } from "./native";
import { Navigation } from "./navigation";
import { patchNetwork } from "./network";
import { logRecord, type Level } from "./otlp";

export type TrelLevel = "debug" | "info" | "warn" | "error" | "fatal";

export interface TrelOptions {
  /** Project ingest key (`trel_sk_…`). */
  apiKey: string;
  /** Deployment environment; groups issues and release health. Default `production`. */
  environment?: string;
  /** Release identifier. Defaults to the native app version (`version+build`). */
  release?: string;
  /** Service name shown in Trel. Defaults to the app / bundle id. */
  service?: string;
  /** Ingest base URL. */
  endpoint?: string;
  /** Capture console.* as logs (billed as events). Default `true`; pass `{ minLevel }` to filter. */
  console?: boolean | { minLevel?: TrelLevel; breadcrumbs?: boolean };
  /** HTTP CLIENT spans + `http` breadcrumbs from XHR/fetch. Default `true`. */
  network?: boolean | { breadcrumbs?: boolean; ignoreHosts?: string[] };
  /** `screen <Name>` spans on route change (breadcrumbs are always recorded). Default `false`. */
  screenSpans?: boolean;
  /** Native ANR (Android) / app hang (iOS) detection. Default `true`. */
  enableAnr?: boolean;
  /** Native URLSession / OkHttp instrumentation. Default `false` — JS already covers app traffic. */
  enableNativeNetwork?: boolean;
  /** Print SDK diagnostics. */
  debug?: boolean;
}

const LEVEL_MAP: Record<TrelLevel, Level> = { debug: "DEBUG", info: "INFO", warn: "WARN", error: "ERROR", fatal: "FATAL" };

const batcher = new Batcher();
let started = false;
let sessionId: string | undefined;
let release: string | undefined;
const unpatchers: Array<() => void> = [];

/** Screen tracking helpers (`reactNavigationIntegration`, `expoRouterIntegration`, `onRouteChange`). */
export const navigation = new Navigation(batcher, { screenSpans: false, sessionId: () => sessionId });

export function init(options: TrelOptions): void {
  if (started) return;
  if (!options?.apiKey) throw new Error("@trel-to/react-native: apiKey is required");
  started = true;

  TrelNative.init({
    apiKey: options.apiKey,
    environment: options.environment ?? "production",
    release: options.release,
    service: options.service,
    endpoint: options.endpoint,
    enableAnr: options.enableAnr ?? true,
    enableAppHangs: options.enableAnr ?? true,
    enableNativeNetwork: options.enableNativeNetwork ?? false,
    debug: options.debug ?? false,
  });
  if (isNativeAvailable) {
    TrelNative.getInfo()
      .then((info) => {
        sessionId = info.sessionId || undefined;
        release = info.release || undefined;
      })
      .catch(() => undefined);
  }

  navigation.setScreenSpans(!!options.screenSpans);

  installGlobalErrorHandler((err, fatal) => reportToNative(err, "unhandled", { "trel.fatal_js": fatal }, fatal));
  installRejectionTracking((err) => reportToNative(err, "unhandled", { "trel.unhandled_rejection": true }, false));

  if (options.console !== false) {
    const c = typeof options.console === "object" ? options.console : {};
    unpatchers.push(
      patchConsole(batcher, {
        minLevel: LEVEL_MAP[c.minLevel ?? "debug"],
        breadcrumbs: c.breadcrumbs ?? true,
        sessionId: () => sessionId,
      }),
    );
  }
  if (options.network !== false) {
    const n = typeof options.network === "object" ? options.network : {};
    unpatchers.push(
      patchNetwork(batcher, {
        breadcrumbs: n.breadcrumbs ?? true,
        ignoreHosts: n.ignoreHosts ?? [],
        sessionId: () => sessionId,
      }),
    );
  }
}

/** Reports a handled error. */
export function captureException(error: unknown, attributes?: Record<string, unknown>): void {
  if (!started) return;
  reportToNative(error, "handled", attributes, false);
}

/** Reports a message. `error`/`fatal` become issues; lower levels become log records. */
export function captureMessage(message: string, level: TrelLevel = "info", attributes?: Record<string, unknown>): void {
  if (!started) return;
  if (level === "error" || level === "fatal") {
    const stack = new Error(message).stack ?? `Message: ${message}`;
    TrelNative.captureException("Message", message, stack.replace(/^Error/, "Message"), "handled", serializeAttributes(attributes), false);
  } else {
    log(level, message, attributes);
  }
}

/** Ships a log record (billed as an event). Use `addBreadcrumb` for free context instead. */
export function log(level: TrelLevel, message: string, attributes?: Record<string, unknown>): void {
  if (!started) return;
  const attrs: Record<string, unknown> = { ...(attributes ?? {}) };
  if (sessionId) attrs["session.id"] = sessionId;
  batcher.log(logRecord(Date.now(), LEVEL_MAP[level], message, attrs));
}

export interface Breadcrumb {
  message: string;
  category?: string;
  level?: "debug" | "info" | "warning" | "error";
  data?: Record<string, unknown>;
}

export function addBreadcrumb(breadcrumb: Breadcrumb | string, category = "default", data?: Record<string, unknown>): void {
  if (!started) return;
  const b = typeof breadcrumb === "string" ? { message: breadcrumb, category, data } : breadcrumb;
  TrelNative.addBreadcrumb(b.message, b.category ?? "default", b.level ?? "info", serializeAttributes(b.data));
}

/** Identifies the current user; drives "users affected". Pass `null` to clear. */
export function setUser(user: { id?: string | null; email?: string | null; name?: string | null } | null): void {
  if (!started) return;
  TrelNative.setUser(user?.id ?? null, user?.email ?? null, user?.name ?? null);
}

/** Free-form tag attached to every exception as `trel.tag.<key>` (max 20). */
export function setTag(key: string, value: string | null): void {
  if (!started) return;
  TrelNative.setTag(key, value);
}

/** Pushes JS batches to native and asks native to send now. */
export async function flush(): Promise<boolean> {
  if (!started) return false;
  batcher.flush();
  return TrelNative.flush();
}

/** Current native session id (per app launch), once known. */
export function getSessionId(): string | undefined {
  return sessionId;
}

/** Release the native SDK is reporting (`version+build` unless overridden). */
export function getRelease(): string | undefined {
  return release;
}

/** Wraps an async function so rejections are captured as handled errors and re-thrown. */
export function wrap<T extends (...args: never[]) => Promise<unknown>>(fn: T, attributes?: Record<string, unknown>): T {
  return (async (...args: never[]) => {
    try {
      return await fn(...args);
    } catch (err) {
      captureException(err, attributes);
      throw err;
    }
  }) as T;
}

export { describeError };
