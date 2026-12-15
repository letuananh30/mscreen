import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isOnButton, isTextEntry } from "./dom";

class FakeElement {
  tagName: string;
  parentElement: FakeElement | null;
  private attrs: Record<string, string>;

  constructor(tag: string, attrs: Record<string, string> = {}, parent: FakeElement | null = null) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.parentElement = parent;
  }

  get type() {
    return this.attrs.type ?? "text";
  }

  getAttribute(name: string) {
    return this.attrs[name] ?? null;
  }

  hasAttribute(name: string) {
    return name in this.attrs;
  }

  matches(selector: string): boolean {
    return selector.split(",").some((part) => this.matchesOne(part.trim()));
  }

  closest(selector: string): FakeElement | null {
    let el: FakeElement | null = this;
    while (el) {
      if (el.matches(selector)) return el;
      el = el.parentElement;
    }
    return null;
  }

  private matchesOne(sel: string): boolean {
    const m = /^([a-zA-Z0-9-]*)((?:\[[^\]]+\]|:not\((?:[^()]|\([^)]*\))*\))*)$/.exec(sel);
    if (!m) return false;
    if (m[1] && m[1].toUpperCase() !== this.tagName) return false;
    const rest = m[2];
    for (const t of rest.match(/\[[^\]]+\]|:not\((?:[^()]|\([^)]*\))*\)/g) ?? []) {
      if (t.startsWith(":not(")) {
        if (this.matchesOne(t.slice(5, -1).trim())) return false;
      } else {
        const a = /^\[([^=\]~|^$*]+)(?:([~|^$*]?=)["']?([^"'\]]*)["']?)?\]$/.exec(t);
        if (!a) return false;
        const v = a[1] === "type" && this.tagName === "INPUT" ? this.type : this.getAttribute(a[1]);
        if (v === null) return false;
        if (a[2] === "=" && v !== a[3]) return false;
      }
    }
    return true;
  }
}

const el = (tag: string, attrs: Record<string, string> = {}, parent: FakeElement | null = null) =>
  new FakeElement(tag, attrs, parent) as unknown as EventTarget;

describe("dom helpers", () => {
  beforeEach(() => {
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLElement", FakeElement);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("isTextEntry", () => {
    it("DO-1: a text area is text entry", () => {
      expect(isTextEntry(el("textarea"))).toBe(true);
    });

    it("DO-1: a select is text entry", () => {
      expect(isTextEntry(el("select"))).toBe(true);
    });

    it.each(["text", "search", "number", "email", "password", "url", "tel"])("DO-1: an input of type %s is text entry", (type) => {
      expect(isTextEntry(el("input", { type }))).toBe(true);
    });

    it("DO-1: an input with no type is text entry", () => {
      expect(isTextEntry(el("input"))).toBe(true);
    });

    it.each(["checkbox", "color"])("DO-2: an input of type %s is not text entry", (type) => {
      expect(isTextEntry(el("input", { type }))).toBe(false);
    });

    it("DO-3: an element nested inside a text area counts", () => {
      const area = new FakeElement("textarea");
      expect(isTextEntry(new FakeElement("span", {}, area) as unknown as EventTarget)).toBe(true);
    });

    it("DO-3: an element nested several levels deep inside a select counts", () => {
      const select = new FakeElement("select");
      const group = new FakeElement("optgroup", {}, select);
      expect(isTextEntry(new FakeElement("option", {}, group) as unknown as EventTarget)).toBe(true);
    });

    it("DO-3: an element inside a checkbox's parent div is not text entry", () => {
      const div = new FakeElement("div");
      expect(isTextEntry(new FakeElement("input", { type: "checkbox" }, div) as unknown as EventTarget)).toBe(false);
    });

    it.each(["div", "span", "body", "button", "p"])("DO-5: a plain %s is not text entry", (tag) => {
      expect(isTextEntry(el(tag))).toBe(false);
    });

    it("DO-6: a null target is not text entry", () => {
      expect(isTextEntry(null)).toBe(false);
    });

    it("DO-6: a target that is not a DOM element is not text entry", () => {
      expect(isTextEntry({ addEventListener() {} } as unknown as EventTarget)).toBe(false);
    });
  });

  describe("isOnButton", () => {
    it("DO-4: a button is on a button", () => {
      expect(isOnButton(el("button"))).toBe(true);
    });

    it("DO-4: a link with href is on a button", () => {
      expect(isOnButton(el("a", { href: "https://example.com" }))).toBe(true);
    });

    it("DO-4: a summary is on a button", () => {
      expect(isOnButton(el("summary"))).toBe(true);
    });

    it.each(["button", "menuitem"])("DO-4: an element with role %s is on a button", (role) => {
      expect(isOnButton(el("div", { role }))).toBe(true);
    });

    it("DO-4: an element inside a button is on a button", () => {
      const b = new FakeElement("button");
      expect(isOnButton(new FakeElement("svg", {}, new FakeElement("span", {}, b)) as unknown as EventTarget)).toBe(true);
    });

    it("DO-4: an element inside a role=menuitem is on a button", () => {
      const m = new FakeElement("li", { role: "menuitem" });
      expect(isOnButton(new FakeElement("span", {}, m) as unknown as EventTarget)).toBe(true);
    });

    it.each(["div", "span", "body", "p"])("DO-5: a plain %s is not a button", (tag) => {
      expect(isOnButton(el(tag))).toBe(false);
    });

    it("DO-5: an anchor without href is not a button", () => {
      expect(isOnButton(el("a"))).toBe(false);
    });

    it("DO-5: a text area is not a button", () => {
      expect(isOnButton(el("textarea"))).toBe(false);
    });

    it("DO-6: a null target is not on a button", () => {
      expect(isOnButton(null)).toBe(false);
    });

    it("DO-6: a target that is not a DOM element is not on a button", () => {
      expect(isOnButton({ addEventListener() {} } as unknown as EventTarget)).toBe(false);
    });
  });
});
