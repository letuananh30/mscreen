import {
  Copy,
  ExternalLink,
  FileOutput,
  Folder,
  FolderInput,
  FolderOpen,
  Images,
  Inbox,
  Monitor,
  Pencil,
  Pin,
  Play,
  Plus,
  Scan,
  Settings as SettingsIcon,
  Shrink,
  Square,
  Ticket,
  Trash2,
  TriangleAlert,
  Video,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type CaptureSaved, type LibraryListing } from "../lib/api";
import { isTextEntry } from "../lib/dom";
import { sanitizeTicket } from "../lib/ticket";
import { clock } from "../recorder/RecorderBar";
import type { ExportFormat, ExportItem, HotkeyStatus, LibraryItem, Settings } from "../types";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { prettyHotkey, SettingsPanel } from "./SettingsPanel";
import "./library.css";

const ALL = "*";
const INBOX = "";
/** The exports folder in the sidebar; ":" cannot appear in a ticket name. */
const EXPORTS = ":exports";
/** One sub-folder of the exports folder, by its name on disk ("_inbox" or a ticket). */
const exportFolderScope = (folder: string) => `${EXPORTS}/${folder}`;
const folderLabel = (folder: string) => (folder === "_inbox" ? "Inbox" : folder);
/** New captures are named after their time stamp; such cards show the window title instead. */
const DEFAULT_NAME = /^\d{4}-\d{2}-\d{2}_\d{6}(-\d+)?$/;

function fileOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** "name.ext" → ["name", ".ext"]; a name without a dot has no extension. */
function splitExt(file: string): [string, string] {
  const dot = file.lastIndexOf(".");
  return dot > 0 ? [file.slice(0, dot), file.slice(dot)] : [file, ""];
}

const VIDEO_FORMATS: { id: ExportFormat; label: string; hint?: string }[] = [
  { id: "mp4", label: "MP4" },
  { id: "webm", label: "WebM", hint: "VP9" },
  { id: "mkv", label: "MKV" },
  { id: "mov", label: "MOV" },
  { id: "gif", label: "GIF", hint: "no sound" },
];

const EXPORT_FORMATS: { id: ExportFormat; label: string; hint?: string }[] = [
  { id: "png", label: "PNG" },
  { id: "jpeg", label: "JPEG" },
  { id: "webp", label: "WebP" },
  { id: "webp-lossless", label: "WebP lossless", hint: "smallest, exact" },
  { id: "avif", label: "AVIF" },
  { id: "bmp", label: "BMP" },
  { id: "tiff", label: "TIFF" },
];

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** Lowercase, accent-free form so "nguyen" matches "Nguyễn". */
function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();
}

function dayLabel(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
}

function timeLabel(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function useEvent<T>(event: Parameters<typeof api.on>[0], cb: (payload: T) => void) {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    void api.on<T>(event, (p) => ref.current(p)).then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, [event]);
}

