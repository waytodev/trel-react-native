import type { Batcher } from "./batch";
import { TrelNative } from "./native";
import { SPAN_KIND_INTERNAL, span, spanId, traceId } from "./otlp";

interface NavigationContainerRefLike {
  addListener: (event: "state", cb: () => void) => (() => void) | void;
  getCurrentRoute?: () => { name?: string; params?: unknown } | undefined;
  isReady?: () => boolean;
}

/**
 * Screen tracking: `navigation` breadcrumbs on every route change and optional
 * `screen <Name>` spans covering the time a screen was on top.
 */
export class Navigation {
  private current: { name: string; start: number } | null = null;

  constructor(
    private readonly batcher: Batcher,
    private readonly options: { screenSpans: boolean; sessionId: () => string | undefined },
  ) {}

  /** @internal */
  setScreenSpans(enabled: boolean): void {
    this.options.screenSpans = enabled;
  }

  /** Call with the new route/screen name whenever it changes (any navigation library). */
  onRouteChange(name: string, params?: Record<string, unknown>): void {
    if (!name || name === this.current?.name) return;
    const now = Date.now();
    const from = this.current?.name;
    if (this.options.screenSpans && this.current) {
      const attrs: Record<string, unknown> = { "screen.name": this.current.name };
      const sid = this.options.sessionId();
      if (sid) attrs["session.id"] = sid;
      this.batcher.span(
        span({
          name: `screen ${this.current.name}`,
          kind: SPAN_KIND_INTERNAL,
          traceId: traceId(),
          spanId: spanId(),
          startMs: this.current.start,
          endMs: now,
          ok: true,
          attrs,
        }),
      );
    }
    this.current = { name, start: now };
    let data = "{}";
    try {
      data = JSON.stringify({ from, to: name, params: params ?? undefined });
    } catch {
      data = JSON.stringify({ from, to: name });
    }
    TrelNative.addBreadcrumb(from ? `${from} → ${name}` : name, "navigation", "info", data);
  }

  /**
   * React Navigation: pass the `NavigationContainer` ref.
   *
   * ```tsx
   * const ref = useNavigationContainerRef();
   * useEffect(() => Trel.navigation.reactNavigationIntegration(ref), [ref]);
   * <NavigationContainer ref={ref}>…</NavigationContainer>
   * ```
   */
  reactNavigationIntegration(ref: NavigationContainerRefLike): () => void {
    const record = () => {
      try {
        if (ref.isReady && !ref.isReady()) return;
        const route = ref.getCurrentRoute?.();
        if (route?.name) this.onRouteChange(route.name, route.params as Record<string, unknown> | undefined);
      } catch {
        // ref not ready
      }
    };
    record();
    const unsubscribe = ref.addListener("state", record);
    return () => {
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }

  /**
   * Expo Router: call from the root layout.
   *
   * ```tsx
   * const pathname = usePathname();
   * useEffect(() => { Trel.navigation.onRouteChange(pathname); }, [pathname]);
   * ```
   */
  expoRouterIntegration(pathname: string): void {
    this.onRouteChange(pathname);
  }
}
