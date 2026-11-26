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
import { createElement, type ReactNode } from "react";
import { Batcher } from "./batch";
import { installBreadcrumbs, type Crumb } from "./breadcrumbs";
import { ErrorBoundary, withErrorBoundary } from "./boundary";
import { installCapture } from "./capture";
import { patchConsole } from "./console";
import { describeCauses, describeError, installGlobalErrorHandler, installRejectionTracking, serializeAttributes } from "./errors";
import { guard, isNativeAvailable, TrelNative } from "./native";
import { Navigation } from "./navigation";
import { patchNetwork } from "./network";
import { logRecord, type Level } from "./otlp";
import { activeContext, beginTrace, bindTracing, childSpan, closeForCrash, endAppStart } from "./tracing";
import { TouchBoundary, withTouch } from "./touch";

export type TrelLevel = "debug" | "info" | "warn" | "error" | "fatal";

export interface TrelEvent {
  type: string;
  message: string;
  stack: string;
  mechanism: "unhandled" | "handled";
  fatal: boolean;
  attributes: Record<string, unknown>;
}

export interface Breadcrumb {
  message: string;
  category?: string;
  level?: "debug" | "info" | "warning" | "error";
  data?: Record<string, unknown>;
}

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
  /**
   * Capture console.* as logs (billed as events). Default `true`. `minLevel` sets the lowest level
   * shipped as a log (lower levels still become free breadcrumbs); `ignore` drops messages that
   * contain a string or match a RegExp (no log, no breadcrumb).
   */
  console?: boolean | { minLevel?: TrelLevel; breadcrumbs?: boolean; ignore?: Array<string | RegExp> };
  /** HTTP CLIENT spans + `http` breadcrumbs from XHR/fetch. Default `true`. */
  network?: boolean | { breadcrumbs?: boolean; ignoreHosts?: string[] };
  /** `screen <Name>` spans on route change. Default `true` so HTTP spans parent to the screen. */
  screenSpans?: boolean;
  /** Native ANR (Android) / app hang (iOS) detection. Default `true`. */
  enableAnr?: boolean;
  /** Native URLSession / OkHttp instrumentation. Default `false` — JS already covers app traffic. */
  enableNativeNetwork?: boolean;
  /** Screenshot on unhandled errors. Default `true`. `maskAllText` blacks out text before encode. */
  screenshot?: boolean | { maskAllText?: boolean };
  /** Session replay. Default off (`sampleRate: 0`). */
  replay?: { sampleRate?: number; maskAllText?: boolean };
  /** Hermes sampling profiler, attached to screen traces. Default `0` (off). */
  profilesSampleRate?: number;
  /** Drop or edit an event before it is sent. Native crashes do not pass through this hook. */
  beforeSend?: (event: TrelEvent) => TrelEvent | null;
  /** Drop or edit a breadcrumb before it is stored. */
  beforeBreadcrumb?: (breadcrumb: Breadcrumb) => Breadcrumb | null;
  /** Return false to skip the screenshot for this event. */
  beforeScreenshot?: (event: TrelEvent) => boolean;
  /** Print SDK diagnostics. */
  debug?: boolean;
}

const LEVEL_MAP: Record<TrelLevel, Level> = { debug: "DEBUG", info: "INFO", warn: "WARN", error: "ERROR", fatal: "FATAL" };

const batcher = new Batcher();
let started = false;
let sessionId: string | undefined;
let release: string | undefined;
let optionsRef: TrelOptions | null = null;
let profileOn = false;
const unpatchers: Array<() => void> = [];

/** Screen tracking helpers (`reactNavigationIntegration`, `expoRouterIntegration`, `onRouteChange`). */
export const navigation = new Navigation(batcher, { screenSpans: true, sessionId: () => sessionId });

