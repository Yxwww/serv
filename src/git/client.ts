/**
 * Git repo card popover. Bundled to src/git/git.bundle.js and inlined as a
 * module on every page with a sidebar. Same-origin only; no dependencies.
 */

import { resultHref } from "../browser";
import { DRAWER_QUERY, GIT_CLOSE_EVENT } from "./keys";

function gitUrl(path: string): string {
  return resultHref(path ? path + "/" : "/") + "?git";
}

/** Sidebar visitors can be hidden by the drawer; do not focus them. */
function canFocus(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const check = (el as HTMLElement & {
    checkVisibility?: (options?: { visibilityProperty?: boolean }) => boolean;
  }).checkVisibility;
  return typeof check !== "function" || check.call(el, { visibilityProperty: true });
}

function closest(target: EventTarget | null, selector: string): HTMLElement | null {
  if (!target || typeof (target as Element).closest !== "function") return null;
  return (target as Element).closest(selector) as HTMLElement | null;
}

export function initGitPopover(doc: Document): void {
  const view = doc.defaultView;
  const popover = doc.getElementById("serv-git-popover") as HTMLElement | null;
  const body = doc.getElementById("serv-git-popover-body") as HTMLElement | null;
  if (!popover || !body) return;
  const shell = popover;
  const panel = body;

  let openPath: string | null = null;
  let trigger: HTMLElement | null = null;
  let controller: AbortController | null = null;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  function position(): void {
    if (openPath === null || !trigger || !view) return;
    const sidebar = doc.getElementById("serv-tree");
    if (!sidebar) return;
    const triggerRect = trigger.getBoundingClientRect();
    const sideRect = sidebar.getBoundingClientRect();
    const margin = 8;
    let left = Math.max(sideRect.right + 2, margin);
    const available = view.innerWidth - left - margin;
    const width = Math.min(430, Math.max(240, available));
    if (width > available) left = Math.max(margin, view.innerWidth - width - margin);
    shell.style.width = width + "px";
    shell.style.left = left + "px";
    shell.style.top = "0px";
    const height = shell.offsetHeight;
    const arrowOffset = 20;
    const center = triggerRect.top + triggerRect.height / 2;
    // The card is side-anchored, so it sits around the trigger instead of
    // below it. A bottom overflow slides the whole card up; the arrow then
    // slides down to stay on the trigger's center.
    const maxTop = view.innerHeight - height - margin;
    let top = center - arrowOffset;
    if (top > maxTop) top = maxTop;
    if (top < margin) top = margin;
    shell.style.top = top + "px";
    const arrow = shell.querySelector(".git-popover-arrow") as HTMLElement | null;
    if (arrow) {
      arrow.style.top = Math.max(12, Math.min(height - 22, center - top - 5)) + "px";
    }
  }

  function open(path: string, line: HTMLElement): void {
    if (openPath === path) {
      close(true);
      return;
    }
    if (trigger) trigger.setAttribute("aria-expanded", "false");
    if (controller) controller.abort();
    controller = typeof AbortController === "function" ? new AbortController() : null;
    openPath = path;
    trigger = line;
    line.setAttribute("aria-expanded", "true");
    panel.innerHTML = '<div class="git-loading" role="status">Loading…</div>';
    shell.hidden = false;
    shell.style.visibility = "hidden";
    position();
    shell.style.visibility = "";
    shell.focus();
    fetch(gitUrl(path), controller ? { signal: controller.signal } : undefined)
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.text();
      })
      .then((html) => {
        if (openPath !== path) return;
        panel.innerHTML = html;
        const first = panel.querySelector<HTMLElement>("a, button");
        if (first) first.focus();
        position();
      })
      .catch(() => {
        if (openPath !== path) return;
        panel.innerHTML = '<div class="git-error" role="alert">Could not load git details.</div>';
        position();
      });
  }

  function close(returnFocus: boolean): void {
    if (openPath === null) return;
    const line = trigger;
    if (controller) {
      controller.abort();
      controller = null;
    }
    if (line) line.setAttribute("aria-expanded", "false");
    openPath = null;
    trigger = null;
    shell.hidden = true;
    shell.removeAttribute("data-placement");
    shell.style.left = "";
    shell.style.top = "";
    shell.style.width = "";
    panel.innerHTML = "";
    if (returnFocus && line && canFocus(line)) line.focus();
  }

  doc.addEventListener("click", (event) => {
    const target = event.target;
    const line = closest(target, "[data-git-path]");
    if (line) {
      event.preventDefault();
      event.stopPropagation(); // preventDefault stops the summary; stop keeps it ours
      open(line.getAttribute("data-git-path") ?? "", line);
      return;
    }
    if (openPath !== null && target && !shell.contains(target as Node)) close(false);
  });

  doc.addEventListener(GIT_CLOSE_EVENT, () => close(true));

  panel.addEventListener("click", (event) => {
    const copy = closest(event.target, "[data-git-copy]");
    if (!copy || !navigator.clipboard || !navigator.clipboard.writeText) return;
    navigator.clipboard.writeText(copy.getAttribute("data-git-copy") ?? "").then(() => {
      const old = copy.textContent;
      copy.textContent = "Copied";
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copy.textContent = old;
      }, 1200);
    }).catch(() => {
      // Clipboard denied: leave the button as it was.
    });
  });

  view?.addEventListener("resize", position);
  doc.querySelector(".tree.sidebar-scroll")?.addEventListener("scroll", position, { passive: true });

  // Crossing the drawer breakpoint re-lays-out the anchor; close instead of
  // stranding the card. No focus return: the trigger may now be hidden.
  const wide = typeof view?.matchMedia === "function" ? view.matchMedia(DRAWER_QUERY) : null;
  if (wide) {
    let matches = wide.matches;
    wide.addEventListener("change", () => {
      if (wide.matches === matches) return;
      matches = wide.matches;
      close(false);
    });
  }
}

if (typeof document !== "undefined") initGitPopover(document);
