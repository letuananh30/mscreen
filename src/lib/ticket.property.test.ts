import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sanitizeTicket } from "./ticket";

// What a user can type or paste as a ticket: any text, including control characters and emoji.
const typed = fc.string({ unit: "grapheme", maxLength: 120 });
const awkward = fc.string({ unit: fc.constantFrom(..."./\\:*?\"<>| _\t\nCONcon1aĐ"), maxLength: 30 });
const ticket = fc.oneof(typed, awkward);

describe("sanitizeTicket, for any text", () => {
  it("leaves no character that Windows forbids in a folder name", () => {
    fc.assert(
      fc.property(ticket, (raw) => {
        expect(sanitizeTicket(raw)).not.toMatch(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/);
      }),
    );
  });

  it("neither starts with a dot, underscore or space nor ends with a dot or space", () => {
    fc.assert(
      fc.property(ticket, (raw) => {
        const name = sanitizeTicket(raw);
        expect(name).not.toMatch(/^[._ ]/);
        expect(name).not.toMatch(/[. ]$/);
      }),
    );
  });

  it("never gives a name that Windows reserves for a device", () => {
    fc.assert(
      fc.property(ticket, (raw) => {
        const stem = sanitizeTicket(raw).split(".")[0];
        expect(stem).not.toMatch(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i);
      }),
    );
  });

  it("stays short enough for a path", () => {
    fc.assert(
      fc.property(ticket, (raw) => {
        expect([...sanitizeTicket(raw)].length).toBeLessThanOrEqual(82);
      }),
    );
  });
});
