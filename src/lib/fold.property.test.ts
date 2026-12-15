import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fold } from "./fold";

const tokens = [
  ..."abcdefghijklmnopqrstuvwxyz",
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  ..."0123456789 -_.,/",
  "đ",
  "Đ",
  "ễ",
  "Ễ",
  "ặ",
  "ư",
  "Ơ",
  "é",
  "É",
  "è",
  "ô",
  "ấ",
  "ễ",
  "ả",
  "ứ",
  "ô",
];
const piece = fc.array(fc.constantFrom(...tokens), { maxLength: 12 }).map((a) => a.join(""));
const ascii = fc.stringMatching(/^[a-z0-9 .,;:!?_\-/()]*$/);

describe("fold, for any text", () => {
  it("FO-1: letter case never matters", () => {
    fc.assert(
      fc.property(piece, (s) => {
        expect(fold(s.toUpperCase())).toBe(fold(s.toLowerCase()));
      }),
    );
  });

  it("FO-2: precomposed and decomposed forms fold the same", () => {
    fc.assert(
      fc.property(piece, (s) => {
        expect(fold(s.normalize("NFC"))).toBe(fold(s.normalize("NFD")));
      }),
    );
  });

  it("FO-2 and FO-3: the folded result has no accents and no đ", () => {
    fc.assert(
      fc.property(piece, (s) => {
        expect(fold(s)).toMatch(/^[a-z0-9 \-_.,/]*$/);
      }),
    );
  });

  it("FO-4: folding is idempotent", () => {
    fc.assert(
      fc.property(piece, (s) => {
        expect(fold(fold(s))).toBe(fold(s));
      }),
    );
  });

  it("FO-4: plain lowercase ASCII text is unchanged", () => {
    fc.assert(
      fc.property(ascii, (s) => {
        expect(fold(s)).toBe(s);
      }),
    );
  });

  it("FO-5: the folded part is always inside the folded whole", () => {
    fc.assert(
      fc.property(piece, piece, piece, (a, b, c) => {
        expect(fold(a + b + c).includes(fold(b))).toBe(true);
      }),
    );
  });
});
