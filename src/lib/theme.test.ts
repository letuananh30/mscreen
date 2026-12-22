// Flow: docs/flows/theme.md
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settingsListeners: ((s: { theme: string }) => void)[] = [];

vi.mock("./api", () => ({
  api: {
    getSettings: () => new Promise(() => undefined),
    on: (_event: string, cb: (s: { theme: string }) => void) => {
      settingsListeners.push(cb);
      return Promise.resolve(() => undefined);
    },
  },
}));

let store: Map<string, string>;
let root: { dataset: Record<string, string> };

beforeEach(() => {
  vi.resetModules();
  settingsListeners.length = 0;
  store = new Map();
  root = { dataset: {} };
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
  });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  vi.stubGlobal("document", { documentElement: root });
});
afterEach(() => vi.unstubAllGlobals());

async function start() {
  const { initTheme } = await import("./theme");
  initTheme();
}

describe("theme", () => {
  it("TH-1: picking pink dark shows it and keeps it for the next start", async () => {
    await start();
    for (const cb of settingsListeners) cb({ theme: "pinkdark" });
    expect(root.dataset.theme).toBe("pinkdark");

    // The next start reads what was kept.
    vi.resetModules();
    root.dataset = {};
    await start();
    expect(root.dataset.theme).toBe("pinkdark");
  });

  it("TH-2: a stored value that is not a theme falls back to light", async () => {
    store.set("mscreen.theme", "rainbow");
    await start();
    expect(root.dataset.theme).toBe("light");
  });
});
