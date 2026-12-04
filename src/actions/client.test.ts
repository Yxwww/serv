import { afterEach, describe, expect, test } from "bun:test";
import { initRowMenu } from "./client";
import { GIT_CLOSE_EVENT, ROW_MENU_CLOSE_EVENT, ROW_MENU_NEXT_EVENT, ROW_MENU_PREV_EVENT } from "../git/keys";

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

type FakeElement = {
  tagName: string;
  id: string;
  className: string;
  hidden: boolean;
  textContent: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  children: FakeElement[];
  parent: FakeElement | null;
  isConnected: boolean;
  listeners: Map<string, ((event: any) => void)[]>;
  rect: Rect;
  offsetWidth: number;
  offsetHeight: number;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  getBoundingClientRect(): Rect;
  addEventListener(type: string, fn: (event: any) => void, options?: unknown): void;
  focus(): void;
  contains(other: FakeElement): boolean;
  closest(selector: string): FakeElement | null;
  querySelector(selector: string): FakeElement | null;
  querySelectorAll(selector: string): FakeElement[];
  append(...items: FakeElement[]): void;
};

function rect(top: number, right = 210, height = 20): Rect {
  return { left: 10, top, right, bottom: top + height, width: right - 10, height };
}

function matches(node: FakeElement, selector: string): boolean {
  if (selector === ".row-menu-btn") return node.className.split(/\s+/).includes("row-menu-btn");
  if (selector === '[data-action="reveal"]') return node.getAttribute("data-action") === "reveal";
  if (selector === "[data-action]") return node.attrs.has("data-action");
  return false;
}

