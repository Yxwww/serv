/**
 * Per-row "..." menu: reveal a row in the OS file manager and copy its paths.
 * Bundled to src/actions/actions.bundle.js and inlined with every sidebar.
 */

import { resultHref } from "../browser";
import { GIT_CLOSE_EVENT } from "../git/keys";

const MENU_ID = "serv-row-menu";
const ITEM_SELECTOR = '[role="menuitem"]';
/** Feedback stays up long enough to read, then the menu closes. */
const FEEDBACK_MS = 900;

function closest(target: EventTarget | null, selector: string): HTMLElement | null {
  if (!target || typeof (target as Element).closest !== "function") return null;
  return (target as Element).closest(selector) as HTMLElement | null;
}

function currentNavigator(doc: Document): Navigator | null {
  return doc.defaultView?.navigator ?? (typeof navigator === "undefined" ? null : navigator);
}

/** Sidebar visitors can be hidden by the drawer; do not focus them. */
function canFocus(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const check = (el as HTMLElement & {
    checkVisibility?: (options?: { visibilityProperty?: boolean }) => boolean;
  }).checkVisibility;
  return typeof check !== "function" || check.call(el, { visibilityProperty: true });
}

/** Mac gets the Finder wording; every other platform gets the generic one. */
function revealLabel(nav: Navigator | null): string {
  const hint = `${nav?.platform ?? ""} ${nav?.userAgent ?? ""}`;
  return /mac/i.test(hint) ? "Reveal in Finder" : "Show in folder";
}

/** The served root is absolute; REL is root-relative with no leading slash. */
function absolutePath(root: string, rel: string): string {
  if (!rel) return root;
  return root.replace(/\/+$/, "") + "/" + rel;
}

export function initRowMenu(doc: Document): void {
  const menu = doc.getElementById(MENU_ID) as HTMLElement;
  if (!menu) return;
  const view = doc.defaultView;
  const nav = currentNavigator(doc);

  const revealItem = menu.querySelector<HTMLElement>('[data-action="reveal"]');
  if (revealItem) revealItem.textContent = revealLabel(nav);

  let openTrigger: HTMLElement | null = null;
  let feedback: { item: HTMLElement; label: string } | null = null;
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

  function items(): HTMLElement[] {
    return Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
  }

  function restoreFeedback(): void {
    clearTimeout(feedbackTimer);
    feedbackTimer = undefined;
    if (!feedback) return;
    feedback.item.textContent = feedback.label;
    feedback = null;
  }

  function showFeedback(item: HTMLElement, text: string): void {
    restoreFeedback();
    feedback = { item, label: item.textContent ?? "" };
    item.textContent = text;
    feedbackTimer = setTimeout(() => close(true), FEEDBACK_MS);
  }

  function close(returnFocus: boolean): void {
    const trigger = openTrigger;
    if (!trigger) return;
    openTrigger = null;
    // Focus before clearing aria-expanded: the CSS keeps an unfocused trigger
    // hidden, so that order would make focus() a no-op.
    if (returnFocus && canFocus(trigger)) trigger.focus();
    trigger.setAttribute("aria-expanded", "false");
    menu.hidden = true;
    menu.style.left = "";
    menu.style.top = "";
    restoreFeedback();
  }

  function position(trigger: HTMLElement): void {
    if (!view) return;
    const rect = trigger.getBoundingClientRect();
    const margin = 4;
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    // Right-align under the button, then pull both edges inside the viewport.
    let left = Math.min(rect.right - width, view.innerWidth - width - margin);
    if (left < margin) left = margin;
    let top = Math.min(rect.bottom + 2, view.innerHeight - height - margin);
    if (top < margin) top = margin;
    menu.style.left = left + "px";
    menu.style.top = top + "px";
  }

  function open(trigger: HTMLElement): void {
    if (openTrigger) close(false);
    // Never leave the git card open beside the menu.
    doc.dispatchEvent(new Event(GIT_CLOSE_EVENT));
    openTrigger = trigger;
    trigger.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    position(trigger);
    const first = items()[0];
    if (first) first.focus();
  }

  function reveal(path: string, item: HTMLElement): void {
    const trigger = openTrigger;
    fetch(resultHref(path) + "?reveal", {
      method: "POST",
      headers: { "X-Serv-Action": "reveal" },
    })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        if (openTrigger === trigger) close(true);
      })
      .catch(() => {
        if (openTrigger === trigger) showFeedback(item, "Couldn't reveal");
      });
  }

  function copy(text: string, item: HTMLElement): void {
    // Look the clipboard up at action time: some contexts expose it late.
    const clipboard = currentNavigator(doc)?.clipboard;
    if (!clipboard || !clipboard.writeText) {
      close(false);
      return;
    }
    const trigger = openTrigger;
    clipboard.writeText(text).then(() => {
      if (openTrigger === trigger) showFeedback(item, "Copied");
    }).catch(() => {
      if (openTrigger === trigger) showFeedback(item, "Couldn't copy");
    });
  }

  function runAction(item: HTMLElement): void {
    const trigger = openTrigger;
    if (!trigger) return;
    const rel = trigger.getAttribute("data-row-path") ?? "";
    switch (item.getAttribute("data-action")) {
      case "reveal":
        reveal(rel, item);
        break;
      case "copy-abs":
        copy(absolutePath(doc.body?.dataset.servRoot ?? "", rel), item);
        break;
      case "copy-rel":
        copy(rel || ".", item);
        break;
      default:
        close(false);
    }
  }

  doc.addEventListener("click", (event) => {
    const target = event.target;
    const trigger = closest(target, ".row-menu-btn");
    if (trigger) {
      // The button lives inside <summary>; keep the row from toggling or navigating.
      event.preventDefault();
      event.stopPropagation();
      if (trigger === openTrigger) close(true);
      else open(trigger);
      return;
    }
    if (!openTrigger) return;
    if (target && menu.contains(target as Node)) {
      const item = closest(target, "[data-action]");
      if (item) {
        event.preventDefault();
        runAction(item);
      }
      return;
    }
    close(false);
  });

  doc.addEventListener("keydown", (event) => {
    if (!openTrigger) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const list = items();
    if (list.length === 0) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const at = list.indexOf(doc.activeElement as HTMLElement);
    const start = at === -1 ? (step === 1 ? list.length - 1 : 0) : at;
    const next = (start + step + list.length) % list.length;
    list[next]?.focus();
  });

  // Scroll fires on the scroller, not through bubbling; attach to both known
  // sidebar containers so a row moving under the fixed menu closes it.
  const onScroll = () => close(false);
  doc.getElementById("serv-tree")?.addEventListener("scroll", onScroll, { passive: true });
  doc.querySelector(".tree.sidebar-scroll")?.addEventListener("scroll", onScroll, { passive: true });
}

if (typeof document !== "undefined") initRowMenu(document);
