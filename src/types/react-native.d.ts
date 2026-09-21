// Minimal ambient types so the SDK builds without react or react-native installed.
// Apps get the real types from their own dependencies; these only cover what we touch.

declare module "react-native" {
  export const NativeModules: Record<string, unknown>;
  export const Platform: { OS: string };
  export const AppState: {
    currentState: string;
    addEventListener(type: "change", cb: (state: string) => void): { remove(): void };
  };
  export const View: unknown;
}

declare module "react" {
  export type ReactNode = unknown;
  export type ErrorInfo = { componentStack?: string };
  export class Component<P = Record<string, unknown>, S = Record<string, unknown>> {
    props: P;
    state: S;
    constructor(props: P);
    setState(state: Partial<S>): void;
    render(): ReactNode;
  }
  export function createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): ReactNode;
}
