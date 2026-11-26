/**
 * Bridge to the native module. JS never talks to ingest directly: native owns the disk queue,
 * headers, release, session id, user, breadcrumbs and crash context so JS errors and native
 * crashes share one session.
 */
import { NativeModules, Platform } from "react-native";

export interface NativeInitOptions {
  apiKey: string;
  environment: string;
  release?: string;
  service?: string;
  endpoint?: string;
  enableAnr?: boolean;
  enableAppHangs?: boolean;
  enableNativeNetwork?: boolean;
  debug?: boolean;
  screenshot?: boolean;
  maskAllText?: boolean;
  replaySampleRate?: number;
  replayMaskAllText?: boolean;
}

export interface NativeInfo {
  release: string;
  sessionId: string;
  platform: string;
  processStartMs?: number;
  newArchitecture?: boolean;
}

export interface TrelNativeSpec {
  init(options: NativeInitOptions): void;
  enqueue(kind: "logs" | "traces", recordsJson: string): void;
  captureException(
    type: string,
    message: string,
    stacktrace: string,
    mechanism: string,
    attributesJson: string,
    fatal: boolean,
  ): void;
  addBreadcrumb(message: string, category: string, level: string, dataJson: string): void;
  setUser(id: string | null, email: string | null, name: string | null): void;
  setTag(key: string, value: string | null): void;
  setContext(name: string, json: string | null): void;
  setScreen(name: string | null): void;
  setRuntime(json: string): void;
  captureScreenshot(mask: boolean, id: string): void;
  enqueueFile(type: string, path: string, metaJson: string): void;
  enqueueAttachment(type: string, bodyBase64: string, metaJson: string): void;
  frameStats(): Promise<{ slow: number; frozen: number }>;
  setReplayPaused(paused: boolean): void;
  flush(): Promise<boolean>;
  getInfo(): Promise<NativeInfo>;
}

const LINKING_ERROR =
  "@trel-to/react-native: native module not found. Rebuild the app after installing (Expo: `npx expo prebuild` / `run:android|ios`). Expo Go is not supported.";

let warned = false;
function missing(): TrelNativeSpec {
  const warn = () => {
    if (!warned) {
      warned = true;
      console.warn(LINKING_ERROR);
    }
  };
  return {
    init: warn,
    enqueue: warn,
    captureException: warn,
    addBreadcrumb: warn,
    setUser: warn,
    setTag: warn,
    setContext: warn,
    setScreen: warn,
    setRuntime: warn,
    captureScreenshot: warn,
    enqueueFile: warn,
    enqueueAttachment: warn,
    frameStats: async () => ({ slow: 0, frozen: 0 }),
    setReplayPaused: warn,
    flush: async () => {
      warn();
      return false;
    },
    getInfo: async () => {
      warn();
      return { release: "", sessionId: "", platform: Platform.OS };
    },
  };
}

const str = (v: unknown, fallback = ""): string => (v == null ? fallback : typeof v === "string" ? v : String(v));
const strOrNull = (v: unknown): string | null => (v == null ? null : typeof v === "string" ? v : String(v));

/**
 * Wraps the raw module so a bad argument or a native exception can never escape into app code.
 * Android `@ReactMethod`s take non-null `String`s and RN throws on `undefined`/wrong types, so every
 * argument is coerced here; promise methods resolve a safe default instead of rejecting.
 */
function safe(raw: TrelNativeSpec): TrelNativeSpec {
  const call = (fn: () => void) => {
    try {
      fn();
    } catch (err) {
      try {
        console.warn("[trel] native call failed", err);
      } catch {
        // console unavailable
      }
    }
  };
  const ask = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      const out = await fn();
      return out ?? fallback;
    } catch {
      return fallback;
    }
  };
  return {
    init: (o) => call(() => raw.init(o)),
    enqueue: (kind, json) => call(() => raw.enqueue(kind, str(json, "[]"))),
    captureException: (type, message, stacktrace, mechanism, attributesJson, fatal) =>
      call(() =>
        raw.captureException(str(type, "Error"), str(message), str(stacktrace), str(mechanism, "handled"), str(attributesJson, "{}"), !!fatal),
      ),
    addBreadcrumb: (message, category, level, dataJson) =>
      call(() => raw.addBreadcrumb(str(message), str(category, "default"), str(level, "info"), str(dataJson, "{}"))),
    setUser: (id, email, name) => call(() => raw.setUser(strOrNull(id), strOrNull(email), strOrNull(name))),
    setTag: (key, value) => call(() => raw.setTag(str(key), strOrNull(value))),
    setContext: (name, json) => call(() => raw.setContext(str(name), strOrNull(json))),
    setScreen: (name) => call(() => raw.setScreen(strOrNull(name))),
    setRuntime: (json) => call(() => raw.setRuntime(str(json, "{}"))),
    captureScreenshot: (mask, id) => call(() => raw.captureScreenshot(!!mask, str(id))),
    enqueueFile: (type, path, metaJson) => call(() => raw.enqueueFile(str(type), str(path), str(metaJson, "{}"))),
    enqueueAttachment: (type, body, metaJson) => call(() => raw.enqueueAttachment(str(type), str(body), str(metaJson, "{}"))),
    frameStats: () => ask(() => raw.frameStats(), { slow: 0, frozen: 0 }),
    setReplayPaused: (paused) => call(() => raw.setReplayPaused(!!paused)),
    flush: () => ask(() => raw.flush(), false),
    getInfo: () => ask(() => raw.getInfo(), { release: "", sessionId: "", platform: Platform.OS }),
  };
}

const mod = (NativeModules as Record<string, TrelNativeSpec | undefined>).TrelNative;
export const TrelNative: TrelNativeSpec = mod ? safe(mod) : missing();
export const isNativeAvailable = !!mod;

/** Runs SDK work invoked from timers, listeners and frame callbacks; never lets it throw into the app. */
export function guard(fn: () => void): void {
  try {
    fn();
  } catch {
    // telemetry must never break the host app
  }
}