export function Library() {
  const [listing, setListing] = useState<LibraryListing>({ tickets: [], items: [] });
  const listingRef = useRef(listing);
  listingRef.current = listing;
  const [exports, setExports] = useState<ExportItem[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hotkeys, setHotkeys] = useState<HotkeyStatus | null>(null);
  const [scope, setScope] = useState<string>(ALL);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  // The card a Shift+click range starts from.
  const anchor = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [ticketMenu, setTicketMenu] = useState<{ x: number; y: number; name: string } | null>(null);
  /** The ticket waiting for the user to confirm its deletion. */
  const [confirmTicket, setConfirmTicket] = useState<string | null>(null);
  /** Captures or exported files waiting for the user to confirm their deletion. */
  const [pendingDelete, setPendingDelete] = useState<{ paths: string[]; dontAsk: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Percent done of the export under way; null when none is. */
  const [progress, setProgress] = useState<number | null>(null);
  /** The capture or exported file being renamed: its name without the extension, which stays. */
  const [renaming, setRenaming] = useState<{ path: string; original: string; name: string; ext: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [newTicket, setNewTicket] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), msg.length > 60 ? 4000 : 2200);
  };

  const fail = (what: string) => (e: unknown) => showToast(`${what} failed: ${e}`);

  const refresh = useCallback(async () => {
    try {
      const [lib, exp] = await Promise.all([api.listLibrary(), api.listExports()]);
      setListing(lib);
      setExports(exp);
    } catch (e) {
      showToast(`Could not read the library: ${e}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
    api.getSettings().then(setSettings, fail("Loading settings"));
    api.hotkeyStatus().then(setHotkeys, () => undefined);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  useEvent("library-changed", () => void refresh());
  useEvent<CaptureSaved>("capture-saved", ({ path, modifiedMs }) => {
    if (!listingRef.current.items.some((i) => i.path === path)) return void refresh();
    setListing((prev) => {
      const items = prev.items
        .map((i) => (i.path === path ? { ...i, modifiedMs } : i))
        .sort((a, b) => b.modifiedMs - a.modifiedMs);
      const ticket = items.find((i) => i.path === path)?.ticket;
      const tickets = prev.tickets
        .map((t) => (t.name === ticket ? { ...t, modifiedMs: Math.max(t.modifiedMs, modifiedMs) } : t))
        .sort((a, b) => b.modifiedMs - a.modifiedMs);
      return { items, tickets };
    });
  });
  useEvent<Settings>("settings-changed", (s) => setSettings(s));
  useEvent("open-settings", () => setShowSettings(true));
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    api.recordingStatus().then((s) => setRecording(s.active), () => undefined);
  }, []);
  useEvent<boolean>("recording-changed", (on) => setRecording(on));
  useEvent<number>("export-progress", (p) => setProgress((prev) => (prev === null ? null : Math.max(prev, p))));

  const { items, tickets } = listing;
  const inboxCount = useMemo(() => items.filter((i) => i.ticket === null).length, [items]);

  const visible = useMemo(() => {
    const q = fold(query.trim());
    return items.filter((it) => {
      if (scope !== ALL && (scope === INBOX ? it.ticket !== null : it.ticket !== scope)) return false;
      if (!q) return true;
      return fold(`${it.name} ${it.ticket ?? "inbox"} ${it.windowTitle ?? ""}`).includes(q);
    });
  }, [items, scope, query]);

  const inExports = scope === EXPORTS || scope.startsWith(`${EXPORTS}/`);
  const exportFolder = scope.startsWith(`${EXPORTS}/`) ? scope.slice(EXPORTS.length + 1) : null;
  const exportFolders = useMemo(() => {
    const map = new Map<string, { name: string; count: number; size: number; modifiedMs: number }>();
    for (const x of exports) {
      if (x.folder === null) continue;
      const f = map.get(x.folder) ?? { name: x.folder, count: 0, size: 0, modifiedMs: 0 };
      f.count += 1;
      f.size += x.size;
      f.modifiedMs = Math.max(f.modifiedMs, x.modifiedMs);
      map.set(x.folder, f);
    }
    return [...map.values()].sort((a, b) => b.modifiedMs - a.modifiedMs);
  }, [exports]);
  /** The top level of Exports shows its folders; a search there looks inside all of them instead. */
  const showFolders = scope === EXPORTS && !query.trim();
  const visibleExports = useMemo(() => {
    const q = fold(query.trim());
    return exports.filter((x) => {
      if (exportFolder !== null) {
        if (x.folder !== exportFolder) return false;
      } else if (!q && x.folder !== null) {
        return false;
      }
      return !q || fold(`${x.name} ${x.folder ? folderLabel(x.folder) : ""} ${x.format}`).includes(q);
    });
  }, [exports, query, exportFolder]);
  /** The cards on screen, in order: captures, or the files in the exports folder. */
  const shown: { path: string; modifiedMs: number }[] = inExports ? visibleExports : visible;

  const selectedPaths = useMemo(() => {
    const set = new Set(selection);
    return shown.filter((i) => set.has(i.path)).map((i) => i.path);
  }, [shown, selection]);
  const current: LibraryItem | undefined =
    !inExports && selectedPaths.length === 1 ? visible.find((i) => i.path === selectedPaths[0]) : undefined;

  const selectOnly = (path: string | null) => {
    setSelection(path ? [path] : []);
    anchor.current = path;
  };

  /** Click selects one card, Ctrl+click toggles one, Shift+click selects the range from the last click. */
  const clickCard = (path: string, e: React.MouseEvent) => {
    if (e.shiftKey && anchor.current) {
      const a = shown.findIndex((i) => i.path === anchor.current);
      const b = shown.findIndex((i) => i.path === path);
      if (a !== -1 && b !== -1) {
        const range = shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((i) => i.path);
        setSelection((prev) => (e.ctrlKey || e.metaKey ? [...new Set([...prev, ...range])] : range));
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      setSelection((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]));
      anchor.current = path;
      return;
    }
    selectOnly(path);
  };

  const openMenu = (path: string, e: React.MouseEvent) => {
    e.preventDefault();
    if (!selection.includes(path)) selectOnly(path);
    setMenu({ x: e.clientX, y: e.clientY });
  };

  const setActive = async (ticket: string | null) => {
    try {
      await api.setActiveTicket(ticket);
      setSettings((s) => (s ? { ...s, activeTicket: ticket } : s));
    } catch (e) {
      fail("Changing the ticket")(e);
    }
  };

  const createTicket = async () => {
    const name = sanitizeTicket(newTicket ?? "");
    setNewTicket(null);
    if (!name) return;
    try {
      const created = await api.createTicket(name);
      await setActive(created);
      setScope(created);
      await refresh();
    } catch (e) {
      fail("Creating the ticket")(e);
    }
  };

  const open = (path: string) => api.openEditor(path).catch(fail("Opening"));
  const copy = (paths: string[]) => {
    // Exports and recordings cannot go on the clipboard as an image: copy the file itself.
    const single = paths.length === 1 && !inExports ? items.find((i) => i.path === paths[0]) : undefined;
    if (single?.kind === "image") {
      return api.copyFile(paths[0]).then(() => showToast("Copied to clipboard"), fail("Copy"));
    }
    return api
      .copyFiles(paths)
      .then(() => showToast(`Copied ${plural(paths.length, "file")}: paste into a folder, upload box or chat`), fail("Copy"));
  };
  const reveal = (paths: string[]) => api.reveal(paths).catch(fail("Show in folder"));

  const startRename = (path: string) => {
    const [stem, ext] = splitExt(fileOf(path));
    // A capture's name is its file name without the extension; the library lists it that way too.
    const name = inExports ? stem : (items.find((i) => i.path === path)?.name ?? stem);
    setRenaming({ path, original: name, name, ext });
  };
  const commitRename = async () => {
    const r = renaming;
    setRenaming(null);
    const name = r?.name.trim();
    if (!r || !name || name === r.original) return;
    try {
      const next = await api.renameItem(r.path, name);
      selectOnly(next);
      showToast(`Renamed to ${fileOf(next)}`);
      await refresh();
    } catch (e) {
      fail("Rename")(e);
    }
  };
  /** Delete asks first unless the user turned that off (here with "Don't ask again", or in Settings). */
  const remove = (paths: string[]) => {
    if (paths.length === 0) return;
    if (settings?.confirmDelete === false) return void removeNow(paths);
    setPendingDelete({ paths, dontAsk: false });
  };
  const confirmRemove = async () => {
    const p = pendingDelete;
    setPendingDelete(null);
    if (!p) return;
    if (p.dontAsk) {
      try {
        await api.setConfirmDelete(false);
        setSettings((s) => (s ? { ...s, confirmDelete: false } : s));
      } catch (e) {
        fail("Saving the setting")(e);
      }
    }
    await removeNow(p.paths);
  };
  const removeNow = async (paths: string[]) => {
    let done = 0;
    let error: unknown = null;
    for (const p of paths) {
      try {
        await api.deleteItem(p);
        done++;
      } catch (e) {
        error = e;
      }
    }
    selectOnly(null);
    if (error) fail("Delete")(error);
    else showToast(done === 1 ? "Moved to Recycle Bin" : `${plural(done, inExports ? "file" : "capture")} moved to Recycle Bin`);
    await refresh();
  };
  const move = async (paths: string[], ticket: string | null) => {
    const moved: string[] = [];
    let error: unknown = null;
    for (const p of paths) {
      try {
        moved.push(await api.moveItem(p, ticket));
      } catch (e) {
        error = e;
      }
    }
    setSelection(moved);
    anchor.current = moved[0] ?? null;
    if (error) fail("Move")(error);
    else showToast(`Moved ${moved.length === 1 ? "" : `${plural(moved.length, "capture")} `}to ${ticket ?? "Inbox"}`);
    await refresh();
  };

  const deleteTicket = async (name: string) => {
    setConfirmTicket(null);
    try {
      await api.deleteTicket(name);
      if (scope === name) setScope(ALL);
      setSelection((prev) => prev.filter((p) => items.find((i) => i.path === p)?.ticket !== name));
      if (settings?.activeTicket === name) setSettings((s) => (s ? { ...s, activeTicket: null } : s));
      showToast(`Ticket ${name} moved to Recycle Bin`);
    } catch (e) {
      fail("Deleting the ticket")(e);
    }
    await refresh();
  };

  const ticketMenuEntries = (name: string): MenuEntry[] => [
    { label: "Open", icon: Ticket, onSelect: () => setScope(name) },
    {
      label: "Capture into this ticket",
      icon: Pin,
      disabled: settings?.activeTicket === name,
      hint: settings?.activeTicket === name ? "current" : undefined,
      onSelect: () => void setActive(name),
    },
    "separator",
    { label: "Delete ticket", icon: Trash2, danger: true, onSelect: () => setConfirmTicket(name) },
  ];

  /** Runs one long operation at a time, with a message that stays up until it ends. */
  const runBusy = async (message: string, job: () => Promise<void>) => {
    if (busy) return;
    setBusy(message);
    try {
      await job();
    } finally {
      setBusy(null);
    }
  };

  const exportAs = async (paths: string[], format: ExportFormat) => {
    if (paths.length === 0 || busy) return;
    const label = [...EXPORT_FORMATS, ...VIDEO_FORMATS].find((f) => f.id === format)?.label ?? format;
    await runBusy(`Exporting ${plural(paths.length, "capture")} as ${label}`, async () => {
      setProgress(0);
      try {
        const report = await api.exportImages(paths, format);
        // Copies land in the exports sub-folder named after each capture's own folder.
        const folders = [...new Set(report.written.map((p) => fileOf(p.slice(0, p.length - fileOf(p).length - 1))))];
        const where = folders.length === 1 ? `Exports › ${folderLabel(folders[0])}` : "Exports";
        if (report.failed.length) {
          showToast(`Exported ${report.written.length}, ${report.failed.length} failed: ${report.failed[0].error}`);
        } else {
          showToast(`Exported ${plural(report.written.length, "capture")} as ${label} to ${where}`);
        }
        await refresh();
      } catch (e) {
        fail("Export")(e);
      } finally {
        setProgress(null);
      }
    });
  };

  const compress = async (paths: string[]) => {
    if (paths.length === 0) return;
    await runBusy(`Compressing ${plural(paths.length, "capture")}`, async () => {
      try {
        const r = await api.compressImages(paths);
        const saved = r.bytesBefore - r.bytesAfter;
        const failed = r.failed.length ? ` · ${r.failed.length} failed: ${r.failed[0].error}` : "";
        if (saved > 0) {
          const pct = Math.round((saved / r.bytesBefore) * 100);
          showToast(`Saved ${formatBytes(saved)} (${pct}%) on ${plural(r.compressed, "capture")}, pixels unchanged${failed}`);
        } else if (!r.failed.length) {
          showToast(paths.length === 1 ? "Already as small as it gets" : "Already as small as they get");
        } else {
          showToast(`Compress failed: ${r.failed[0].error}`);
        }
      } catch (e) {
        fail("Compress")(e);
      }
    });
  };

  const menuEntries = (): MenuEntry[] => {
    const paths = selectedPaths;
    const n = paths.length;
    const rename: MenuEntry = {
      label: "Rename",
      icon: Pencil,
      hint: n === 1 ? "F2" : "one at a time",
      disabled: n !== 1,
      onSelect: () => startRename(paths[0]),
    };
    if (inExports) {
      return [
        { label: n === 1 ? "Copy file" : `Copy ${n} files`, icon: Copy, hint: "Ctrl+C", onSelect: () => void copy(paths) },
        { label: "Show in folder", icon: FolderOpen, onSelect: () => void reveal(paths) },
        rename,
        "separator",
        {
          label: n === 1 ? "Delete" : `Delete ${n} files`,
          icon: Trash2,
          hint: "Del",
          danger: true,
          onSelect: () => void remove(paths),
        },
      ];
    }
    const here = current ? (current.ticket ?? INBOX) : null;
    const destinations = [{ value: INBOX, label: "Inbox" }, ...tickets.map((t) => ({ value: t.name, label: t.name }))];
    const chosen = visible.filter((i) => paths.includes(i.path));
    const videos = chosen.filter((i) => i.kind === "video").length;
    const mixed = videos > 0 && videos < chosen.length;
    const formats = videos > 0 ? VIDEO_FORMATS : EXPORT_FORMATS;
    return [
      {
        label: current?.kind === "video" ? "Open in player" : "Open in editor",
        icon: current?.kind === "video" ? Play : ExternalLink,
        hint: n === 1 ? "Enter" : "one at a time",
        disabled: !current,
        onSelect: () => current && void open(current.path),
      },
      {
        label: n > 1 ? `Copy ${n} files` : current?.kind === "video" ? "Copy file" : "Copy image",
        icon: Copy,
        hint: "Ctrl+C",
        onSelect: () => void copy(paths),
      },
      { label: "Show in folder", icon: FolderOpen, onSelect: () => void reveal(paths) },
      rename,
      "separator",
      {
        label: n === 1 ? "Export as" : `Export ${n} as`,
        icon: FileOutput,
        hint: mixed ? "screenshots or videos, not both" : undefined,
        disabled: mixed,
        submenu: formats.map((f) => ({ label: f.label, hint: f.hint, onSelect: () => void exportAs(paths, f.id) })),
      },
      {
        label: "Compress (no quality loss)",
        icon: Shrink,
        hint: videos > 0 ? "screenshots only" : undefined,
        disabled: videos > 0,
        onSelect: () => void compress(paths),
      },
      {
        label: "Move to",
        icon: FolderInput,
        submenu: destinations.map((d) => ({
          label: d.label,
          hint: d.value === here ? "current" : undefined,
          disabled: d.value === here,
          onSelect: () => void move(paths, d.value === INBOX ? null : d.value),
        })),
      },
      "separator",
      {
        label: n === 1 ? "Delete" : `Delete ${n} captures`,
        icon: Trash2,
        hint: "Del",
        danger: true,
        onSelect: () => void remove(paths),
      },
    ];
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (confirmTicket || pendingDelete) {
        if (e.key === "Escape") {
          setConfirmTicket(null);
          setPendingDelete(null);
        }
        return;
      }
      if (showSettings || menu || ticketMenu || renaming || isTextEntry(e.target)) return;
      if (e.key === "F2" && selectedPaths.length === 1) {
        e.preventDefault();
        return startRename(selectedPaths[0]);
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelection(shown.map((i) => i.path));
        return;
      }
      if (e.key === "Escape") return selectOnly(null);
      if (e.key === "Delete" && selectedPaths.length) return void remove(selectedPaths);
      if (mod && e.key.toLowerCase() === "c" && selectedPaths.length) {
        e.preventDefault();
        return void copy(selectedPaths);
      }
      if (e.key === "Enter" && current) void open(current.path);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const closeMenu = useCallback(() => setMenu(null), []);
  const closeTicketMenu = useCallback(() => setTicketMenu(null), []);
  const confirmCount = tickets.find((t) => t.name === confirmTicket)?.count ?? 0;

  const hotkeyErrors = [hotkeys?.region, hotkeys?.fullscreen].filter(Boolean) as string[];
  const scopeTitle = scope === ALL ? "All captures" : scope === INBOX ? "Inbox" : inExports ? "Exports" : scope;
  const noun = (n: number) => (inExports ? (n === 1 ? "file" : "files") : n === 1 ? "capture" : "captures");
  const folderCards = showFolders ? exportFolders : [];
  const countLabel =
    folderCards.length > 0
      ? [plural(folderCards.length, "folder"), shown.length > 0 && plural(shown.length, "file")].filter(Boolean).join(" · ")
      : `${shown.length} ${noun(shown.length)}`;
  const exportsDir = settings ? `${settings.libraryRoot}\\_exports${exportFolder ? `\\${exportFolder}` : ""}` : null;
  /** A renamed capture shows its name; one still named after its time stamp shows the window it came from. */
  const cardTitle = (it: LibraryItem) => (DEFAULT_NAME.test(it.name) ? (it.windowTitle ?? it.name) : it.name);

  return (
    <div className="library">
      <header className="lib-header">
        <div className="brand">mscreen</div>
        <button
          className="btn primary"
          onClick={() => api.startCapture("region").catch(fail("Capture"))}
          title={settings ? `Capture an area (${prettyHotkey(settings.hotkeyRegion)})` : "Capture an area"}
        >
          <Scan size={16} /> Capture area
        </button>
        <button
          className="btn"
          onClick={() => api.startCapture("fullscreen").catch(fail("Capture"))}
          title={settings ? `Capture the screen under the mouse (${prettyHotkey(settings.hotkeyFullscreen)})` : undefined}
        >
          <Monitor size={16} /> Full screen
        </button>
        {recording ? (
          <button className="btn rec-stop-btn" onClick={() => api.stopRecording().catch(fail("Stop"))} title="Stop and save the recording">
            <Square size={12} fill="currentColor" /> Stop recording
          </button>
        ) : (
          <button
            className="btn"
            onClick={() => api.startCapture("record-region").catch(fail("Record"))}
            title={settings ? `Record an area of the screen (${prettyHotkey(settings.hotkeyRecord)})` : "Record an area"}
          >
            <Video size={16} /> Record
          </button>
        )}
        <input
          type="search"
          className="search"
          placeholder="Search by name, ticket or window"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="icon-btn" title="Settings" onClick={() => setShowSettings(true)}>
          <SettingsIcon size={18} />
        </button>
      </header>

      {hotkeyErrors.length > 0 && (
        <div className="banner">
          <TriangleAlert size={16} />
          <span>{hotkeyErrors.join(" · ")}</span>
          <button className="btn" onClick={() => setShowSettings(true)}>
            Change hotkeys
          </button>
        </div>
      )}

      <div className="lib-body">
        <aside className="sidebar">
          <div className="active-ticket">
            <div className="label">New captures go to</div>
            <select value={settings?.activeTicket ?? INBOX} onChange={(e) => void setActive(e.target.value || null)}>
              <option value={INBOX}>Inbox (no ticket)</option>
              {tickets.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
          <nav>
            <button className="nav-item" aria-current={scope === ALL} onClick={() => setScope(ALL)}>
              <Images size={16} /> All <span className="count">{items.length}</span>
            </button>
            <button className="nav-item" aria-current={scope === INBOX} onClick={() => setScope(INBOX)}>
              <Inbox size={16} /> Inbox <span className="count">{inboxCount}</span>
            </button>
            <button
              className="nav-item"
              aria-current={scope === EXPORTS}
              onClick={() => setScope(EXPORTS)}
              title="Copies made with Export as, in a folder per ticket"
            >
              <FileOutput size={16} /> Exports <span className="count">{exports.length}</span>
            </button>
            {inExports &&
              exportFolders.map((f) => (
                <button
                  key={f.name}
                  className="nav-item sub"
                  aria-current={exportFolder === f.name}
                  onClick={() => setScope(exportFolderScope(f.name))}
                >
                  <Folder size={14} />
                  <span className="name">{folderLabel(f.name)}</span>
                  <span className="count">{f.count}</span>
                </button>
              ))}
            <div className="nav-heading">
              Tickets
              <button className="icon-btn small" title="New ticket" onClick={() => setNewTicket("")}>
                <Plus size={14} />
              </button>
            </div>
            {newTicket !== null && (
              <form
                className="new-ticket"
                onSubmit={(e) => {
                  e.preventDefault();
                  void createTicket();
                }}
              >
                <input
                  type="text"
                  autoFocus
                  placeholder="e.g. AX-1234"
                  value={newTicket}
                  onChange={(e) => setNewTicket(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && setNewTicket(null)}
                  onBlur={() => (newTicket.trim() ? void createTicket() : setNewTicket(null))}
                />
              </form>
            )}
            {tickets.map((t) => (
              <button
                key={t.name}
                className="nav-item"
                aria-current={scope === t.name}
                onClick={() => setScope(t.name)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setTicketMenu({ x: e.clientX, y: e.clientY, name: t.name });
                }}
              >
                <Ticket size={16} />
                <span className="name">{t.name}</span>
                {settings?.activeTicket === t.name && (
                  <span title="New captures go here">
                    <Pin size={12} className="pin" />
                  </span>
                )}
                <span className="count">{t.count}</span>
              </button>
            ))}
          </nav>
        </aside>

        <main className="lib-main">
          <div className="lib-main-head">
            <h1>
              {exportFolder !== null ? (
                <>
                  <button className="crumb" onClick={() => setScope(EXPORTS)} title="Back to all exports">
                    Exports
                  </button>
                  <span className="crumb-sep">›</span>
                  {folderLabel(exportFolder)}
                </>
              ) : (
                scopeTitle
              )}
            </h1>
            <span className="muted">{countLabel}</span>
            {inExports && exports.length > 0 && exportsDir && (
              <button className="btn" onClick={() => api.reveal(exportsDir).catch(fail("Show in folder"))}>
                <FolderOpen size={14} /> Show in Explorer
              </button>
            )}
            {scope !== ALL && scope !== INBOX && !inExports && settings?.activeTicket !== scope && (
              <button className="btn" onClick={() => void setActive(scope)}>
                <Pin size={14} /> Capture into this ticket
              </button>
            )}
          </div>

          {shown.length === 0 && folderCards.length === 0 ? (
            <div className="empty">
              {inExports
                ? exports.length === 0
                  ? "No exports yet. Right-click captures and choose Export as: the copies land here, in a folder per ticket."
                  : exportFolder !== null && !query.trim()
                    ? "This folder is empty."
                    : "Nothing matches."
                : items.length === 0
                  ? `No captures yet. Press ${prettyHotkey(settings?.hotkeyRegion ?? "PrintScreen")} or click “Capture area”.`
                  : "Nothing matches."}
            </div>
          ) : inExports ? (
            <div className="grid" onClick={(e) => e.target === e.currentTarget && selectOnly(null)}>
              {folderCards.length > 0 && shown.length > 0 && <div className="day">Folders</div>}
              {folderCards.map((f) => (
                <button
                  key={f.name}
                  className="card folder-card"
                  onClick={() => setScope(exportFolderScope(f.name))}
                  title={`Open ${folderLabel(f.name)}`}
                >
                  <div className="thumb folder-thumb">
                    <Folder size={48} strokeWidth={1.25} />
                  </div>
                  <div className="meta">
                    <span>{plural(f.count, "file")}</span>
                    <span className="muted">{formatBytes(f.size)}</span>
                  </div>
                  <div className="title">{folderLabel(f.name)}</div>
                </button>
              ))}
              {visibleExports.map((it, i) => {
                const day = dayLabel(it.modifiedMs);
                const showDay = i === 0 || dayLabel(visibleExports[i - 1].modifiedMs) !== day;
                const where = it.folder ? folderLabel(it.folder) : "Exports";
                return (
                  <Fragment key={it.path}>
                    {showDay && <div className="day">{day}</div>}
                    <button
                      className="card"
                      aria-pressed={selection.includes(it.path)}
                      onClick={(e) => clickCard(it.path, e)}
                      onContextMenu={(e) => openMenu(it.path, e)}
                      onDoubleClick={() => void reveal([it.path])}
                      title={`${it.name} · ${where}`}
                    >
                      <div className="thumb">
                        <img src={api.thumbUrl(it)} loading="lazy" decoding="async" alt="" draggable={false} />
                      </div>
                      <div className="meta">
                        <span>{timeLabel(it.modifiedMs)}</span>
                        <span className="muted">{formatBytes(it.size)}</span>
                        <span className="chip">{exportFolder !== null ? it.format : `${where} · ${it.format}`}</span>
                      </div>
                      <div className="title">{it.name}</div>
                    </button>
                  </Fragment>
                );
              })}
            </div>
          ) : (
            <div className="grid" onClick={(e) => e.target === e.currentTarget && selectOnly(null)}>
              {visible.map((it, i) => {
                const day = dayLabel(it.modifiedMs);
                const showDay = i === 0 || dayLabel(visible[i - 1].modifiedMs) !== day;
                return (
                  <Fragment key={it.path}>
                    {showDay && <div className="day">{day}</div>}
                    <button
                      className="card"
                      aria-pressed={selection.includes(it.path)}
                      onClick={(e) => clickCard(it.path, e)}
                      onContextMenu={(e) => openMenu(it.path, e)}
                      onDoubleClick={() => void open(it.path)}
                      title={[it.name, it.windowTitle].filter(Boolean).join(" · ")}
                    >
                      <div className="thumb">
                        <img src={api.thumbUrl(it)} loading="lazy" decoding="async" alt="" draggable={false} />
                        {it.kind === "video" && (
                          <span className="video-badge">
                            <Play size={12} fill="currentColor" />
                            {it.durationMs != null && clock(it.durationMs)}
                          </span>
                        )}
                      </div>
                      <div className="meta">
                        <span>{timeLabel(it.modifiedMs)}</span>
                        {scope === ALL && <span className="chip">{it.ticket ?? "Inbox"}</span>}
                      </div>
                      <div className="title">{cardTitle(it)}</div>
                    </button>
                  </Fragment>
                );
              })}
            </div>
          )}
        </main>
      </div>

      {showSettings && settings && (
        <SettingsPanel
          settings={settings}
          onClose={() => setShowSettings(false)}
          onSaved={(s, status) => {
            setSettings(s);
            setHotkeys(status);
            void refresh();
          }}
        />
      )}
      {menu && selectedPaths.length > 0 && (
        <ContextMenu x={menu.x} y={menu.y} entries={menuEntries()} onClose={closeMenu} />
      )}
      {ticketMenu && (
        <ContextMenu x={ticketMenu.x} y={ticketMenu.y} entries={ticketMenuEntries(ticketMenu.name)} onClose={closeTicketMenu} />
      )}
      {confirmTicket !== null && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setConfirmTicket(null)}>
          <div className="modal confirm" role="alertdialog" aria-label="Delete ticket">
            <div className="modal-head">
              <h2>Delete ticket {confirmTicket}?</h2>
            </div>
            <p>
              {confirmCount === 0
                ? "The ticket folder is empty."
                : `Its ${plural(confirmCount, "capture")} go to the Recycle Bin with it.`}{" "}
              Exported copies stay under Exports.
              {settings?.activeTicket === confirmTicket && " New captures will go to the Inbox."}
            </p>
            <div className="modal-foot">
              <button className="btn" autoFocus onClick={() => setConfirmTicket(null)}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void deleteTicket(confirmTicket)}>
                <Trash2 size={14} /> Delete ticket
              </button>
            </div>
          </div>
        </div>
      )}
      {pendingDelete && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setPendingDelete(null)}>
          <div className="modal confirm" role="alertdialog" aria-label="Delete">
            <div className="modal-head">
              <h2>
                {pendingDelete.paths.length === 1
                  ? `Delete ${fileOf(pendingDelete.paths[0])}?`
                  : `Delete ${plural(pendingDelete.paths.length, inExports ? "file" : "capture")}?`}
              </h2>
            </div>
            <p>
              {pendingDelete.paths.length === 1 ? "It goes" : "They go"} to the Recycle Bin
              {inExports
                ? "; captures in the library are not touched."
                : " with the original and annotations. Exported copies stay under Exports."}
            </p>
            <label className="check dont-ask">
              <input
                type="checkbox"
                checked={pendingDelete.dontAsk}
                onChange={(e) => setPendingDelete({ ...pendingDelete, dontAsk: e.target.checked })}
              />
              Don't ask me again (turn it back on in Settings)
            </label>
            <div className="modal-foot">
              <button className="btn" onClick={() => setPendingDelete(null)}>
                Cancel
              </button>
              <button className="btn danger" autoFocus onClick={() => void confirmRemove()}>
                <Trash2 size={14} /> Delete
              </button>
            </div>
          </div>
        </div>
      )}
      {renaming && (
        <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setRenaming(null)}>
          <form
            className="modal confirm"
            role="dialog"
            aria-label="Rename"
            onSubmit={(e) => {
              e.preventDefault();
              void commitRename();
            }}
          >
            <div className="modal-head">
              <h2>Rename</h2>
            </div>
            <div className="rename-field">
              <input
                type="text"
                autoFocus
                aria-label="New name"
                value={renaming.name}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
                onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
              />
              {renaming.ext && <span className="muted">{renaming.ext}</span>}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setRenaming(null)}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={!renaming.name.trim()}>
                Rename
              </button>
            </div>
          </form>
        </div>
      )}
      {(busy || toast) && (
        <div className="toast">
          {busy ?? toast}
          {busy && progress !== null && (
            <>
              <span className="toast-pct">{progress}%</span>
              <div className="toast-bar" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
                <div style={{ width: `${progress}%` }} />
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
