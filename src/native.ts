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

const mod = (NativeModules as Record<string, TrelNativeSpec | undefined>).TrelNative;
export const TrelNative: TrelNativeSpec = mod ?? missing();
export const isNativeAvailable = !!mod;
