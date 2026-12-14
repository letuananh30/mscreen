import { describe, expect, it } from "vitest";
import { sanitizeTicket } from "./ticket";

describe("sanitizeTicket", () => {
  // The same cases as `library::sanitize_ticket` in Rust, so the preview matches the folder made on disk.
  it.each([
    ["  AX-1234 ", "AX-1234"],
    ["a/b:c*d", "a-b-c-d"],
    ["..hidden", "hidden"],
    ["_inbox", "inbox"],
    ["name. . ", "name"],
    ["con", "T-con"],
    ["COM3.log", "T-COM3.log"],
    ["COM0", "COM0"],
    ["Lỗi đăng nhập", "Lỗi đăng nhập"],
    ["   ", ""],
  ])("%j becomes %j", (raw, expected) => {
    expect(sanitizeTicket(raw)).toBe(expected);
  });

  it("replaces control characters", () => {
    expect(sanitizeTicket("a\u0001b\u007fc")).toBe("a-b-c");
  });

  it("keeps at most 80 characters, then trims the end", () => {
    expect(sanitizeTicket("x".repeat(79) + ". tail")).toBe("x".repeat(79));
  });

  it("strips only leading dots, underscores and spaces, and only trailing dots and spaces", () => {
    expect(sanitizeTicket("._ _.a_b._ . .")).toBe("a_b._");
    expect(sanitizeTicket("...")).toBe("");
  });

  it("trims a long run of dots and spaces left after the cut to 80 characters", () => {
    expect(sanitizeTicket("a" + " .".repeat(50_000) + "!")).toBe("a");
  });
});
