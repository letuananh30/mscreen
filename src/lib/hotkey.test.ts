import { describe, expect, it } from "vitest";
import { takesTypingKey } from "./hotkey";

describe("takesTypingKey", () => {
  it.each(["KeyA", "Shift+KeyA", "Digit1", "Space", "Enter", "Shift+Backspace"])("is true for %s", (h) => {
    expect(takesTypingKey(h)).toBe(true);
  });

  it.each(["Ctrl+KeyA", "Alt+Digit1", "Super+KeyS", "Ctrl+Shift+KeyA"])("is false with Ctrl, Alt or Win: %s", (h) => {
    expect(takesTypingKey(h)).toBe(false);
  });

  it.each(["F9", "Shift+F24", "PrintScreen", "Shift+PrintScreen", "Pause", "ScrollLock", "Insert"])(
    "is false for a key no app types with: %s",
    (h) => {
      expect(takesTypingKey(h)).toBe(false);
    },
  );
});
