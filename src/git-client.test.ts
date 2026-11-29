import { afterEach, describe, expect, test } from "bun:test";
import { initGitPopover } from "./git-client";

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

type FakeElement = {
  tagName: string;
  id: string;
  className: string;
  hidden: boolean;
  innerHTML: string;
  textContent: string;
  style: Record<string, string>;
  attrs: Map<string, string>;
  children: FakeElement[];
  parent: FakeElement | null;
  isConnected: boolean;
  listeners: Map<string, ((event: any) => void)[]>;
  rect: Rect;
  offsetHeight: number;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  getBoundingClientRect(): Rect;
  addEventListener(type: string, fn: (event: any) => void): void;
  focus(): void;
  contains(node: FakeElement): boolean;
  closest(selector: string): FakeElement | null;
  querySelector(selector: string): FakeElement | null;
  append(...items: FakeElement[]): void;
};

function rect(top: number, height = 20): Rect {
  return { left: 10, top, right: 210, bottom: top + height, width: 200, height };
}

function element(tag = "div"): FakeElement {
  const node: FakeElement = {
    tagName: tag.toUpperCase(),
    id: "",
    className: "",
    hidden: false,
    innerHTML: "",
    textContent: "",
    style: {},
    attrs: new Map(),
    children: [],
    parent: null,
    isConnected: true,
    listeners: new Map(),
    rect: rect(0),
    offsetHeight: 300,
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
      state.activeElement = node;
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
      if (selector === "[data-git-path]" && node.attrs.has("data-git-path")) return node;
      if (selector === "[data-git-copy]" && node.attrs.has("data-git-copy")) return node;
      return node.parent?.closest(selector) ?? null;
    },
    querySelector(selector) {
      if (selector === ".git-popover-arrow") {
        return node.children.find((child) => child.className.split(" ").includes("git-popover-arrow")) ?? null;
      }
      if (selector === "a, button") return null;
      return null;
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

const state: { activeElement: FakeElement | null } = { activeElement: null };

function click(doc: { listeners: Map<string, ((event: any) => void)[]> }, target: FakeElement): { prevented: number } {
  let prevented = 0;
  const event = {
    target,
    preventDefault: () => prevented++,
    stopPropagation: () => {},
  };
  for (const fn of doc.listeners.get("click") ?? []) fn(event);
  return { prevented };
}

function keymapClose(doc: { listeners: Map<string, ((event: any) => void)[]> }): void {
  for (const fn of doc.listeners.get("serv:git-close") ?? []) fn({});
}

function fakeDocument() {
  state.activeElement = null;
  const popover = element("div");
  popover.id = "serv-git-popover";
  popover.hidden = true;
  const body = element("div");
  body.id = "serv-git-popover-body";
  popover.append(body);
  const arrow = element("div");
  arrow.className = "git-popover-arrow";
  popover.append(arrow);
  const sidebar = element("aside");
  sidebar.id = "serv-tree";
  sidebar.rect = { left: 0, top: 0, right: 260, bottom: 800, width: 260, height: 800 };
  const tree = element("nav");
  tree.className = "tree sidebar-scroll";
  const one = element("button");
  one.attrs.set("data-git-path", "one");
  one.rect = rect(20);
  const two = element("button");
  two.attrs.set("data-git-path", "two");
  two.rect = rect(200);
  const main = element("main");
  const byId = new Map<string, FakeElement>([
    ["serv-git-popover", popover],
    ["serv-git-popover-body", body],
    ["serv-tree", sidebar],
  ]);
  const listeners = new Map<string, ((event: any) => void)[]>();
  const doc = {
    defaultView: {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener() {},
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (selector: string) => (selector === ".tree.sidebar-scroll" ? tree : null),
    addEventListener(type: string, fn: (event: any) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    listeners,
  };
  return {
    doc: doc as unknown as Document,
    popover,
    body,
    one,
    two,
    main,
    active: () => state.activeElement,
  };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const savedFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = savedFetch;
});

function stubFetch(): void {
  globalThis.fetch = ((url: string) =>
    Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(`<div data-url="${url}">card</div>`),
    })) as unknown as typeof fetch;
}

describe("git popover client", () => {
  test("opens, switches, closes on Esc, re-click and an outside click", async () => {
    const fake = fakeDocument();
    initGitPopover(fake.doc);
    stubFetch();

    click(fake.doc as unknown as { listeners: Map<string, ((event: any) => void)[]> }, fake.one);
    await flush();
    expect(fake.popover.hidden).toBe(false);
    expect(fake.one.getAttribute("aria-expanded")).toBe("true");
    expect(fake.body.innerHTML).toContain("/one/?git");
    expect(fake.popover.style.top).not.toBe("");
    expect(fake.active()).toBe(fake.popover);

    // Another line switches the one popover and its expanded state.
    click(fake.doc as unknown as { listeners: Map<string, ((event: any) => void)[]> }, fake.two);
    await flush();
    expect(fake.popover.hidden).toBe(false);
    expect(fake.one.getAttribute("aria-expanded")).toBe("false");
    expect(fake.two.getAttribute("aria-expanded")).toBe("true");
    expect(fake.body.innerHTML).toContain("/two/?git");

    // Esc goes through the keymap as this event, and returns focus.
    keymapClose(fake.doc as unknown as { listeners: Map<string, ((event: any) => void)[]> });
    expect(fake.popover.hidden).toBe(true);
    expect(fake.two.getAttribute("aria-expanded")).toBe("false");
    expect(fake.active()).toBe(fake.two);

    // A second click on the same line closes and returns focus.
    click(fake.doc as unknown as { listeners: Map<string, ((event: any) => void)[]> }, fake.two);
    await flush();
    expect(fake.popover.hidden).toBe(false);
    click(fake.doc as unknown as { listeners: Map<string, ((event: any) => void)[]> }, fake.two);
    expect(fake.popover.hidden).toBe(true);
    expect(fake.active()).toBe(fake.two);

    // An outside click closes without stealing focus back to the line.
    click(fake.doc as unknown as { listeners: Map<string, ((event: any) => void)[]> }, fake.one);
    await flush();
    click(fake.doc as unknown as { listeners: Map<string, ((event: any) => void)[]> }, fake.main);
    expect(fake.popover.hidden).toBe(true);
    expect(fake.active()).not.toBe(fake.one);
  });
});
