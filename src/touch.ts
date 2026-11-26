import { createElement, type ReactNode } from "react";
import { View } from "react-native";
import { addBreadcrumb } from "./breadcrumbs";
import { guard } from "./native";
import { childSpan } from "./tracing";

interface TouchProps {
  children?: ReactNode;
}

function displayName(target: unknown): string {
  if (target && typeof target === "object") {
    const rec = target as { _reactInternals?: { elementType?: { displayName?: string; name?: string } }; constructor?: { name?: string } };
    const type = rec._reactInternals?.elementType;
    const name = type?.displayName || type?.name;
    if (name && name !== "View" && name !== "RCTView") return name;
  }
  return "view";
}

/**
 * Root touch recorder. Wraps the tree in a responder that notes the pressed component
 * name (no coordinates) as a `ui.touch` breadcrumb and a child span of the current screen.
 */
export function TouchBoundary(props: TouchProps): ReactNode {
  return createElement(
    View as never,
    {
      style: { flex: 1 },
      onStartShouldSetResponder: () => true,
      onResponderGrant: (event: { target?: unknown; nativeEvent?: { target?: unknown } }) =>
        guard(() => {
          const name = displayName(event?.target ?? event?.nativeEvent?.target);
          const now = Date.now();
          addBreadcrumb({ message: name, category: "ui.touch", level: "info", data: { target: name } });
          childSpan({ name: `ui.touch ${name}`, startMs: now, endMs: now + 16, ok: true, attrs: { "ui.target": name } });
        }),
    },
    props.children,
  );
}

export function withTouch<P extends Record<string, unknown>>(Inner: (props: P) => ReactNode): (props: P) => ReactNode {
  function Touched(props: P) {
    return createElement(TouchBoundary, null, createElement(Inner as never, props));
  }
  return Touched;
}
