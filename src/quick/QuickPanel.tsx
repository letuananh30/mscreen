import { Copy, LayoutGrid, Monitor, Pencil, Play, Scan, Square, Ticket, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type CaptureKind, type CaptureSaved } from "../lib/api";
import { captureTitle, dayLabel, formatBytes, timeLabel, useEvent } from "../library/Library";
import { prettyHotkey } from "../library/SettingsPanel";
import { clock } from "../recorder/RecorderBar";
import type { LibraryItem, QuickState, Settings } from "../types";
import "./quick.css";

/** Four columns, four rows in view; the rest of the newest captures scroll, older ones are in the library. */
const LIMIT = 60;

/**
 * The quick panel: a window in the corner of the screen with the latest captures in a grid, newest first,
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
  /** The user has reached for the panel during this showing: it no longer hides by itself. */
  const [held, setHeld] = useState(false);
  const [recording, setRecording] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const noteTimer = useRef<number>(undefined);
  const seq = useRef<number | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  const say = (text: string, error = false) => {
    setNote({ text, error });
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), 2500);
  };
  const fail = (what: string) => (e: unknown) => say(`${what} failed: ${e}`, true);

  const refresh = useCallback(() => {
    api.listLibrary().then((l) => setItems(l.items.slice(0, LIMIT)), () => undefined);
  }, []);

  /** A new seq is a new showing: the new capture selected, nothing left over from the last one. */
  const apply = useCallback((next: QuickState) => {
    if (seq.current !== next.seq) {
      setSelected(next.path);
      setHeld(false);
      setNote(null);
      grid.current?.scrollTo({ top: 0 });
    }
    seq.current = next.seq;
    setQuick(next);
  }, []);

  useEffect(() => {
    refresh();
    api.quickState().then(apply, () => undefined);
    api.getSettings().then(setSettings, () => undefined);
    api.recordingStatus().then((s) => setRecording(s.active), () => undefined);
  }, [refresh, apply]);

  useEvent<QuickState>("quick-changed", (next) => {
    apply(next);
    refresh();
  });
  useEvent("library-changed", refresh);
  // The editor saved over a capture: a new modified time gives its thumbnail a new address.
  useEvent<CaptureSaved>("capture-saved", ({ path, modifiedMs }) =>
    setItems((prev) => prev.map((i) => (i.path === path ? { ...i, modifiedMs } : i))),
  );
  useEvent<Settings>("settings-changed", setSettings);
  useEvent<boolean>("recording-changed", setRecording);

  const saving = quick?.saving ?? false;
  const current = items.find((i) => i.path === selected) ?? null;
  const limitMb = settings?.attachmentLimitMb ?? 0;
  const over = (it: LibraryItem) => (limitMb > 0 && it.size > limitMb * 1024 * 1024 ? `Over ${limitMb} MB` : null);

  const seconds = settings?.quickPanelSeconds ?? 5;
  const counting = !!quick?.autoHide && seconds > 0 && !quick.waiting && !saving && !held;

  const close = () => void api.hideQuick();
  const drag = (it: LibraryItem) => (e: React.DragEvent) => {
    // The shell takes over the drag, so the drop target gets the real file, as from Explorer.
    e.preventDefault();
    setSelected(it.path);
    setHeld(true);
    void api.startDrag([it.path]).catch(fail("Drag"));
  };
  const copy = (it: LibraryItem) => {
    // A recording cannot go on the clipboard as a picture: copy the file itself, as Explorer does.
    if (it.kind === "image") return api.copyFile(it.path).then(() => say("Copied to the clipboard"), fail("Copy"));
    return api.copyFiles([it.path]).then(() => say("Copied the file: paste it into a chat or an upload box"), fail("Copy"));
  };
  const edit = (it: LibraryItem) => void api.openEditor(it.path).catch(fail("Opening"));
  const capture = (kind: CaptureKind) => void api.startCapture(kind, "quick").catch(fail("Capture"));
  const openLibrary = () => {
    void api.showLibrary();
    close();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.ctrlKey && e.key.toLowerCase() === "c" && current) void copy(current);
      else if (e.key === "Enter" && current) edit(current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const ticket = settings?.activeTicket ?? "Inbox";
  const hotkey = (h: string | undefined) => (h ? ` (${prettyHotkey(h)})` : "");
  /** Today's captures show their time; older ones their day, since the grid has no day headings. */
  const when = (ms: number) => (dayLabel(ms) === "Today" ? timeLabel(ms) : dayLabel(ms));

  const tile = (it: LibraryItem) => {
    const video = it.kind === "video";
    const limit = over(it);
    return (
      <div
        key={it.path}
        className="quick-tile"
        aria-selected={it.path === selected}
        data-fresh={it.path === quick?.path || undefined}
        draggable
        onDragStart={drag(it)}
        onClick={() => setSelected(it.path)}
        onDoubleClick={() => edit(it)}
        title={`${captureTitle(it)} · ${it.ticket ?? "Inbox"}\nDrag into a chat, a ticket or a folder · Double-click to edit`}
      >
        <div className="quick-thumb">
          <img src={api.thumbUrl(it)} alt="" loading="lazy" decoding="async" draggable={false} />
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
        <span className="quick-ticket" title={`New captures go to ${ticket}`}>
          <Ticket size={15} />
          <span>{ticket}</span>
        </span>
        <div className="quick-actions">
          <button className="btn primary" onClick={() => capture("region")} title={`Capture an area${hotkey(settings?.hotkeyRegion)}`}>
            <Scan size={14} /> Area
          </button>
          <button
            className="btn"
            onClick={() => capture("fullscreen")}
            title={`Capture the screen under the mouse${hotkey(settings?.hotkeyFullscreen)}`}
          >
            <Monitor size={14} /> Screen
          </button>
          {recording ? (
            <button className="btn rec-stop-btn" onClick={() => void api.stopRecording().catch(fail("Stop"))} title="Stop and save the recording">
              <Square size={12} fill="currentColor" /> Stop
            </button>
          ) : (
            <button className="btn" onClick={() => capture("record-region")} title={`Record an area${hotkey(settings?.hotkeyRecord)}`}>
              <span className="rec-dot-mark" aria-hidden /> Record
            </button>
          )}
        </div>
        <button className="icon-btn" title="Open the library" onClick={openLibrary}>
          <LayoutGrid size={16} />
        </button>
        <button className="icon-btn" title="Close (Esc)" onClick={close}>
          <X size={16} />
        </button>
      </header>

      <div className="quick-grid" ref={grid}>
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
        {items.slice(0, saving ? LIMIT - 1 : LIMIT).map(tile)}
        {items.length === 0 && !saving && <div className="quick-empty">No captures yet. Capture an area or the screen.</div>}
        {items.length >= LIMIT && (
          <button className="quick-more" onClick={openLibrary}>
            Older captures are in the library
          </button>
        )}
      </div>

      <footer className="quick-foot">
        {note ? (
          <div className={note.error ? "quick-note error" : "quick-note"} title={note.text}>
            {note.text}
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
        <button className="btn" disabled={!current} onClick={() => current && void copy(current)} title="Copy (Ctrl+C)">
          <Copy size={14} /> Copy
        </button>
        <button
          className="btn"
          disabled={!current}
          onClick={() => current && edit(current)}
          title={current?.kind === "video" ? "Play and trim (Enter)" : "Mark it up in the editor (Enter)"}
        >
          <Pencil size={14} /> Edit
        </button>
      </footer>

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