function fakeDocument() {
  const active: { current: FakeElement | null } = { current: null };

  function element(tag = "div"): FakeElement {
    const node: FakeElement = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      hidden: false,
      textContent: "",
      style: {},
      dataset: {},
      attrs: new Map(),
      children: [],
      parent: null,
      isConnected: true,
      listeners: new Map(),
      rect: rect(0),
      offsetWidth: 180,
      offsetHeight: 96,
      setAttribute(name, value) {
        node.attrs.set(name, value);
      },
      getAttribute(name) {
        return node.attrs.get(name) ?? null;
      },
      removeAttribute(name) {
        node.attrs.delete(name);
      },
      getBoundingClientRect() {
        return node.rect;
      },
      addEventListener(type, fn) {
        const list = node.listeners.get(type) ?? [];
        list.push(fn);
        node.listeners.set(type, list);
      },
      focus() {
        // Mirror the CSS: a row trigger is hidden unless expanded or already
        // focused, so focusing one after clearing aria-expanded must no-op.
        const trigger = node.className.split(/\s+/).includes("row-menu-btn");
        if (trigger && node.getAttribute("aria-expanded") !== "true" && active.current !== node) return;
        active.current = node;
      },
      contains(other) {
        let cursor: FakeElement | null = other;
        while (cursor) {
          if (cursor === node) return true;
          cursor = cursor.parent;
        }
        return false;
      },
      closest(selector) {
        if (matches(node, selector)) return node;
        return node.parent?.closest(selector) ?? null;
      },
      querySelector(selector) {
        return node.children.find((child) => matches(child, selector)) ?? null;
      },
      querySelectorAll(selector) {
        if (selector === '[role="menuitem"]') {
          return node.children.filter((child) => child.getAttribute("role") === "menuitem");
        }
        return [];
      },
      append(...items) {
        for (const item of items) {
          item.parent = node;
          node.children.push(item);
        }
      },
    };
    return node;
  }

  const body = element("body");
  body.dataset.servRoot = "/Users/me/proj";

  const menu = element("div");
  menu.id = "serv-row-menu";
  menu.className = "row-menu";
  menu.hidden = true;
  menu.setAttribute("role", "menu");
  const reveal = element("button");
  reveal.setAttribute("role", "menuitem");
  reveal.setAttribute("data-action", "reveal");
  reveal.textContent = "Reveal in Finder";
  const copyAbs = element("button");
  copyAbs.setAttribute("role", "menuitem");
  copyAbs.setAttribute("data-action", "copy-abs");
  copyAbs.textContent = "Copy path";
  const copyRel = element("button");
  copyRel.setAttribute("role", "menuitem");
  copyRel.setAttribute("data-action", "copy-rel");
  copyRel.textContent = "Copy relative path";
  menu.append(reveal, copyAbs, copyRel);

  const nested = element("button");
  nested.className = "row-menu-btn";
  nested.setAttribute("data-row-path", "docs/readme.md");
  nested.setAttribute("aria-expanded", "false");
  nested.rect = rect(200);
  const root = element("button");
  root.className = "row-menu-btn";
  root.setAttribute("data-row-path", "");
  root.setAttribute("aria-expanded", "false");
  root.rect = rect(20);

  const outside = element("main");
  body.append(menu, nested, root, outside);

  const sidebar = element("aside");
  sidebar.id = "serv-tree";
  const scroller = element("nav");
  scroller.className = "tree sidebar-scroll";

  const dispatched: string[] = [];
  const listeners = new Map<string, ((event: any) => void)[]>();
  const byId = new Map<string, FakeElement>([
    ["serv-row-menu", menu],
    ["serv-tree", sidebar],
  ]);

  const doc = {
    body,
    get activeElement() {
      return active.current;
    },
    defaultView: {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener() {},
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (selector: string) => (selector === ".tree.sidebar-scroll" ? scroller : null),
    addEventListener(type: string, fn: (event: any) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatchEvent(event: { type: string }) {
      dispatched.push(event.type);
      return true;
    },
    listeners,
  };

  function fire(type: string, target: FakeElement) {
    let prevented = 0;
    let stopped = 0;
    const event = {
      target,
      preventDefault: () => prevented++,
      stopPropagation: () => stopped++,
    };
    for (const fn of listeners.get(type) ?? []) fn(event);
    return { prevented, stopped };
  }

  function fireScroll(node: FakeElement) {
    for (const fn of node.listeners.get("scroll") ?? []) fn({ target: node });
  }

  function key(name: string) {
    const type =
      name === "Escape" ? ROW_MENU_CLOSE_EVENT : name === "ArrowDown" ? ROW_MENU_NEXT_EVENT : ROW_MENU_PREV_EVENT;
    for (const fn of listeners.get(type) ?? []) fn({});
  }

  return {
    doc: doc as unknown as Document,
    menu,
    reveal,
    copyAbs,
    copyRel,
    nested,
    root,
    outside,
    scroller,
    dispatched,
    items: [reveal, copyAbs, copyRel],
    click: (target: FakeElement) => fire("click", target),
    key,
    fireScroll,
    active: () => active.current,
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const savedFetch = globalThis.fetch;
const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
afterEach(() => {
  globalThis.fetch = savedFetch;
  if (savedNavigator) Object.defineProperty(globalThis, "navigator", savedNavigator);
  else delete (globalThis as { navigator?: Navigator }).navigator;
});

function stubClipboard(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { platform: "MacIntel", userAgent: "test", clipboard: { writeText } },
  });
}

describe("row menu client", () => {
  test("opens and closes from the button, Esc and an outside click", () => {
    const fake = fakeDocument();
    initRowMenu(fake.doc);

    const opened = fake.click(fake.nested);
    expect(opened.prevented).toBe(1);
    expect(opened.stopped).toBe(1);
    expect(fake.menu.hidden).toBe(false);
    expect(fake.nested.getAttribute("aria-expanded")).toBe("true");
    expect(fake.active()).toBe(fake.items[0]);
    expect(fake.dispatched).toEqual([GIT_CLOSE_EVENT]);
    expect(fake.menu.style.left).not.toBe("");
    expect(fake.menu.style.top).not.toBe("");

    fake.click(fake.nested);
    expect(fake.menu.hidden).toBe(true);
    expect(fake.nested.getAttribute("aria-expanded")).toBe("false");
    expect(fake.active()).toBe(fake.nested);

    fake.click(fake.nested);
    fake.key("Escape");
    expect(fake.menu.hidden).toBe(true);
    expect(fake.active()).toBe(fake.nested);

    fake.click(fake.nested);
    fake.click(fake.outside);
    expect(fake.menu.hidden).toBe(true);
    expect(fake.nested.getAttribute("aria-expanded")).toBe("false");
    expect(fake.active()).not.toBe(fake.nested);
  });

  test("arrow keys move focus between the items", () => {
    const fake = fakeDocument();
    initRowMenu(fake.doc);
    fake.click(fake.nested);
    expect(fake.active()).toBe(fake.reveal);

    fake.key("ArrowDown");
    expect(fake.active()).toBe(fake.copyAbs);
    fake.key("ArrowDown");
    expect(fake.active()).toBe(fake.copyRel);
    fake.key("ArrowDown");
    expect(fake.active()).toBe(fake.reveal);
    fake.key("ArrowUp");
    expect(fake.active()).toBe(fake.copyRel);
  });

  test("a scroll of the sidebar closes the menu", () => {
    const fake = fakeDocument();
    initRowMenu(fake.doc);
    fake.click(fake.nested);
    fake.fireScroll(fake.scroller);
    expect(fake.menu.hidden).toBe(true);
  });

  test("labels reveal for the platform once", () => {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { platform: "Win32", userAgent: "Windows" },
    });
    const fake = fakeDocument();
    initRowMenu(fake.doc);
    expect(fake.reveal.textContent).toBe("Show in folder");
  });

  test("Copy path and Copy relative path write the exact strings", async () => {
    const fake = fakeDocument();
    initRowMenu(fake.doc);
    const copied: string[] = [];
    stubClipboard((text) => {
      copied.push(text);
      return Promise.resolve();
    });

    fake.click(fake.nested);
    fake.click(fake.copyAbs);
    await flush();
    expect(copied.at(-1)).toBe("/Users/me/proj/docs/readme.md");
    expect(fake.copyAbs.textContent).toBe("Copied");

    fake.click(fake.nested); // toggles closed, restoring the label
    fake.click(fake.nested);
    fake.click(fake.copyRel);
    await flush();
    expect(copied.at(-1)).toBe("docs/readme.md");

    fake.click(fake.nested);
    fake.click(fake.root);
    fake.click(fake.copyAbs);
    await flush();
    expect(copied.at(-1)).toBe("/Users/me/proj");

    fake.click(fake.root);
    fake.click(fake.root);
    fake.click(fake.copyRel);
    await flush();
    expect(copied.at(-1)).toBe(".");
  });

  test("Reveal POSTs to the result href with the action header", async () => {
    const fake = fakeDocument();
    initRowMenu(fake.doc);
    const calls: { url: string; init: RequestInit }[] = [];
    globalThis.fetch = ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve({ ok: true, status: 204 });
    }) as unknown as typeof fetch;

    fake.click(fake.nested);
    fake.click(fake.reveal);
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/docs/readme.md?reveal");
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.headers).toEqual({ "X-Serv-Action": "reveal" });
    expect(fake.menu.hidden).toBe(true);
    expect(fake.active()).toBe(fake.nested);

    fake.click(fake.root);
    fake.click(fake.reveal);
    await flush();
    expect(calls[1].url).toBe("/?reveal");
  });

  test("a failed reveal shows the failure message instead of closing silently", async () => {
    const fake = fakeDocument();
    initRowMenu(fake.doc);
    // Platform wording comes from the host navigator; assert the failure path
    // restores whatever label the client installed.
    const revealLabel = fake.reveal.textContent;

    globalThis.fetch = (() =>
      Promise.resolve({ ok: false, status: 403 })) as unknown as typeof fetch;
    fake.click(fake.nested);
    fake.click(fake.reveal);
    await flush();
    expect(fake.reveal.textContent).toBe("Couldn't reveal");
    expect(fake.menu.hidden).toBe(false);

    // Unlike copy feedback, the failure notice must not time the menu out.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(fake.menu.hidden).toBe(false);
    expect(fake.reveal.textContent).toBe("Couldn't reveal");

    // Reopening restores the label for the next attempt.
    fake.click(fake.nested);
    expect(fake.reveal.textContent).toBe(revealLabel);
    globalThis.fetch = (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
    fake.click(fake.nested);
    fake.click(fake.reveal);
    await flush();
    expect(fake.reveal.textContent).toBe("Couldn't reveal");
    expect(fake.menu.hidden).toBe(false);
  });
});