function eventId(): string {
  const bytes = new Uint8Array(16);
  const cryptoObj = (globalThis as unknown as { crypto?: { getRandomValues?(b: Uint8Array): Uint8Array } }).crypto;
  if (cryptoObj?.getRandomValues) cryptoObj.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function applyBeforeSend(event: TrelEvent): TrelEvent | null {
  try {
    return optionsRef?.beforeSend ? optionsRef.beforeSend(event) : event;
  } catch {
    return event;
  }
}

function recordBreadcrumb(crumb: Crumb): void {
  let next: Breadcrumb | null = {
    message: String(crumb?.message ?? ""),
    category: crumb.category ?? "default",
    level: crumb.level ?? "info",
    data: crumb.data,
  };
  try {
    if (optionsRef?.beforeBreadcrumb) next = optionsRef.beforeBreadcrumb(next);
  } catch {
    // keep the original
  }
  if (!next) return;
  TrelNative.addBreadcrumb(next.message, next.category ?? "default", next.level ?? "info", serializeAttributes(next.data));
}

function attachScreenshot(event: TrelEvent): void {
  const shot = optionsRef?.screenshot;
  if (shot === false) return;
  if (!event.fatal && event.mechanism !== "unhandled") return;
  try {
    if (optionsRef?.beforeScreenshot && !optionsRef.beforeScreenshot(event)) return;
  } catch {
    return;
  }
  const id = String(event.attributes["trel.event_id"] ?? eventId());
  event.attributes["trel.screenshot_id"] = id;
  const mask = typeof shot === "object" ? !!shot.maskAllText : false;
  void TrelNative.captureScreenshot(mask, id);
}

function sendException(err: unknown, mechanism: "unhandled" | "handled", attributes: Record<string, unknown> | undefined, fatal: boolean): void {
  const described = describeError(err);
  const causes = describeCauses(err);
  const attrs: Record<string, unknown> = { ...(attributes ?? {}) };
  attrs["trel.event_id"] = attrs["trel.event_id"] ?? eventId();
  if (causes.length) attrs["trel.exception.causes"] = causes;
  const debugId = (globalThis as unknown as { __TREL_DEBUG_ID__?: string }).__TREL_DEBUG_ID__;
  if (debugId) attrs["trel.debug_id"] = debugId;
  // Link the event to the trace/screen it happened in. On a fatal error, close the screen span and
  // push pending spans to native first: the JS batch would otherwise die with the process.
  const link = fatal ? closeForCrash() : activeContext();
  if (link) {
    attrs["trel.trace_id"] = link.traceId;
    attrs["trel.span_id"] = link.spanId;
  }
  if (fatal) batcher.flush();
  const event: TrelEvent = { ...described, mechanism, fatal, attributes: attrs };
  const finalEvent = applyBeforeSend(event);
  if (!finalEvent) return;
  if (mechanism === "unhandled" || fatal) attachScreenshot(finalEvent);
  TrelNative.captureException(
    finalEvent.type,
    finalEvent.message,
    finalEvent.stack,
    mechanism,
    serializeAttributes(finalEvent.attributes),
    fatal,
  );
}

/**
 * Starts the SDK. Never throws: a missing key or any setup failure leaves Trel off (all calls are
 * no-ops) instead of crashing the app at launch.
 */
export function init(options: TrelOptions): void {
  if (started) return;
  const apiKey = typeof options?.apiKey === "string" ? options.apiKey.trim() : "";
  if (!apiKey) {
    try {
      console.warn("@trel-to/react-native: apiKey is missing; Trel is disabled");
    } catch {
      // ignore
    }
    return;
  }
  started = true;
  optionsRef = { ...options, apiKey };
  try {
    start(optionsRef);
  } catch (err) {
    try {
      console.warn("@trel-to/react-native: init failed; Trel is disabled", err);
    } catch {
      // ignore
    }
  }
}

function start(options: TrelOptions): void {
  installCapture((err, attributes) => captureException(err, attributes));
  installBreadcrumbs(recordBreadcrumb);
  bindTracing(batcher, () => sessionId);

  const replay = options.replay ?? {};
  const shot = options.screenshot;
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
    screenshot: shot !== false,
    maskAllText: typeof shot === "object" ? !!shot.maskAllText : false,
    replaySampleRate: replay.sampleRate ?? 0,
    replayMaskAllText: !!replay.maskAllText,
  });
  navigation.setScreenSpans(options.screenSpans !== false);
  profileOn = (options.profilesSampleRate ?? 0) > 0 && Math.random() < (options.profilesSampleRate ?? 0);

  if (isNativeAvailable) {
    void TrelNative.getInfo().then((info) =>
      guard(() => {
        sessionId = info.sessionId || undefined;
        release = info.release || undefined;
        beginTrace(info.processStartMs || Date.now());
        endAppStart();
        publishRuntime(!!info.newArchitecture);
        if (profileOn) startProfile();
      }),
    );
  } else {
    beginTrace(Date.now());
    endAppStart();
  }

  installGlobalErrorHandler((err, fatal) => sendException(err, "unhandled", { "trel.fatal_js": fatal }, fatal));
  installRejectionTracking((err) => sendException(err, "unhandled", { "trel.unhandled_rejection": true }, false));
  installStalls();

  if (options.console !== false) {
    const c = typeof options.console === "object" ? options.console : {};
    unpatchers.push(
      patchConsole(batcher, {
        minLevel: LEVEL_MAP[c.minLevel ?? "debug"],
        breadcrumbs: c.breadcrumbs ?? true,
        ignore: c.ignore ?? [],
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

function publishRuntime(newArchitecture: boolean): void {
  const g = globalThis as unknown as { HermesInternal?: unknown };
  let expoSdk: string | undefined;
  try {
    const req = (globalThis as unknown as { require?: (m: string) => { version?: string } }).require;
    expoSdk = req?.("expo/package.json")?.version;
  } catch {
    expoSdk = undefined;
  }
  let rnVersion: string | undefined;
  try {
    const req = (globalThis as unknown as { require?: (m: string) => { version?: string } }).require;
    rnVersion = req?.("react-native/package.json")?.version;
  } catch {
    rnVersion = undefined;
  }
  TrelNative.setRuntime(
    JSON.stringify({
      "trel.rn.version": rnVersion,
      "trel.rn.engine": g.HermesInternal ? "hermes" : "jsc",
      "trel.rn.new_architecture": newArchitecture,
      "trel.expo.sdk": expoSdk,
    }),
  );
}

function installStalls(): void {
  let expected = Date.now() + 100;
  const timer = setInterval(() => guard(() => {
    const now = Date.now();
    const lag = now - expected;
    if (lag > 150) {
      childSpan({
        name: "ui.stall",
        startMs: now - lag,
        endMs: now,
        ok: false,
        attrs: { "ui.stall.ms": lag },
      });
    }
    expected = now + 100;
  }), 100);
  unpatchers.push(() => clearInterval(timer));
}

function hermes(): {
  enableSamplingProfiler?: () => void;
  disableSamplingProfiler?: () => void;
  dumpSampledTraceToFile?: (path: string) => void;
} | undefined {
  return (globalThis as unknown as { HermesInternal?: ReturnType<typeof hermes> }).HermesInternal;
}

function startProfile(): void {
  hermes()?.enableSamplingProfiler?.();
}

async function stopProfile(trace: string | undefined): Promise<void> {
  const h = hermes();
  if (!h?.dumpSampledTraceToFile) return;
  try {
    const path = `${trace ?? "profile"}-${Date.now()}.json`;
    h.dumpSampledTraceToFile(path);
    h.disableSamplingProfiler?.();
    TrelNative.enqueueFile("profile", path, JSON.stringify({ traceId: trace ?? "" }));
  } catch {
    // profiler is best-effort
  }
}

/** Reports a handled error. */
export function captureException(error: unknown, attributes?: Record<string, unknown>): void {
  if (!started) return;
  guard(() => sendException(error, "handled", attributes, false));
}

/** Reports a message. `error`/`fatal` become issues; lower levels become log records. */
export function captureMessage(message: string, level: TrelLevel = "info", attributes?: Record<string, unknown>): void {
  if (!started) return;
  guard(() => sendMessage(String(message ?? ""), level, attributes));
}

function sendMessage(message: string, level: TrelLevel, attributes?: Record<string, unknown>): void {
  if (level === "error" || level === "fatal") {
    const stack = new Error(message).stack ?? `Message: ${message}`;
    const event: TrelEvent = {
      type: "Message",
      message,
      stack: stack.replace(/^Error/, "Message"),
      mechanism: "handled",
      fatal: level === "fatal",
      attributes: { ...(attributes ?? {}) },
    };
    const link = activeContext();
    if (link) {
      event.attributes["trel.trace_id"] = link.traceId;
      event.attributes["trel.span_id"] = link.spanId;
    }
    const finalEvent = applyBeforeSend(event);
    if (!finalEvent) return;
    TrelNative.captureException("Message", finalEvent.message, finalEvent.stack, "handled", serializeAttributes(finalEvent.attributes), level === "fatal");
  } else {
    log(level, message, attributes);
  }
}

/** Ships a log record (billed as an event). Use `addBreadcrumb` for free context instead. */
export function log(level: TrelLevel, message: string, attributes?: Record<string, unknown>): void {
  if (!started) return;
  guard(() => {
    const attrs: Record<string, unknown> = { ...(attributes ?? {}) };
    if (sessionId) attrs["session.id"] = sessionId;
    batcher.log(logRecord(Date.now(), LEVEL_MAP[level] ?? "INFO", String(message ?? ""), attrs, activeContext()));
  });
}

export function addBreadcrumb(breadcrumb: Breadcrumb | string, category = "default", data?: Record<string, unknown>): void {
  if (!started) return;
  guard(() => {
    const b = typeof breadcrumb === "string" ? { message: breadcrumb, category, data } : breadcrumb;
    if (b) recordBreadcrumb(b);
  });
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

/** Structured context attached as `trel.context.<name>`. Pass `null` to clear. */
export function setContext(name: string, value: Record<string, unknown> | null): void {
  if (!started) return;
  TrelNative.setContext(name, value ? serializeAttributes(value) : null);
}

/** Pauses session replay (payment screens). No-op when replay is off. */
export function pauseReplay(): void {
  TrelNative.setReplayPaused(true);
}

/** Resumes session replay after `pauseReplay`. */
export function resumeReplay(): void {
  TrelNative.setReplayPaused(false);
}

/** Pushes JS batches to native and asks native to send now. */
export async function flush(): Promise<boolean> {
  if (!started) return false;
  try {
    if (profileOn) await stopProfile(sessionId);
    batcher.flush();
    return await TrelNative.flush();
  } catch {
    return false;
  }
}

/** Current native session id (per app launch), once known. */
export function getSessionId(): string | undefined {
  return sessionId;
}

/** Release the native SDK is reporting (`version+build` unless overridden). */
export function getRelease(): string | undefined {
  return release;
}

function isAsyncFunction(fn: unknown): boolean {
  return typeof fn === "function" && fn.constructor?.name === "AsyncFunction";
}

/**
 * Wraps an async function so rejections are captured and re-thrown, or wraps a React component
 * in the error boundary and touch recorder (`Trel.wrap(App)`).
 */
export function wrap<T>(fn: T, attributes?: Record<string, unknown>): T {
  if (isAsyncFunction(fn)) {
    const asyncFn = fn as (...args: never[]) => Promise<unknown>;
    return (async (...args: never[]) => {
      try {
        return await asyncFn(...args);
      } catch (err) {
        captureException(err, attributes);
        throw err;
      }
    }) as T;
  }
  if (typeof fn === "function") {
    const Inner = fn as (props: Record<string, unknown>) => ReactNode;
    const Touched = withTouch(Inner);
    const Bound = withErrorBoundary(Touched as (props: Record<string, unknown>) => ReactNode, attributes);
    return Bound as T;
  }
  return fn;
}

export { describeError, ErrorBoundary, TouchBoundary, createElement };
