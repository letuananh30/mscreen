// Flow: docs/flows/marquee.md
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A minimal hook runtime: state and refs keep their slot across renders, effects run once on the first.
const hooks = vi.hoisted(() => {
  const rt = { slots: [] as unknown[], i: 0, effects: [] as (() => void | (() => void))[] };
  return {
    rt,
    react: {
      useState<T>(init: T) {
        const i = rt.i++;
        if (!(i in rt.slots)) rt.slots[i] = init;
        return [rt.slots[i] as T, (v: T) => void (rt.slots[i] = v)] as const;
      },
      useRef<T>(init: T) {
        const i = rt.i++;
        if (!(i in rt.slots)) rt.slots[i] = { current: init };
        return rt.slots[i] as { current: T };
      },
      useEffect(fn: () => void | (() => void)) {
        const i = rt.i++;
        if (!(i in rt.slots)) {
          rt.slots[i] = true;
          rt.effects.push(fn);
        }
      },
    },
  };
});
vi.mock("react", () => hooks.react);

import { useMarquee } from "./useMarquee";

type Listener = (e: { clientX: number; clientY: number }) => void;

/** Captures in the list's content coordinates. */
const CARDS = {
  a: { left: 10, top: 10, width: 50, height: 40 },
  b: { left: 70, top: 10, width: 50, height: 40 },
  c: { left: 10, top: 400, width: 50, height: 40 },
};
const VIEW = { left: 0, top: 0, width: 300, height: 200 };
const SCROLLBAR_AT = 290;

let listeners: Map<string, Listener[]>;
let frames: Map<number, () => void>;
let nextFrame: number;
let host: ReturnType<typeof makeHost>;

function makeHost() {
  const h = {
    scrollLeft: 0,
    scrollTop: 0,
    clientLeft: 0,
    clientWidth: SCROLLBAR_AT,
    getBoundingClientRect: () => ({ ...VIEW, right: VIEW.left + VIEW.width, bottom: VIEW.top + VIEW.height }),
    querySelectorAll: () =>
      Object.entries(CARDS).map(([path, r]) => ({
        dataset: { path },
        getBoundingClientRect: () => ({
          left: VIEW.left + r.left - h.scrollLeft,
          top: VIEW.top + r.top - h.scrollTop,
          width: r.width,
          height: r.height,
        }),
      })),
  };
  return h;
}

function setup(selection: string[] = []) {
  const onSelect = vi.fn<(paths: string[]) => void>();
  const render = () => {
    hooks.rt.i = 0;
    return useMarquee(selection, onSelect);
  };
  render();
  for (const fn of hooks.rt.effects.splice(0)) fn();
  return { onSelect, render };
}

function press(
  render: () => ReturnType<typeof useMarquee>,
  x: number,
  y: number,
  opts: { button?: number; onCard?: boolean; ctrlKey?: boolean } = {},
) {
  render().onPointerDown({
    button: opts.button ?? 0,
    target: opts.onCard ? {} : host,
    currentTarget: host,
    clientX: x,
    clientY: y,
    ctrlKey: opts.ctrlKey ?? false,
    metaKey: false,
    preventDefault: () => undefined,
  } as never);
}

function fire(type: string, x = 0, y = 0) {
  for (const l of listeners.get(type) ?? []) l({ clientX: x, clientY: y });
}

function runFrame() {
  const pending = [...frames.values()];
  frames.clear();
  for (const f of pending) f();
}

