/** Breadcrumb hook installed by init, so touch/navigation can record without importing the native module cycle. */
export interface Crumb {
  message: string;
  category?: string;
  level?: "debug" | "info" | "warning" | "error";
  data?: Record<string, unknown>;
}

type Add = (crumb: Crumb) => void;
let add: Add = () => {};

export function installBreadcrumbs(fn: Add): void {
  add = fn;
}

export function addBreadcrumb(crumb: Crumb): void {
  add(crumb);
}
