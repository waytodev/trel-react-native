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
  flush(): Promise<boolean>;
  getInfo(): Promise<{ release: string; sessionId: string; platform: string }>;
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
