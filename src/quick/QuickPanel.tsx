import { Combine, Copy, FolderInput, LayoutGrid, Monitor, Pencil, Play, Scan, Square, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type CaptureKind, type CaptureSaved } from "../lib/api";
import { isOnButton, isTextEntry } from "../lib/dom";
import { ProblemNotice, useProblem } from "../lib/Problem";
import { CombineDialog, combineTicketFor } from "../library/CombineDialog";
import { ContextMenu, type MenuEntry } from "../library/ContextMenu";
import { captureTitle, dayLabel, formatBytes, timeLabel, useEvent } from "../library/Library";
import { prettyHotkey } from "../library/SettingsPanel";
import { TicketPicker } from "../library/TicketPicker";
import { useMarquee } from "../library/useMarquee";
import { clock } from "../recorder/RecorderBar";
import type { LibraryItem, QuickState, Settings, TicketInfo } from "../types";
import "./quick.css";

/** Three columns, big enough to tell captures apart; the rest of the newest scroll, older ones are in the library. */
const LIMIT = 60;
/** Captures read beyond LIMIT, so ones made while the panel is open can be added without dropping any. */
const SPARE = 40;
const COLUMNS = 3;
/** A row of the library's menu and its frame, in px (library.css): the Move to menu holds what fits above its button. */
const MENU_ROW = 30;
const MENU_FRAME = 10;

/**
 * The quick panel: a window in the corner of the screen with the latest captures in a grid, oldest first and
 * the newest appended last, scrolled into view,
 * to drag into a chat or a ticket without opening the library. After a capture it hides itself once its
 * seconds have run out, unless the user reaches for it first: the mouse over it or a drag stops the count,
 * and the panel then stays until closed or the next capture.
 */
