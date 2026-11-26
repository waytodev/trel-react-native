import { Component, createElement, type ErrorInfo, type ReactNode } from "react";
import { captureException } from "./capture";

interface BoundaryProps {
  children?: ReactNode;
  fallback?: ReactNode;
  attributes?: Record<string, unknown>;
}

interface BoundaryState {
  error: unknown;
}

/** Catches render errors the global handler never sees, including the React component stack. */
export class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    try {
      captureException(error, {
        ...(this.props.attributes ?? {}),
        "trel.component_stack": info?.componentStack ?? "",
      });
    } catch {
      // reporting must not break the fallback render
    }
  }

  render(): ReactNode {
    if (this.state.error) return this.props.fallback ?? null;
    return this.props.children ?? null;
  }
}

export function withErrorBoundary<P extends Record<string, unknown>>(
  Inner: (props: P) => ReactNode,
  attributes?: Record<string, unknown>,
): (props: P) => ReactNode {
  function Bound(props: P) {
    return createElement(ErrorBoundary, { attributes }, createElement(Inner as never, props));
  }
  return Bound;
}
