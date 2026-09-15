import type { Batcher } from "./batch";
import { TrelNative } from "./native";
import { SPAN_KIND_CLIENT, span, spanId, traceId } from "./otlp";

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
    const u = String(url);
    const host = hostOf(u);
    if (host && !ignore.has(host) && !host.endsWith(".trel.to")) {
      this.__trel = { method: method.toUpperCase(), url: stripQuery(u), start: 0, traceId: traceId(), spanId: spanId() };
    }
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
      this.addEventListener("loadend", () => {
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
        batcher.span(
          span({
            name: `${t.method} ${pathOf(t.url)}`,
            kind: SPAN_KIND_CLIENT,
            traceId: t.traceId,
            spanId: t.spanId,
            startMs: t.start,
            endMs: end,
            ok: !failed && status < 500,
            attrs,
          }),
        );
        if (options.breadcrumbs) {
          const level = failed || status >= 500 ? "error" : status >= 400 ? "warning" : "info";
          TrelNative.addBreadcrumb(
            `${t.method} ${t.url} ${failed ? "failed" : status}`,
            "http",
            level,
            JSON.stringify({ method: t.method, url: t.url, status, duration_ms: end - t.start }),
          );
        }
      });
    }
    return originalSend.call(this, body);
  };

  return () => {
    proto.open = originalOpen;
    proto.send = originalSend;
  };
}
