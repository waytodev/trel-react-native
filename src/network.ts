import type { Batcher } from "./batch";
import { addBreadcrumb } from "./breadcrumbs";
import { SPAN_KIND_CLIENT, span, spanId, traceId } from "./otlp";
import { guard } from "./native";
import { currentParent } from "./tracing";

interface TrackedXhr extends XMLHttpRequest {
  __trel?: { method: string; url: string; start: number; traceId: string; spanId: string };
}

function stripQuery(url: string): string {
  const q = url.indexOf("?");
  return q >= 0 ? url.slice(0, q) : url;
}

function hostOf(url: string): string {
  const m = url.match(/^[a-z]+:\/\/([^/:?#]+)/i);
  return m?.[1] ?? "";
}

function pathOf(url: string): string {
  const m = url.match(/^[a-z]+:\/\/[^/]+(\/[^?#]*)?/i);
  return m ? m[1] || "/" : url;
}

/**
 * Instruments `XMLHttpRequest` (which RN's `fetch` is built on, so both are covered once):
 * HTTP CLIENT span + `http` breadcrumb per request, `traceparent` injected. Ingest is skipped.
 */
export function patchNetwork(batcher: Batcher, options: { breadcrumbs: boolean; ignoreHosts: string[]; sessionId: () => string | undefined }): () => void {
  const XHR = (globalThis as unknown as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
  if (!XHR) return () => {};
  const proto = XHR.prototype as TrackedXhr;
  const originalOpen = proto.open;
  const originalSend = proto.send;
  const ignore = new Set(["ingest.trel.to", ...options.ignoreHosts]);

  proto.open = function (this: TrackedXhr, method: string, url: string | URL, ...rest: unknown[]) {
    guard(() => {
      this.__trel = undefined;
      const u = String(url);
      const host = hostOf(u);
      if (host && !ignore.has(host) && !host.endsWith(".trel.to")) {
        const parent = currentParent();
        this.__trel = {
          method: String(method ?? "GET").toUpperCase(),
          url: stripQuery(u),
          start: 0,
          traceId: parent?.traceId ?? traceId(),
          spanId: spanId(),
        };
      }
    });
    return (originalOpen as unknown as (...a: unknown[]) => void).apply(this, [method, url, ...rest]);
  } as typeof proto.open;

  proto.send = function (this: TrackedXhr, body?: Document | XMLHttpRequestBodyInit | null) {
    const t = this.__trel;
    if (t) {
      t.start = Date.now();
      try {
        this.setRequestHeader("traceparent", `00-${t.traceId}-${t.spanId}-01`);
      } catch {
        // header already sent or disallowed
      }
      this.addEventListener("loadend", () => guard(() => {
        const end = Date.now();
        const status = this.status || 0;
        const failed = status === 0;
        const host = hostOf(t.url);
        const attrs: Record<string, unknown> = {
          "http.request.method": t.method,
          "url.full": t.url,
          "server.address": host,
        };
        if (status > 0) attrs["http.response.status_code"] = status;
        if (failed) attrs["error.type"] = "network";
        const sid = options.sessionId();
        if (sid) attrs["session.id"] = sid;
        const parent = currentParent();
        batcher.span(
          span({
            name: `${t.method} ${pathOf(t.url)}`,
            kind: SPAN_KIND_CLIENT,
            traceId: t.traceId,
            spanId: t.spanId,
            parentSpanId: parent && parent.traceId === t.traceId ? parent.parentSpanId : undefined,
            startMs: t.start,
            endMs: end,
            ok: !failed && status < 500,
            attrs,
          }),
        );
        if (options.breadcrumbs) {
          const level = failed || status >= 500 ? "error" : status >= 400 ? "warning" : "info";
          addBreadcrumb({
            message: `${t.method} ${t.url} ${failed ? "failed" : status}`,
            category: "http",
            level,
            data: { method: t.method, url: t.url, status, duration_ms: end - t.start },
          });
        }
      }));
    }
    return originalSend.call(this, body);
  };

  const restoreFetch = patchFetch(batcher, options, ignore);

  return () => {
    proto.open = originalOpen;
    proto.send = originalSend;
    restoreFetch();
  };
}

type FetchFn = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * `expo/fetch` (and any other non-XHR fetch) never hits the XMLHttpRequest patch.
 * When `global.fetch` is not the whatwg-fetch polyfill, wrap it directly.
 */
function patchFetch(
  batcher: Batcher,
  options: { breadcrumbs: boolean; sessionId: () => string | undefined },
  ignore: Set<string>,
): () => void {
  const g = globalThis as unknown as { fetch?: FetchFn; XMLHttpRequest?: unknown };
  const original = g.fetch;
  if (!original) return () => {};
  // whatwg-fetch used by React Native calls XMLHttpRequest; wrapping it would double-count.
  const src = Function.prototype.toString.call(original);
  if (src.includes("XMLHttpRequest") || src.includes("xhr")) return () => {};

  g.fetch = async (input, init) => {
    let url = "";
    let method = "GET";
    let host = "";
    let tid = "";
    let sid = "";
    let parent: ReturnType<typeof currentParent> = null;
    let nextInit: RequestInit | undefined = init;
    try {
      url = typeof input === "string" ? input : typeof URL !== "undefined" && input instanceof URL ? input.toString() : String((input as Request)?.url ?? "");
      const isRequest = typeof Request !== "undefined" && input instanceof Request;
      method = String(init?.method ?? (isRequest ? (input as Request).method : "GET")).toUpperCase();
      host = hostOf(url);
      if (host && !ignore.has(host) && !host.endsWith(".trel.to")) {
        parent = currentParent();
        tid = parent?.traceId ?? traceId();
        sid = spanId();
        const headers = new Headers(init?.headers ?? (isRequest ? (input as Request).headers : undefined));
        headers.set("traceparent", `00-${tid}-${sid}-01`);
        nextInit = { ...init, headers };
      }
    } catch {
      // unusual input (bad header, exotic Request): send it untouched and untraced
      tid = "";
      nextInit = init;
    }
    if (!tid) return original(input, init);
    const start = Date.now();
    let status = 0;
    let failed = false;
    try {
      const res = await original(input, nextInit);
      status = res.status;
      return res;
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      guard(() => {
      const end = Date.now();
      const clean = stripQuery(url);
      const attrs: Record<string, unknown> = {
        "http.request.method": method,
        "url.full": clean,
        "server.address": host,
      };
      if (status > 0) attrs["http.response.status_code"] = status;
      if (failed) attrs["error.type"] = "network";
      const session = options.sessionId();
      if (session) attrs["session.id"] = session;
      batcher.span(
        span({
          name: `${method} ${pathOf(clean)}`,
          kind: SPAN_KIND_CLIENT,
          traceId: tid,
          spanId: sid,
          parentSpanId: parent?.parentSpanId,
          startMs: start,
          endMs: end,
          ok: !failed && status < 500,
          attrs,
        }),
      );
      if (options.breadcrumbs) {
        const level = failed || status >= 500 ? "error" : status >= 400 ? "warning" : "info";
        addBreadcrumb({
          message: `${method} ${clean} ${failed ? "failed" : status}`,
          category: "http",
          level,
          data: { method, url: clean, status, duration_ms: end - start },
        });
      }
      });
    }
  };

  return () => {
    g.fetch = original;
  };
}
