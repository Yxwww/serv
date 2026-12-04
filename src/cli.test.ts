import { describe, expect, test } from "bun:test";
import { shortcutAction } from "./cli";

describe("shortcutAction", () => {
  test("maps o, q and h, ignoring case and surrounding whitespace", () => {
    expect(shortcutAction("o")).toBe("open");
    expect(shortcutAction(" O ")).toBe("open");
    expect(shortcutAction("q")).toBe("quit");
    expect(shortcutAction("Q")).toBe("quit");
    expect(shortcutAction("h")).toBe("help");
    expect(shortcutAction(" h\n")).toBe("help");
    expect(shortcutAction("")).toBeNull();
    expect(shortcutAction("   ")).toBeNull();
    expect(shortcutAction("open")).toBeNull();
    expect(shortcutAction("?")).toBeNull();
  });
});
