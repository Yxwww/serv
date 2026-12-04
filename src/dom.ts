// DOM helpers for the git and actions bundles only. Kept out of browser.ts so
// bundles that do not use them keep a byte-identical build.

/** Closest ancestor matching SELECTOR; null for non-element targets like text nodes. */
export function closest(target: EventTarget | null, selector: string): HTMLElement | null {
  if (!target || typeof (target as Element).closest !== "function") return null;
  return (target as Element).closest(selector) as HTMLElement | null;
}

/** Sidebar visitors can be hidden by the drawer; do not focus them. */
export function canFocus(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const check = (el as HTMLElement & {
    checkVisibility?: (options?: { visibilityProperty?: boolean }) => boolean;
  }).checkVisibility;
  return typeof check !== "function" || check.call(el, { visibilityProperty: true });
}
