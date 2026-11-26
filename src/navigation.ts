import type { Batcher } from "./batch";
import { addBreadcrumb } from "./breadcrumbs";
import { guard, TrelNative } from "./native";
import { childSpan, endScreen, startScreen } from "./tracing";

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
  private load: { name: string; start: number } | null = null;

  constructor(
    private readonly batcher: Batcher,
    private readonly options: { screenSpans: boolean; sessionId: () => string | undefined },
  ) {
    void this.batcher;
  }

  /** @internal */
  setScreenSpans(enabled: boolean): void {
    this.options.screenSpans = enabled;
  }

  /** Call with the new route/screen name whenever it changes (any navigation library). */
  onRouteChange(name: string, params?: Record<string, unknown>): void {
    guard(() => this.routeChanged(name, params));
  }

  private routeChanged(name: string, params?: Record<string, unknown>): void {
    if (!name || typeof name !== "string" || name === this.current?.name) return;
    const now = Date.now();
    const from = this.current?.name;
    if (this.options.screenSpans && this.current) {
      const started = this.current.start;
      void TrelNative.frameStats().then((frames) => guard(() => {
        childSpan({
          name: "ui.frames",
          startMs: started,
          endMs: Date.now(),
          ok: frames.frozen === 0,
          attrs: { "screen.name": from ?? name, "ui.frames.slow": frames.slow, "ui.frames.frozen": frames.frozen },
        });
      }));
      endScreen(now);
    }
    if (this.options.screenSpans) startScreen(name, now);
    this.current = { name, start: now };
    this.load = { name, start: now };
    TrelNative.setScreen(name);
    const paintAt = now;
    const raf = (globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => void }).requestAnimationFrame;
    const afterPaint = () => guard(() => {
      if (this.current?.name !== name) return;
      childSpan({
        name: "ui.load",
        startMs: paintAt,
        endMs: Date.now(),
        ok: true,
        attrs: { "screen.name": name, "ui.load.phase": "initial" },
      });
    });
    if (raf) raf(() => raf(afterPaint));
    else setTimeout(afterPaint, 32);
    const crumbData: Record<string, unknown> = { from, to: name };
    if (params) crumbData.params = params;
    addBreadcrumb({ message: from ? `${from} → ${name}` : name, category: "navigation", level: "info", data: crumbData });
  }

  /**
   * Call when the screen's content is ready (list loaded, hero image painted).
   * Emits a `ui.load` span with phase `full` from the route change until now.
   */
  timeToFullDisplay(): void {
    guard(() => this.fullDisplay());
  }

  private fullDisplay(): void {
    const load = this.load;
    if (!load) return;
    this.load = null;
    childSpan({
      name: "ui.load",
      startMs: load.start,
      endMs: Date.now(),
      ok: true,
      attrs: { "screen.name": load.name, "ui.load.phase": "full" },
    });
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
    let unsubscribe: (() => void) | void = undefined;
    try {
      unsubscribe = ref.addListener("state", record);
    } catch {
      // not a navigation container ref
    }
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
