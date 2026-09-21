/**
 * Public capture entry used by the error boundary. `index.ts` installs the implementation
 * so this module can load without a cycle through init.
 */
type Capture = (error: unknown, attributes?: Record<string, unknown>) => void;

let capture: Capture = () => {};

export function installCapture(fn: Capture): void {
  capture = fn;
}

export function captureException(error: unknown, attributes?: Record<string, unknown>): void {
  capture(error, attributes);
}
