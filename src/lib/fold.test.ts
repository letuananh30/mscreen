import { describe, expect, it } from "vitest";
import { fold } from "./fold";

describe("fold", () => {
  it("FO-1: strings differing only in case fold the same", () => {
    expect(fold("Hello World")).toBe(fold("hELLO wORLD"));
    expect(fold("ABC")).toBe("abc");
  });

  it("FO-2: accents are ignored", () => {
    expect(fold("Nguyễn")).toBe("nguyen");
    expect(fold("café")).toBe("cafe");
  });

  it("FO-2: precomposed and decomposed input fold the same", () => {
    const composed = "Nguyễn";
    const decomposed = "Nguyễn";
    expect(composed).not.toBe(decomposed);
    expect(fold(decomposed)).toBe(fold(composed));
    expect(fold(decomposed)).toBe("nguyen");
  });

  it("FO-3: đ and Đ fold to d", () => {
    expect(fold("đ")).toBe("d");
    expect(fold("Đ")).toBe("d");
    expect(fold("Đặng")).toBe("dang");
    expect(fold("đường")).toBe("duong");
  });

  it("FO-4: plain lowercase ASCII, digits, spaces and punctuation are unchanged", () => {
    const s = "ticket-123 (abc), x_y/z: done!";
    expect(fold(s)).toBe(s);
  });

  it("FO-4: folding twice is the same as folding once", () => {
    const s = "Đặng Văn NGUYỄN café";
    expect(fold(fold(s))).toBe(fold(s));
  });

  it("FO-5: a folded part is found inside the folded whole", () => {
    expect(fold("Nguyễn Văn An").includes(fold("nguyen"))).toBe(true);
    expect(fold("Đặng Thị Hoa").includes(fold("dang"))).toBe(true);
    expect(fold("Đặng Thị Hoa").includes(fold("Thị"))).toBe(true);
  });

  it("FO-6: the empty string folds to the empty string", () => {
    expect(fold("")).toBe("");
  });
});