beforeEach(() => {
  hooks.rt.slots = [];
  hooks.rt.effects = [];
  listeners = new Map();
  frames = new Map();
  nextFrame = 1;
  host = makeHost();
  vi.stubGlobal("window", {
    addEventListener: (t: string, l: Listener) => listeners.set(t, [...(listeners.get(t) ?? []), l]),
    removeEventListener: (t: string, l: Listener) => listeners.set(t, (listeners.get(t) ?? []).filter((x) => x !== l)),
  });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => {
    const id = nextFrame++;
    frames.set(id, f);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => vi.unstubAllGlobals());

describe("drag on the blank", () => {
  it("MQ-1: the box selects the captures it touches and follows the drag", () => {
    const { onSelect, render } = setup();
    press(render, 5, 5);
    fire("pointermove", 40, 30);
    expect(onSelect).toHaveBeenLastCalledWith(["a"]);
    fire("pointermove", 150, 60);
    expect(onSelect).toHaveBeenLastCalledWith(["a", "b"]);
    expect(render().box).toEqual({ left: 5, top: 5, width: 145, height: 55 });
  });

  it("MQ-2: a press on a card does not start a box", () => {
    const { onSelect, render } = setup();
    press(render, 15, 15, { onCard: true });
    fire("pointermove", 150, 60);
    expect(onSelect).not.toHaveBeenCalled();
    expect(render().box).toBeNull();
  });

  it("MQ-2: only the left button starts a box", () => {
    const { onSelect, render } = setup();
    press(render, 5, 5, { button: 2 });
    fire("pointermove", 150, 60);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("MQ-2: a press on the scrollbar does not start a box", () => {
    const { onSelect, render } = setup();
    press(render, SCROLLBAR_AT + 2, 5);
    fire("pointermove", 100, 60);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("MQ-3: a press that barely moves is a click: no box, and the click still clears", () => {
    const { onSelect, render } = setup();
    press(render, 5, 5);
    fire("pointermove", 6, 6);
    expect(onSelect).not.toHaveBeenCalled();
    expect(render().box).toBeNull();
    fire("pointerup");
    expect(render().consumeDrag()).toBe(false);
  });

  it("MQ-4: with Ctrl held, the box adds to the selection there was", () => {
    const { onSelect, render } = setup(["c"]);
    press(render, 5, 5, { ctrlKey: true });
    fire("pointermove", 40, 30);
    expect([...onSelect.mock.lastCall![0]].sort()).toEqual(["a", "c"]);
  });

  it("MQ-4: without Ctrl, the box replaces the selection", () => {
    const { onSelect, render } = setup(["c"]);
    press(render, 5, 5);
    fire("pointermove", 40, 30);
    expect(onSelect).toHaveBeenLastCalledWith(["a"]);
  });
});

describe("the end of a drag", () => {
  it("MQ-5: the click that ends a drag is ignored once", () => {
    const { render } = setup();
    press(render, 5, 5);
    fire("pointermove", 150, 60);
    fire("pointerup");
    expect(render().consumeDrag()).toBe(true);
    expect(render().consumeDrag()).toBe(false);
  });

  it.each(["pointerup", "pointercancel", "blur"])("MQ-6: %s removes the box and keeps the selection", (type) => {
    const { onSelect, render } = setup();
    press(render, 5, 5);
    fire("pointermove", 150, 60);
    const calls = onSelect.mock.calls.length;
    fire(type);
    expect(render().box).toBeNull();
    fire("pointermove", 10, 10);
    expect(onSelect.mock.calls.length).toBe(calls);
  });
});

describe("scrolling during a drag", () => {
  it("MQ-7: near the bottom edge the list scrolls, and the box reaches captures out of view", () => {
    const { onSelect, render } = setup();
    press(render, 5, 5);
    fire("pointermove", 40, VIEW.height - 2);
    expect(onSelect.mock.lastCall![0]).not.toContain("c");
    for (let i = 0; i < 40; i++) runFrame();
    expect(host.scrollTop).toBeGreaterThan(0);
    expect(onSelect.mock.lastCall![0]).toContain("c");
  });

  it("MQ-7: near the top edge the list scrolls up", () => {
    host.scrollTop = 300;
    const { render } = setup();
    press(render, 5, 150);
    fire("pointermove", 40, 2);
    runFrame();
    expect(host.scrollTop).toBeLessThan(300);
  });

  it("MQ-7: away from the edges the list does not scroll", () => {
    const { render } = setup();
    press(render, 5, 5);
    fire("pointermove", 40, 100);
    runFrame();
    runFrame();
    expect(host.scrollTop).toBe(0);
  });

  it("MQ-7: scrolling is faster nearer the edge, and limited", () => {
    const stepAt = (clientY: number) => {
      hooks.rt.slots = [];
      hooks.rt.effects = [];
      listeners = new Map();
      host = makeHost();
      const { render } = setup();
      press(render, 5, 5);
      fire("pointermove", 40, clientY);
      runFrame();
      return host.scrollTop;
    };
    const inBand = stepAt(VIEW.height - 20);
    const atEdge = stepAt(VIEW.height - 1);
    const farOut = stepAt(VIEW.height + 2000);
    expect(inBand).toBeGreaterThan(0);
    expect(atEdge).toBeGreaterThan(inBand);
    expect(farOut).toBeLessThan(VIEW.height / 2);
  });

  it("MQ-8: the box stays anchored where it started when the list scrolls", () => {
    const { render } = setup();
    press(render, 20, 30);
    host.scrollTop = 100;
    fire("pointermove", 80, 90);
    expect(render().box).toMatchObject({ left: 20, top: 30, height: 160 });
  });

  it("MQ-9: the same selection is not reported again on every move", () => {
    const { onSelect, render } = setup();
    press(render, 5, 5);
    fire("pointermove", 40, 30);
    fire("pointermove", 42, 32);
    fire("pointermove", 44, 34);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