export function QuickPanel() {
  const [quick, setQuick] = useState<QuickState | null>(null);
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  /** The tile Copy, Edit and the keyboard act on: the capture just made, or one the user clicked. */
  const [selected, setSelected] = useState<string | null>(null);
  /** Every tile picked: the selected one, plus any added with Ctrl+click or Shift+click to combine or copy together. */
  const [picked, setPickedState] = useState<string[]>([]);
  // Read by clicks that follow each other before a render, so each one counts.
  const pickedNow = useRef<string[]>([]);
  const setPicked = (next: string[]) => {
    pickedNow.current = next;
    setPickedState(next);
  };
  /** The screenshots in the Combine dialog while it is open. */
  const [combining, setCombining] = useState<LibraryItem[] | null>(null);
  /** The user has reached for the panel during this showing: it no longer hides by itself. */
  const [held, setHeld] = useState(false);
  const [recording, setRecording] = useState(false);
  const [tickets, setTickets] = useState<TicketInfo[]>([]);
  /** A short confirmation; failures go to `problem`, which stays until closed. */
  const [note, setNote] = useState<string | null>(null);
  const { problem, setProblem, fail } = useProblem();
  /** The Move to menu, opened above its button with as many rows as fit. */
  const [menu, setMenu] = useState<{ x: number; y: number; flipFrom: number; rows: number; focus: boolean } | null>(null);
  /** The tile the keyboard is on (roving tabindex); Enter or Space selects it. */
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const noteTimer = useRef<number>(undefined);
  // A drag on the blank between tiles picks every tile its box touches; a drag on a tile still takes it out.
  const marquee = useMarquee(picked, (paths) => {
    setPicked(paths);
    setSelected((s) => (s && paths.includes(s) ? s : (paths[0] ?? null)));
    setHeld(true);
  });
  const seq = useRef<number | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  /** Scroll to the newest, at the bottom, once the captures it waits for are drawn. */
  const toNewest = useRef(true);
  /** The panel is on screen. Out of sight it changes without showing it: no glide, no fade, no smooth scroll. */
  const onScreen = useRef(false);
  /** The oldest capture at the top of the grid when it came on screen: kept there while the panel is open. */
  const oldest = useRef<string | null>(null);

  const say = (text: string) => {
    setNote(text);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), 2500);
  };
  const closeMenu = useCallback(() => setMenu(null), []);

  const refresh = useCallback(
    (): Promise<void> =>
      api.listLibrary().then(
        (l) => {
          setItems(l.items.slice(0, LIMIT + SPARE));
          setTickets(l.tickets);
        },
        () => undefined,
      ),
    [],
  );

  /**
   * A hidden panel about to show: the list read, the new capture's tile drawn with its picture decoded, the
   * grid at the newest, all out of sight; then the backend may show it. It shows anyway after a while.
   */
  const getReady = useCallback(
    async (next: QuickState) => {
      await refresh();
      const until = performance.now() + 400;
      const tile = () =>
        next.path ? grid.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(next.path)}"]`) : grid.current;
      while (!tile() && performance.now() < until) await new Promise((r) => setTimeout(r, 10));
      const img = next.path ? tile()?.querySelector("img") : null;
      if (img) await Promise.race([img.decode().catch(() => undefined), new Promise((r) => setTimeout(r, 250))]);
      await api.quickReady(next.seq).catch(() => undefined);
      // What changes from here on is seen as it happens.
      setTimeout(() => (onScreen.current = true), 50);
    },
    [refresh],
  );

  /**
   * A new seq is a new showing. After a capture, that capture is selected; opened again from the tray (no
   * capture), or while a recording is saved, the tiles picked before stay picked.
   */
  const apply = useCallback(
    (next: QuickState) => {
      const fresh = seq.current !== next.seq;
      if (fresh) {
        if (next.path) {
          setSelected(next.path);
          setPicked([next.path]);
        }
        setHeld(false);
        setNote(null);
        toNewest.current = true;
        onScreen.current = next.shown;
      }
      seq.current = next.seq;
      setQuick(next);
      if (fresh && !next.shown) void getReady(next);
      else void refresh();
    },
    [getReady, refresh],
  );

  useEffect(() => {
    void refresh();
    api.quickState().then(apply, () => undefined);
    api.getSettings().then(setSettings, () => undefined);
    api.recordingStatus().then((s) => setRecording(s.active), () => undefined);
  }, [refresh, apply]);

  useEvent<QuickState>("quick-changed", apply);
  useEvent("quick-hidden", () => (onScreen.current = false));
  useEvent("library-changed", refresh);
  // The panel widens before the Combine dialog opens, so it opens at its full size, and narrows once it has closed.
  const openCombine = (shots: LibraryItem[]) =>
    void api
      .setQuickWide(true)
      .catch(() => undefined)
      .finally(() => setCombining(shots));
  useEffect(() => {
    if (!combining) void api.setQuickWide(false).catch(() => undefined);
  }, [combining]);
  // The editor saved over a capture: a new modified time gives its thumbnail a new address.
  useEvent<CaptureSaved>("capture-saved", ({ path, modifiedMs }) =>
    setItems((prev) => prev.map((i) => (i.path === path ? { ...i, modifiedMs } : i))),
  );
  useEvent<Settings>("settings-changed", setSettings);
  useEvent<boolean>("recording-changed", setRecording);

  const saving = quick?.saving ?? false;
  // With one tile left picked after Ctrl+clicks, that one is what Copy, Move and Edit act on.
  const primary = picked.length === 1 ? picked[0] : selected;
  const current = items.find((i) => i.path === primary) ?? null;
  const pickedItems = items.filter((i) => picked.includes(i.path));
  const several = pickedItems.length > 1;
  const combinable = several && pickedItems.every((i) => i.kind === "image");
  /** Click picks one tile; Ctrl or Shift+click adds it to the picked ones, or takes it out. */
  const pick = (path: string, add: boolean) => {
    if (!add) {
      setSelected(path);
      setPicked([path]);
      return;
    }
    const prev = pickedNow.current;
    const has = prev.includes(path);
    setPicked(has ? prev.filter((p) => p !== path) : [...prev, path]);
    setSelected((s) => (has ? (s === path ? null : s) : path));
    setHeld(true);
  };
  const limitMb = settings?.attachmentLimitMb ?? 0;
  const over = (it: LibraryItem) => (limitMb > 0 && it.size > limitMb * 1024 * 1024 ? `Over ${limitMb} MB` : null);

  const seconds = settings?.quickPanelSeconds ?? 5;
  // A problem on screen keeps the panel up: it must not vanish before it is read.
  const counting = !!quick?.autoHide && seconds > 0 && !quick.waiting && !saving && !held && !problem && !combining;

  const close = () => void api.hideQuick();
  const drag = (it: LibraryItem) => (e: React.DragEvent) => {
    // The shell takes over the drag, so the drop target gets the real file, as from Explorer.
    e.preventDefault();
    setHeld(true);
    // Dragging one of several picked tiles takes them all along.
    const paths = several && picked.includes(it.path) ? pickedItems.map((i) => i.path) : [it.path];
    if (paths.length === 1) pick(it.path, false);
    void api.startDrag(paths).catch(fail("Drag", undefined, "Drag it again, or use Copy and paste it."));
  };
  const copy = (it: LibraryItem): Promise<void> => {
    const again = () => void copy(it);
    // A recording cannot go on the clipboard as a picture: copy the file itself, as Explorer does.
    if (it.kind === "image") return api.copyFile(it.path).then(() => say("Copied to clipboard"), fail("Copy", again));
    return api.copyFiles([it.path]).then(() => say("Copied the file: paste it into a chat or an upload box"), fail("Copy", again));
  };
  const copyPicked = (): Promise<void> =>
    api
      .copyFiles(pickedItems.map((i) => i.path))
      .then(() => say(`Copied ${pickedItems.length} files: paste them into a chat or an upload box`), fail("Copy", () => void copyPicked()));
  const combined = (path: string, count: number) => {
    setCombining(null);
    setSelected(path);
    setPicked([path]);
    say(`Combined ${count} screenshots: drag or copy the new one`);
    toNewest.current = true;
    void refresh();
  };
  /** The captures waiting for the user to confirm their delete, shown in place of the footer. */
  const [confirming, setConfirming] = useState<LibraryItem[] | null>(null);
  // Focused when the confirm shows, so Enter deletes and the keys stay on the confirm.
  const deleteButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming) deleteButton.current?.focus();
  }, [confirming]);
  const toDelete = several ? pickedItems : current ? [current] : [];
  const deleteNow = async (doomed: LibraryItem[]) => {
    setConfirming(null);
    setHeld(true);
    const results = await Promise.allSettled(doomed.map((it) => api.deleteItem(it.path)));
    const failed = doomed.filter((_, i) => results[i].status === "rejected");
    const gone = new Set(doomed.filter((it) => !failed.includes(it)).map((it) => it.path));
    setPicked(pickedNow.current.filter((p) => !gone.has(p)));
    setSelected((s) => (s && gone.has(s) ? null : s));
    void refresh();
    if (failed.length) {
      const reason = results.find((r): r is PromiseRejectedResult => r.status === "rejected")?.reason;
      fail("Delete", () => void deleteNow(failed))(reason);
    } else {
      say(gone.size === 1 ? "Moved to the Recycle Bin" : `Moved ${gone.size} captures to the Recycle Bin`);
    }
  };
  /** Asks first, unless the user turned that off in Settings (as the library does). */
  const requestDelete = () => {
    if (toDelete.length === 0) return;
    if (settings?.confirmDelete === false) void deleteNow(toDelete);
    else setConfirming(toDelete);
  };

  const openLabel = (it: LibraryItem | null) => (it?.kind === "video" ? "Open in player" : "Open in editor");
  const edit = (it: LibraryItem) => void api.openEditor(it.path).catch(fail(openLabel(it), () => edit(it)));
  const capture = (kind: CaptureKind) => void api.startCapture(kind, "quick").catch(fail("Capture", () => capture(kind)));
  const stop = () => void api.stopRecording().catch(fail("Stop", stop));
  const openLibrary = () => {
    void api.showLibrary();
    close();
  };

  const setActive = (ticket: string | null): Promise<void> =>
    api.setActiveTicket(ticket).then(
      () => setSettings((s) => (s ? { ...s, activeTicket: ticket } : s)),
      fail("Changing the ticket", () => void setActive(ticket)),
    );
  const createTicket = (name: string): Promise<void> =>
    api.createTicket(name).then(setActive, fail("Creating the ticket", () => void createTicket(name)));
  const move = (it: LibraryItem, ticket: string | null): Promise<void> =>
    api.moveItem(it.path, ticket).then((next) => {
      setSelected((s) => (s === it.path ? next : s));
      setPicked(pickedNow.current.map((p) => (p === it.path ? next : p)));
      say(`Moved to ${ticket ?? "Inbox"}`);
      void refresh();
    }, fail("Move", () => void move(it, ticket)));

  const openMove = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    // The panel is a fixed window: the menu opens upward and holds as many destinations as fit above the button.
    const fit = Math.floor((r.top - 4 - 6 - MENU_FRAME) / MENU_ROW);
    const rows = Math.max(1, Math.min(tickets.length + 1, fit));
    setMenu({ x: r.left, y: r.top - 4 - (rows * MENU_ROW + MENU_FRAME), flipFrom: r.right, rows, focus: e.detail === 0 });
  };
  const moveEntries = (it: LibraryItem, rows: number): MenuEntry[] => {
    const here = it.ticket ?? null;
    const destinations = [{ label: "Inbox", value: null as string | null }, ...tickets.map((t) => ({ label: t.name, value: t.name }))];
    return destinations.slice(0, rows).map((d) => ({
      label: d.label,
      hint: d.value === here ? "current" : undefined,
      disabled: d.value === here,
      onSelect: () => void move(it, d.value),
    }));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The ticket field and a focused button keep their own keys; the Combine dialog keeps all of them.
      if (e.defaultPrevented || isTextEntry(e.target) || combining) return;
      if (confirming) {
        // Enter is the focused Delete button's own; Esc steps back.
        if (e.key === "Escape") setConfirming(null);
        return;
      }
      if (e.key === "Delete") requestDelete();
      else if (e.key === "Escape") {
        if (problem) setProblem(null);
        else if (several) pick(selected ?? picked[0], false);
        else close();
      } else if (e.ctrlKey && e.key.toLowerCase() === "c" && several) void copyPicked();
      else if (e.ctrlKey && e.key.toLowerCase() === "c" && current) void copy(current);
      else if (e.key === "Enter" && current && !isOnButton(e.target)) edit(current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const hotkey = (h: string | undefined) => (h ? ` (${prettyHotkey(h)})` : "");
  /** Today's captures show their time; older ones their day, since the grid has no day headings. */
  const when = (ms: number) => (dayLabel(ms) === "Today" ? timeLabel(ms) : dayLabel(ms));

  // At the limit, a new capture would push the oldest out of the top and move every tile a cell. While the
  // panel is on screen nothing leaves: the list grows from the oldest it showed, and is trimmed out of sight.
  let count = saving ? LIMIT - 1 : LIMIT;
  const kept = onScreen.current && oldest.current ? items.findIndex((i) => i.path === oldest.current) : -1;
  if (kept >= 0) count = Math.max(count, kept + 1);
  const shown = items.slice(0, count);
  if (!onScreen.current) oldest.current = shown[shown.length - 1]?.path ?? null;
  /**
   * Oldest first: a new capture is appended in the next free cell, and nothing already there moves. Keeping
   * the newest always in the bottom-right corner would move every tile a cell at each capture.
   */
  const ordered = [...shown].reverse();
  useLayoutEffect(() => {
    const g = grid.current;
    if (!g || (!toNewest.current && !saving) || (items.length === 0 && !saving)) return;
    // A row's worth glides into view; from far up (the panel just opened) it jumps, rather than scroll a long way.
    const far = g.scrollHeight - g.clientHeight - g.scrollTop > g.clientHeight / 2;
    g.scrollTo({ top: g.scrollHeight, behavior: far || !onScreen.current ? "auto" : "smooth" });
    toNewest.current = false;
  }, [items, saving]);

  // A new capture fades in where it is appended. When tiles do move (one deleted before them), each glides
  // a cell along its row (FLIP) rather than jumping; one that wraps to the end of the row above comes in from
  // the right instead of crossing the whole row. Out of sight (`onScreen` false) nothing is animated.
  const tileSpots = useRef<{ width: number; spots: Map<string, [number, number]> } | null>(null);
  useLayoutEffect(() => {
    const g = grid.current;
    if (!g) return;
    const spots = new Map<string, [number, number]>();
    const tiles = [...g.querySelectorAll<HTMLElement>(".quick-tile[data-path]")];
    for (const el of tiles) {
      // The cell from layout, in the grid's content (the grid is the offset parent, so scrolling moves
      // nothing), not getBoundingClientRect: that one includes a glide still running, and a render in its
      // middle would read a spot between two cells and glide again.
      spots.set(el.dataset.path!, [el.offsetLeft, el.offsetTop]);
    }
    const before = tileSpots.current;
    tileSpots.current = { width: g.clientWidth, spots };
    // The first showing, and a resize (the wide Combine layout), are not moves to show.
    if (!before || before.width !== g.clientWidth || !onScreen.current) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const step = (tiles[0]?.offsetWidth ?? 0) + (Number.parseFloat(getComputedStyle(g).columnGap) || 0);
    for (const el of tiles) {
      const now = spots.get(el.dataset.path!)!;
      const was = before.spots.get(el.dataset.path!);
      if (!was) {
        el.animate([{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "ease-out" });
      } else if (was[1] !== now[1]) {
        // Wrapped to another row: up (moved back) it comes in from the right, down from the left.
        for (const a of el.getAnimations()) a.cancel();
        const from = now[1] < was[1] ? step : -step;
        el.animate([{ opacity: 0, transform: `translateX(${from}px)` }, { opacity: 1, transform: "none" }], {
          duration: 220,
          easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        });
      } else if (was[0] !== now[0]) {
        // Moved again mid-glide (two deletes close together): start from where it is seen, not its old cell.
        const running = getComputedStyle(el).transform;
        const seen = new DOMMatrixReadOnly(running === "none" ? undefined : running);
        for (const a of el.getAnimations()) a.cancel();
        el.animate([{ transform: `translateX(${was[0] - now[0] + seen.m41}px)` }, { transform: "none" }], {
          duration: 220,
          easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        });
      }
    }
  });
  const has = (path: string | null) => !!path && shown.some((i) => i.path === path);
  /** The one tile in the Tab order: the one the keyboard was on, else the selected one, else the newest. */
  const rover = has(focusPath) ? focusPath : has(selected) ? selected : (shown[0]?.path ?? null);
  const tileKey = (index: number, it: LibraryItem) => (e: React.KeyboardEvent) => {
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS } as Record<string, number>)[e.key];
    if (step) {
      e.preventDefault();
      const next = Math.min(Math.max(index + step, 0), ordered.length - 1);
      grid.current?.querySelectorAll<HTMLElement>('[role="option"]')[next]?.focus();
    } else if (e.key === " " || (e.key === "Enter" && it.path !== selected)) {
      // Enter on the selected tile goes on to the window: it opens it, as Enter does anywhere in the panel.
      e.preventDefault();
      e.stopPropagation();
      pick(it.path, e.key === " " && (e.ctrlKey || e.shiftKey));
    }
  };

  const tile = (it: LibraryItem, index: number) => {
    const video = it.kind === "video";
    const limit = over(it);
    return (
      <div
        key={it.path}
        className="quick-tile"
        role="option"
        aria-label={captureTitle(it)}
        aria-selected={picked.includes(it.path)}
        data-path={it.path}
        tabIndex={it.path === rover ? 0 : -1}
        data-fresh={it.path === quick?.path || undefined}
        draggable
        onDragStart={drag(it)}
        onFocus={() => setFocusPath(it.path)}
        onKeyDown={tileKey(index, it)}
        onClick={(e) => pick(it.path, e.ctrlKey || e.shiftKey || e.metaKey)}
        onDoubleClick={() => edit(it)}
        title={`${captureTitle(it)} · ${it.ticket ?? "Inbox"}\nDrag into a chat, a ticket or a folder · Double-click to ${openLabel(it).toLowerCase()} · Ctrl+click to pick several`}
      >
        <div className="quick-thumb">
          {/* Not lazy: a hidden panel loads every picture before it shows, so none pops in once seen. */}
          <img src={api.thumbUrl(it)} alt="" decoding="async" draggable={false} />
          {video && (
            <span className="video-badge">
              <Play size={9} fill="currentColor" />
              {it.durationMs != null && clock(it.durationMs)}
            </span>
          )}
          {limit && (
            <span className="quick-limit" title="Bigger than the tracker takes: compress or export it in the library">
              {limit}
            </span>
          )}
        </div>
        <div className="quick-caption">
          <span>{when(it.modifiedMs)}</span>
          <span>{formatBytes(it.size)}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="quick" onMouseEnter={() => setHeld(true)} onMouseMove={() => held || setHeld(true)}>
      <header className="quick-head">
        <div className="quick-dest">
          <span className="quick-dest-label">New captures go to</span>
          <TicketPicker
            active={settings?.activeTicket ?? null}
            tickets={tickets}
            onPick={(t) => void setActive(t)}
            onCreate={(name) => void createTicket(name)}
          />
        </div>
        {/* Too narrow for the full phrases: the short words show, the full phrase is the name and tooltip. */}
        <div className="quick-actions">
          <button
            className="btn primary"
            onClick={() => capture("region")}
            aria-label="Capture area"
            title={`Capture area${hotkey(settings?.hotkeyRegion)}`}
          >
            <Scan size={14} /> Area
          </button>
          <button
            className="btn"
            onClick={() => capture("fullscreen")}
            aria-label="Capture screen"
            title={`Capture screen${hotkey(settings?.hotkeyFullscreen)}`}
          >
            <Monitor size={14} /> Screen
          </button>
          {recording ? (
            <button className="btn rec-stop-btn" onClick={stop} title="Stop and save the recording">
              <Square size={12} fill="currentColor" /> Stop
            </button>
          ) : (
            <button
              className="btn"
              onClick={() => capture("record-region")}
              aria-label="Record area"
              title={`Record area${hotkey(settings?.hotkeyRecord)}`}
            >
              <span className="rec-dot-mark" aria-hidden /> Record
            </button>
          )}
        </div>
        <button className="icon-btn" title="Open the library" aria-label="Open the library" onClick={openLibrary}>
          <LayoutGrid size={16} />
        </button>
        <button className="icon-btn" title="Close" aria-label="Close" onClick={close}>
          <X size={16} />
        </button>
      </header>

      <div className="quick-grid" ref={grid} role="listbox" aria-label="Captures" onPointerDown={marquee.onPointerDown}>
        {marquee.box && <div className="marquee" style={marquee.box} />}
        {items.length > shown.length && (
          <button className="quick-more" onClick={openLibrary}>
            Older captures are in the library
          </button>
        )}
        {ordered.map((it, index) => tile(it, index))}
        {saving && (
          <div className="quick-tile saving" data-fresh>
            <div className="quick-thumb">
              <span className="quick-spinner" aria-hidden />
            </div>
            <div className="quick-caption">
              <span>Saving…</span>
            </div>
          </div>
        )}
        {items.length === 0 && !saving && <div className="quick-empty">No captures yet. Capture an area or the screen.</div>}
      </div>

      <footer className="quick-foot">
        {confirming ? (
          <>
            <div className="quick-text" role="alert">
              <div className="quick-title">
                {confirming.length === 1 ? `Delete ${captureTitle(confirming[0])}?` : `Delete ${confirming.length} captures?`}
              </div>
              <div className="quick-sub">
                {confirming.length === 1 ? "It goes" : "They go"} to the Recycle Bin, with the original and annotations
              </div>
            </div>
            <button className="btn" onClick={() => setConfirming(null)}>
              Cancel
            </button>
            <button ref={deleteButton} className="btn danger" onClick={() => void deleteNow(confirming)}>
              <Trash2 size={14} /> Delete
            </button>
          </>
        ) : note ? (
          <div className="quick-note" role="status" title={note}>
            {note}
          </div>
        ) : several ? (
          <div className="quick-text">
            <div className="quick-title">{pickedItems.length} selected</div>
            <div className="quick-sub">Ctrl+click adds or removes one · Esc keeps just the last</div>
          </div>
        ) : current ? (
          <div className="quick-text">
            <div className="quick-title" title={captureTitle(current)}>
              {captureTitle(current)}
            </div>
            <div className="quick-sub">
              {[
                current.kind === "video"
                  ? `Recording${current.durationMs != null ? ` ${clock(current.durationMs)}` : ""}`
                  : "Screenshot",
                current.ticket ?? "Inbox",
                quick?.copied && current.path === quick.path ? "Copied" : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </div>
        ) : (
          <div className="quick-text quick-sub">Click a capture, or drag it into a chat or a ticket</div>
        )}
        {confirming ? null : several ? (
          <>
            <button className="btn" onClick={() => void copyPicked()} title={`Copy ${pickedItems.length} files (Ctrl+C)`}>
              <Copy size={14} /> Copy
            </button>
            <button
              className="btn primary"
              disabled={!combinable}
              onClick={() => openCombine(pickedItems)}
              title={combinable ? "Combine into one image: side by side, top to bottom or in a grid" : "Only screenshots can be combined, not recordings"}
            >
              <Combine size={14} /> Combine
            </button>
            <button className="icon-btn" onClick={requestDelete} aria-label={`Delete ${pickedItems.length} captures`} title="Delete (Del)">
              <Trash2 size={16} />
            </button>
          </>
        ) : (
          <>
            <button className="btn" disabled={!current} onClick={openMove} aria-haspopup="menu" title="Move to">
              <FolderInput size={14} /> Move to
            </button>
            <button
              className="btn"
              disabled={!current}
              onClick={() => current && void copy(current)}
              title={current?.kind === "video" ? "Copy file" : "Copy screenshot"}
            >
              <Copy size={14} /> Copy
            </button>
            <button
              className="btn"
              disabled={!current}
              onClick={() => current && edit(current)}
              aria-label={openLabel(current)}
              title={openLabel(current)}
            >
              <Pencil size={14} /> Edit
            </button>
            <button className="icon-btn" disabled={!current} onClick={requestDelete} aria-label="Delete" title="Delete (Del)">
              <Trash2 size={16} />
            </button>
          </>
        )}
      </footer>

      {problem && (
        <div className="notices">
          <ProblemNotice problem={problem} onClose={() => setProblem(null)} />
        </div>
      )}
      {combining && (
        <CombineDialog
          key={combining.map((i) => i.path).join("|")}
          items={combining}
          titleOf={captureTitle}
          ticket={combineTicketFor(combining, settings?.activeTicket ?? null)}
          preview="fill"
          onClose={() => setCombining(null)}
          onCombined={combined}
          onError={(what, e) => fail(what)(e)}
        />
      )}
      {menu && current && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          flipFrom={menu.flipFrom}
          autoFocus={menu.focus}
          entries={moveEntries(current, menu.rows)}
          onClose={closeMenu}
        />
      )}

      {counting && (
        <div
          key={quick?.seq}
          className="quick-timer"
          style={{ animationDuration: `${seconds}s` }}
          onAnimationEnd={close}
        />
      )}
    </div>
  );
}
