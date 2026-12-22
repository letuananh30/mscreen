import {
  ChevronDown,
  ChevronUp,
  Combine,
  Copy,
  Ellipsis,
  ExternalLink,
  FileOutput,
  Folder,
  FolderInput,
  FolderOpen,
  Grid3x3,
  Images,
  Inbox,
  LayoutGrid,
  List,
  type LucideIcon,
  Monitor,
  Pencil,
  Pin,
  Play,
  Scan,
  Settings as SettingsIcon,
  Shrink,
  Square,
  Table2,
  Ticket,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { type CSSProperties, Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type CaptureSaved, type LibraryListing } from "../lib/api";
import { isOnButton, isTextEntry } from "../lib/dom";
import { fold } from "../lib/fold";
import { useNotices } from "../lib/notices";
import { ProblemNotice, reasonOf, useProblem } from "../lib/Problem";
import { sanitizeTicket } from "../lib/ticket";
import { clock } from "../recorder/RecorderBar";
import type { ExportFormat, ExportItem, HotkeyStatus, LibraryItem, Settings } from "../types";
import { ContextMenu, type MenuEntry } from "./ContextMenu";
import { prettyHotkey, SettingsPanel, type SettingsTab } from "./SettingsPanel";
import { CombineDialog, combineTicketFor } from "./CombineDialog";
import { DialogBackdrop } from "./DialogBackdrop";
import { TicketPicker } from "./TicketPicker";
import { useMarquee } from "./useMarquee";
import "./library.css";

const ALL = "*";
const INBOX = "";
/** The exports folder in the sidebar; ":" cannot appear in a ticket name. */
const EXPORTS = ":exports";
/** One sub-folder of the exports folder, by its name on disk ("_inbox" or a ticket). */
const exportFolderScope = (folder: string) => `${EXPORTS}/${folder}`;
const folderLabel = (folder: string) => (folder === "_inbox" ? "Inbox" : folder);
/** The heading above the folders of the exports folder; never a day name. */
const FOLDERS_GROUP = "Folders";

type ViewMode = "thumbs" | "small" | "list" | "details";
const VIEW_KEY = "mscreen.libraryView";
const VIEWS: { id: ViewMode; label: string; icon: LucideIcon }[] = [
  { id: "thumbs", label: "Thumbnails", icon: LayoutGrid },
  { id: "small", label: "Small thumbnails", icon: Grid3x3 },
  { id: "list", label: "List", icon: List },
  { id: "details", label: "Details", icon: Table2 },
];

function storedView(): ViewMode {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return VIEWS.find((x) => x.id === v)?.id ?? "thumbs";
  } catch {
    return "thumbs";
  }
}

/** One card or row on screen, whatever it shows: a capture, an exported file or a folder of exports. */
interface Entry {
  key: string;
  /** What selection, the menu and the keyboard act on; null for a folder, which only opens. */
  path: string | null;
  title: string;
  tooltip: string;
  /** Thumbnail URL; without one the tile shows `icon`. */
  thumb: string | null;
  icon: LucideIcon;
  thumbClass?: string;
  /** Set for recordings: their length, or null when unknown. */
  videoMs?: number | null;
  /** Set when the file is bigger than the tracker takes, e.g. "Over 10 MB". */
  overLimit?: string;
  /** Can be dragged out of the app, into a browser or a chat. */
  draggable?: boolean;
  /** The line under a card's picture. */
  meta: ReactNode;
  /** The second line of a list row. */
  sub: string;
  /** Ticket or folder, at the end of a list row. */
  chip: string | null;
  modifiedMs: number;
  /** The heading it sits under: a day, or "Folders". */
  group: string;
  size: number;
  cells: Record<"name" | "type" | "where" | "window", string>;
  /** Double click on a file, single click on a folder. */
  open: () => void;
}

interface Column {
  id: keyof Entry["cells"] | "size" | "modified";
  label: string;
  width: string;
  /** Numbers line up on the right. */
  end?: boolean;
}

const COLUMNS = {
  name: { id: "name", label: "Name", width: "minmax(120px, 3fr)" },
  type: { id: "type", label: "Type", width: "100px" },
  where: { id: "where", label: "Ticket", width: "minmax(60px, 1fr)" },
  window: { id: "window", label: "Window", width: "minmax(0, 2fr)" },
  size: { id: "size", label: "Size", width: "72px", end: true },
  modified: { id: "modified", label: "Modified", width: "76px" },
} satisfies Record<string, Column>;

/** New captures are named after their ticket and time stamp; such cards show the window title instead. */
const DEFAULT_NAME = /^(.+_)?\d{4}-\d{2}-\d{2}_\d{6}(-\d+)?$/;

function fileOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** "name.ext" → ["name", ".ext"]; a name without a dot has no extension. */
function splitExt(file: string): [string, string] {
  const dot = file.lastIndexOf(".");
  return dot > 0 ? [file.slice(0, dot), file.slice(dot)] : [file, ""];
}

interface FormatOption {
  id: ExportFormat;
  label: string;
  hint?: string;
  /** Listed below a separator: formats almost nobody attaches to a ticket. */
  rare?: boolean;
}

const VIDEO_FORMATS: FormatOption[] = [
  { id: "mp4", label: "MP4" },
  { id: "webm", label: "WebM", hint: "VP9" },
  { id: "mkv", label: "MKV" },
  { id: "mov", label: "MOV" },
  { id: "gif", label: "GIF", hint: "no sound" },
];

/** MP4 says what it will do: keep the recording as it is, or keep that share of its bitrate. */
function videoFormats(quality: number) {
  const mp4 = { ...VIDEO_FORMATS[0], hint: quality >= 100 ? "as recorded" : `about ${quality}% of the size` };
  return [mp4, ...VIDEO_FORMATS.slice(1)];
}

/* Every row states its trade-off, so picking a format needs no codec knowledge. */
const EXPORT_FORMATS: FormatOption[] = [
  { id: "png", label: "PNG", hint: "exact, large" },
  { id: "jpeg", label: "JPEG", hint: "small, photos" },
  { id: "webp", label: "WebP", hint: "smaller than JPEG" },
  { id: "webp-lossless", label: "WebP lossless", hint: "smallest, exact" },
  { id: "avif", label: "AVIF", hint: "small, newer apps", rare: true },
  { id: "bmp", label: "BMP", hint: "huge, uncompressed", rare: true },
  { id: "tiff", label: "TIFF", hint: "for print tools", rare: true },
];

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function captureMatches(it: LibraryItem, q: string): boolean {
  return fold(`${it.name} ${it.ticket ?? "inbox"} ${it.windowTitle ?? ""} ${it.caption ?? ""}`).includes(q);
}

function exportMatches(x: ExportItem, q: string): boolean {
  return fold(`${x.name} ${x.folder ? folderLabel(x.folder) : ""} ${x.format}`).includes(q);
}

/** The Details view sorts by any of its columns; the other views always show the newest first. */
interface Sort {
  id: Column["id"];
  desc: boolean;
}
const NEWEST_FIRST: Sort = { id: "modified", desc: true };

function captureSortKey(it: LibraryItem, id: Column["id"]): string | number {
  switch (id) {
    case "name":
      return it.name;
    case "type":
      return it.kind;
    case "where":
      return it.ticket ?? "Inbox";
    case "window":
      return it.windowTitle ?? "";
    case "size":
      return it.size;
    case "modified":
      return it.modifiedMs;
  }
}

function exportSortKey(x: ExportItem, id: Column["id"]): string | number {
  switch (id) {
    case "name":
      return x.name;
    case "type":
      return x.format;
    case "where":
      return x.folder ? folderLabel(x.folder) : "Exports";
    case "window":
      return "";
    case "size":
      return x.size;
    case "modified":
      return x.modifiedMs;
  }
}

const NAME_ORDER = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function sortBy<T>(list: T[], key: (x: T) => string | number, desc: boolean): T[] {
  return [...list].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    const order = typeof ka === "number" && typeof kb === "number" ? ka - kb : NAME_ORDER.compare(String(ka), String(kb));
    return desc ? -order : order;
  });
}


export function dayLabel(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
}

export function timeLabel(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** A caption says best what a capture shows; then a name the user gave it; then the window it came from. */
export function captureTitle(it: LibraryItem): string {
  return it.caption ?? (DEFAULT_NAME.test(it.name) ? (it.windowTitle ?? it.name) : it.name);
}

export function useEvent<T>(event: Parameters<typeof api.on>[0], cb: (payload: T) => void) {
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
  const [view, setView] = useState<ViewMode>(storedView);
  const chooseView = (next: ViewMode) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Storage can be unavailable; the view still changes until the library reloads.
    }
  };
  const [sort, setSort] = useState<Sort>(NEWEST_FIRST);
  const sorting = view === "details" ? sort : NEWEST_FIRST;
  /** Day headings only make sense while the order is by time. */
  const byDay = sorting.id === "modified";
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const marquee = useMarquee(selection, setSelection);
  // The card a Shift+click range starts from.
  const anchor = useRef<string | null>(null);
  /** The open menu of the selection: all of it on a right-click, one part of it under a button of the title row. */
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    flipFrom?: number;
    part: "all" | "export" | "move";
    focus?: boolean;
  } | null>(null);
  /** The picture a Details row shows larger while the mouse is on its small one. */
  const [preview, setPreview] = useState<{ src: string; left: number; top: number } | null>(null);
  const [ticketMenu, setTicketMenu] = useState<{ x: number; y: number; name: string } | null>(null);
  /** The ticket waiting for the user to confirm its deletion. */
  const [confirmTicket, setConfirmTicket] = useState<string | null>(null);
  /** Captures or exported files waiting for the user to confirm their deletion. */
  const [pendingDelete, setPendingDelete] = useState<{ paths: string[]; dontAsk: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const running = useRef(false);
  /** The job the busy toast's Cancel button stops, when it can be stopped. */
  const [busyKind, setBusyKind] = useState<"export" | "compress" | null>(null);
  /** Percent done of the export under way; null when none is. */
  const [progress, setProgress] = useState<number | null>(null);
  /** The capture or exported file being renamed: its name without the extension, which stays. */
  const [renaming, setRenaming] = useState<{ path: string; original: string; name: string; ext: string } | null>(null);
  /** The screenshots in the Combine dialog while it is open. */
  const [combining, setCombining] = useState<LibraryItem[] | null>(null);
  /** The Settings tab it is open on; null when closed. */
  const [showSettings, setShowSettings] = useState<SettingsTab | null>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), msg.length > 60 ? 4000 : 2200);
  };

  const { problem, setProblem, fail } = useProblem();
  useNotices(showToast);
  const limitMb = settings?.attachmentLimitMb ?? 0;
  const overLimit = (size: number) => (limitMb > 0 && size > limitMb * 1024 * 1024 ? `Over ${limitMb} MB` : undefined);

  const refresh: () => Promise<void> = useCallback(async () => {
    try {
      const [lib, exp] = await Promise.all([api.listLibrary(), api.listExports()]);
      setListing(lib);
      setExports(exp);
    } catch (e) {
      setProblem({ title: "Could not read the library", detail: reasonOf(e), retry: () => void refresh() });
    }
  }, []);
  const loadSettings = (): void => void api.getSettings().then(setSettings, fail("Loading settings", loadSettings));

  useEffect(() => {
    void refresh();
    loadSettings();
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
  useEvent("open-settings", () => setShowSettings("general"));
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    api.recordingStatus().then((s) => setRecording(s.active), () => undefined);
  }, []);
  useEvent<boolean>("recording-changed", (on) => setRecording(on));
  useEvent<number>("export-progress", (p) => setProgress((prev) => (prev === null ? null : Math.max(prev, p))));
  // A row that goes away under the mouse never reports the mouse leaving it.
  useEffect(() => setPreview(null), [view, scope, listing, exports]);

  const { items, tickets } = listing;
  const inboxCount = useMemo(() => items.filter((i) => i.ticket === null).length, [items]);

  const needle = fold(query.trim());
  const visible = useMemo(() => {
    const list = items.filter((it) => {
      if (scope !== ALL && (scope === INBOX ? it.ticket !== null : it.ticket !== scope)) return false;
      return !needle || captureMatches(it, needle);
    });
    return sorting === NEWEST_FIRST ? list : sortBy(list, (it) => captureSortKey(it, sorting.id), sorting.desc);
  }, [items, scope, needle, sorting]);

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
  const showFolders = scope === EXPORTS && !needle;
  const visibleExports = useMemo(() => {
    const list = exports.filter((x) => {
      if (exportFolder !== null) {
        if (x.folder !== exportFolder) return false;
      } else if (!needle && x.folder !== null) {
        return false;
      }
      return !needle || exportMatches(x, needle);
    });
    return sorting === NEWEST_FIRST ? list : sortBy(list, (x) => exportSortKey(x, sorting.id), sorting.desc);
  }, [exports, needle, exportFolder, sorting]);
  /** The cards on screen, in order: captures, or the files in the exports folder. */
  const shown: { path: string; modifiedMs: number }[] = inExports ? visibleExports : visible;
  /** What the search would find outside the scope on screen; counted only when it finds nothing in it. */
  const elsewhere =
    !needle || shown.length > 0
      ? 0
      : exportFolder !== null
        ? exports.filter((x) => exportMatches(x, needle)).length
        : !inExports && scope !== ALL
          ? items.filter((it) => captureMatches(it, needle)).length
          : 0;

  const selectedPaths = useMemo(() => {
    const set = new Set(selection);
    return shown.filter((i) => set.has(i.path)).map((i) => i.path);
  }, [shown, selection]);
  const current: LibraryItem | undefined =
    !inExports && selectedPaths.length === 1 ? visible.find((i) => i.path === selectedPaths[0]) : undefined;
  /** What the cards on screen are called, for menus and messages. */
  const itemWord = inExports ? "file" : "capture";
  const selecting = selectedPaths.length > 0;

  /** Screenshots picked that can be combined: two or more, and no recordings among them. */
  const combinable = useMemo(() => {
    if (inExports) return [];
    const set = new Set(selectedPaths);
    const chosen = visible.filter((i) => set.has(i.path));
    return chosen.length >= 2 && chosen.every((i) => i.kind === "image") ? chosen : [];
  }, [inExports, visible, selectedPaths]);
  const combineTicket = (shots: LibraryItem[]) => combineTicketFor(shots, settings?.activeTicket ?? null);
  const combined = async (path: string, count: number, ticket: string | null) => {
    setCombining(null);
    await refresh();
    selectOnly(path);
    showToast(`Combined ${count} screenshots into a new one in ${ticket ?? "Inbox"}`);
    if (settings?.openEditorAfterCapture) void open(path);
  };

  const selectOnly = (path: string | null) => {
    setSelection(path ? [path] : []);
    anchor.current = path;
  };

  // Another folder or ticket is another place, as in Explorer: what was picked in the last one is let go,
  // so nothing picked out of sight can be deleted or moved along with what is in view.
  const lastScope = useRef(scope);
  useEffect(() => {
    if (lastScope.current === scope) return;
    lastScope.current = scope;
    selectOnly(null);
  }, [scope]);

  // A capture or recording just made is what the user works on next: it alone is picked, as in the quick panel.
  useEvent<string>("capture-created", (path) => selectOnly(path));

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
    setMenu({ x: e.clientX, y: e.clientY, part: "all" });
  };
  /** Drops a part of the selection's menu from a button of the title row. */
  const dropMenu = (part: "all" | "export" | "move") => (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    // A click with no detail came from the keyboard: the menu then takes the focus, so the arrow keys work in it.
    setMenu({ x: r.left, y: r.bottom + 4, flipFrom: r.right, part, focus: e.detail === 0 });
  };

  const setActive = async (ticket: string | null) => {
    try {
      await api.setActiveTicket(ticket);
      setSettings((s) => (s ? { ...s, activeTicket: ticket } : s));
    } catch (e) {
      fail("Changing the ticket", () => void setActive(ticket))(e);
    }
  };

  const createTicket = async (typed: string) => {
    const name = sanitizeTicket(typed);
    if (!name) return;
    try {
      const created = await api.createTicket(name);
      await setActive(created);
      setScope(created);
      await refresh();
    } catch (e) {
      fail("Creating the ticket", () => void createTicket(typed))(e);
    }
  };

  const open = (path: string): Promise<void> => api.openEditor(path).catch(fail("Opening", () => void open(path)));
  const copy = (paths: string[]): Promise<void> => {
    const again = () => void copy(paths);
    // Exports and recordings cannot go on the clipboard as a screenshot: copy the file itself.
    const single = paths.length === 1 && !inExports ? items.find((i) => i.path === paths[0]) : undefined;
    if (single?.kind === "image") {
      return api.copyFile(paths[0]).then(() => showToast("Copied to clipboard"), fail("Copy", again));
    }
    return api
      .copyFiles(paths)
      .then(() => showToast(`Copied ${plural(paths.length, "file")}: paste into a folder, upload box or chat`), fail("Copy", again));
  };
  const reveal = (paths: string | string[]): Promise<void> =>
    api.reveal(paths).catch(fail("Show in folder", () => void reveal(paths)));
  const startCapture = (mode: Parameters<typeof api.startCapture>[0], what: string): void =>
    void api.startCapture(mode).catch(fail(what, () => startCapture(mode, what)));
  const stopRecording = (): void => void api.stopRecording().catch(fail("Stop", stopRecording));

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
      // Trying again reopens the field with the name as typed, since the name is what has to change.
      fail("Rename", () => setRenaming(r))(e);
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
        fail("Saving the setting", undefined, "Delete will keep asking; turn that off in Settings instead.")(e);
      }
    }
    await removeNow(p.paths);
  };
  /** Says what a batch did when part of it failed, and offers to try the rest again. */
  const failSome = (what: string, failed: string[], total: number, error: unknown, retry: () => void) =>
    setProblem({
      title: failed.length === total ? `${what} failed` : `${what} failed for ${failed.length} of ${plural(total, itemWord)}`,
      detail: reasonOf(error),
      retry,
    });
  const removeNow = async (paths: string[]) => {
    const failed: string[] = [];
    let error: unknown = null;
    for (const p of paths) {
      try {
        await api.deleteItem(p);
      } catch (e) {
        failed.push(p);
        error = e;
      }
    }
    const done = paths.length - failed.length;
    selectOnly(null);
    if (failed.length) failSome("Delete", failed, paths.length, error, () => void removeNow(failed));
    if (done > 0) showToast(done === 1 ? "Moved to Recycle Bin" : `${plural(done, itemWord)} moved to Recycle Bin`);
    await refresh();
  };
  const move = async (paths: string[], ticket: string | null) => {
    const moved: string[] = [];
    const failed: string[] = [];
    let error: unknown = null;
    for (const p of paths) {
      try {
        moved.push(await api.moveItem(p, ticket));
      } catch (e) {
        failed.push(p);
        error = e;
      }
    }
    setSelection(moved);
    anchor.current = moved[0] ?? null;
    if (failed.length) failSome("Move", failed, paths.length, error, () => void move(failed, ticket));
    if (moved.length) showToast(`Moved ${moved.length === 1 ? "" : `${plural(moved.length, "capture")} `}to ${ticket ?? "Inbox"}`);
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
      fail("Deleting the ticket", () => void deleteTicket(name))(e);
    }
    await refresh();
  };

  const ticketMenuEntries = (name: string): MenuEntry[] => [
    { label: "Open", icon: Ticket, onSelect: () => setScope(name) },
    {
      label: "Send new captures here",
      icon: Pin,
      disabled: settings?.activeTicket === name,
      hint: settings?.activeTicket === name ? "current" : undefined,
      onSelect: () => void setActive(name),
    },
    "separator",
    { label: "Delete ticket", icon: Trash2, danger: true, onSelect: () => setConfirmTicket(name) },
  ];

  /** Runs one long operation at a time, with a message that stays up until it ends. */
  const runBusy = async (message: string, job: () => Promise<void>, cancelKind: "export" | "compress" | null = null) => {
    // The ref, not the state: "Try again" on a problem calls in from an older render.
    if (running.current) return;
    running.current = true;
    setBusy(message);
    setBusyKind(cancelKind);
    try {
      await job();
    } finally {
      running.current = false;
      setBusy(null);
      setBusyKind(null);
    }
  };

  const exportAs = async (paths: string[], format: ExportFormat) => {
    if (paths.length === 0 || running.current) return;
    const label = [...EXPORT_FORMATS, ...videoFormats(settings?.exportQuality ?? 80)].find((f) => f.id === format)?.label ?? format;
    await runBusy(
      `Exporting ${plural(paths.length, "capture")} as ${label}`,
      async () => {
        setProgress(0);
        try {
          const report = await api.exportImages(paths, format);
          // Copies land in the exports sub-folder named after each capture's own folder.
          const folders = [...new Set(report.written.map((p) => fileOf(p.slice(0, p.length - fileOf(p).length - 1))))];
          const where = folders.length === 1 ? `Exports › ${folderLabel(folders[0])}` : "Exports";
          const stopped = report.failed.some((f) => f.error === "Cancelled");
          if (stopped) {
            showToast(`Export stopped: ${plural(report.written.length, "capture")} written`);
          } else {
            if (report.failed.length) {
              const rest = report.failed.map((f) => f.path);
              failSome("Export", rest, paths.length, report.failed[0].error, () => void exportAs(rest, format));
            }
            if (report.written.length) showToast(`Exported ${plural(report.written.length, "capture")} as ${label} to ${where}`);
          }
          await refresh();
        } catch (e) {
          fail("Export", () => void exportAs(paths, format))(e);
        } finally {
          setProgress(null);
        }
      },
      "export",
    );
  };

  const compress = async (paths: string[]) => {
    if (paths.length === 0) return;
    await runBusy(
      `Compressing ${plural(paths.length, "capture")}`,
      async () => {
        try {
          const r = await api.compressImages(paths);
          const saved = r.bytesBefore - r.bytesAfter;
          if (r.failed.some((f) => f.error === "Cancelled")) {
            showToast(`Compress stopped: ${plural(r.compressed + r.unchanged, "capture")} done`);
            return;
          }
          if (r.failed.length) {
            const rest = r.failed.map((f) => f.path);
            failSome("Compress", rest, paths.length, r.failed[0].error, () => void compress(rest));
          }
          if (saved > 0) {
            const pct = Math.round((saved / r.bytesBefore) * 100);
            showToast(`Saved ${formatBytes(saved)} (${pct}%) on ${plural(r.compressed, "capture")}, pixels unchanged`);
          } else if (!r.failed.length) {
            showToast(paths.length === 1 ? "Already as small as it gets" : "Already as small as they get");
          }
        } catch (e) {
          fail("Compress", () => void compress(paths))(e);
        }
      },
      "compress",
    );
  };

  /** What Copy puts on the clipboard, in the words of the menu and of the button's tooltip. */
  const copyLabel = (n: number) =>
    n > 1 ? `Copy ${n} files` : inExports || current?.kind === "video" ? "Copy file" : "Copy screenshot";

  /** The menu of the selection, and the two parts of it that the title row's buttons drop on their own. */
  const selectionMenu = (): Record<"all" | "export" | "move", MenuEntry[]> => {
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
      const all: MenuEntry[] = [
        { label: copyLabel(n), icon: Copy, hint: "Ctrl+C", onSelect: () => void copy(paths) },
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
      return { all, export: [], move: [] };
    }
    const here = current ? (current.ticket ?? INBOX) : null;
    const destinations = [{ value: INBOX, label: "Inbox" }, ...tickets.map((t) => ({ value: t.name, label: t.name }))];
    const chosen = visible.filter((i) => paths.includes(i.path));
    const videos = chosen.filter((i) => i.kind === "video").length;
    const mixed = videos > 0 && videos < chosen.length;
    const formats = videos > 0 ? videoFormats(settings?.exportQuality ?? 80) : EXPORT_FORMATS;
    const exportTo = formats.flatMap((f, i): MenuEntry[] => [
      ...(f.rare && !formats[i - 1]?.rare ? (["separator"] as const) : []),
      { label: f.label, hint: f.hint, onSelect: () => void exportAs(paths, f.id) },
    ]);
    const moveTo: MenuEntry[] = destinations.map((d) => ({
      label: d.label,
      hint: d.value === here ? "current" : undefined,
      disabled: d.value === here,
      onSelect: () => void move(paths, d.value === INBOX ? null : d.value),
    }));
    const all: MenuEntry[] = [
      {
        label: current?.kind === "video" ? "Open in player" : "Open in editor",
        icon: current?.kind === "video" ? Play : ExternalLink,
        hint: n === 1 ? "Enter" : "one at a time",
        disabled: !current,
        onSelect: () => current && void open(current.path),
      },
      { label: copyLabel(n), icon: Copy, hint: "Ctrl+C", onSelect: () => void copy(paths) },
      { label: "Show in folder", icon: FolderOpen, onSelect: () => void reveal(paths) },
      rename,
      "separator",
      {
        label: n === 1 ? "Export as" : `Export ${n} as`,
        icon: FileOutput,
        hint: mixed ? "screenshots or recordings, not both" : undefined,
        disabled: mixed,
        submenu: exportTo,
      },
      {
        label: "Combine into one image",
        icon: Combine,
        hint: videos > 0 ? "screenshots only" : n < 2 ? "two or more" : undefined,
        disabled: videos > 0 || n < 2,
        onSelect: () => setCombining(chosen),
      },
      {
        label: "Compress (no quality loss)",
        icon: Shrink,
        hint: videos > 0 ? "screenshots only" : undefined,
        disabled: videos > 0,
        onSelect: () => void compress(paths),
      },
      { label: "Move to", icon: FolderInput, submenu: moveTo },
      "separator",
      {
        label: n === 1 ? "Delete" : `Delete ${n} captures`,
        icon: Trash2,
        hint: "Del",
        danger: true,
        onSelect: () => void remove(paths),
      },
    ];
    // The button cannot grey out with a reason beside it, so its menu gives the reason instead.
    const exportPart: MenuEntry[] = mixed ? [{ label: "Screenshots or recordings, not both", disabled: true }] : exportTo;
    return { all, export: exportPart, move: moveTo };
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
      if (mod && e.key.toLowerCase() === "t") {
        e.preventDefault();
        pickerRef.current?.focus();
        return;
      }
      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelection(shown.map((i) => i.path));
        return;
      }
      if (e.key === "Escape") return problem ? setProblem(null) : selectOnly(null);
      if (e.key === "Delete" && selectedPaths.length) return void remove(selectedPaths);
      if (mod && e.key.toLowerCase() === "c" && selectedPaths.length) {
        e.preventDefault();
        return void copy(selectedPaths);
      }
      // Enter on a button presses that button; it opens the selection only from a capture or from no control at all.
      const onOtherButton = isOnButton(e.target) && !(e.target as Element).closest(".card, .row");
      if (e.key === "Enter" && current && !onOtherButton) void open(current.path);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const closeMenu = useCallback(() => setMenu(null), []);
  const closeTicketMenu = useCallback(() => setTicketMenu(null), []);
  const confirmCount = tickets.find((t) => t.name === confirmTicket)?.count ?? 0;

  const hotkeyErrors = [hotkeys?.region, hotkeys?.regionCopy, hotkeys?.fullscreen, hotkeys?.record, hotkeys?.recordFullscreen, hotkeys?.pause].filter(Boolean) as string[];
  const scopeTitle =
    scope === ALL ? "All captures" : scope === INBOX ? "Inbox" : inExports ? "Exports" : scope;
  /** The scope comes first, so a narrow field still says where it looks. */
  const searchHint = inExports
    ? exportFolder !== null
      ? `Search in ${folderLabel(exportFolder)} by name or format`
      : "Search exports by name, folder or format"
    : scope === ALL
      ? "Search all captures by caption, name, ticket or window"
      : `Search in ${scopeTitle} by caption, name or window`;
  const typed = query.trim();
  /** Why nothing is on screen, in the words of the place the user is looking at. */
  const emptyText = inExports
    ? exports.length === 0
      ? "No exports yet. Select captures and choose Export as: the copies land here, in a folder per ticket."
      : typed
        ? exportFolder !== null
          ? `Nothing in ${folderLabel(exportFolder)} matches “${typed}”.`
          : `No exported file matches “${typed}”.`
        : "This folder is empty."
    : items.length === 0
      ? `No captures yet. Press ${prettyHotkey(settings?.hotkeyRegion ?? "PrintScreen")} or click “Capture area”.`
      : typed
        ? scope === ALL
          ? `No capture matches “${typed}”.`
          : `Nothing in ${scope === INBOX ? "the Inbox" : scope} matches “${typed}”.`
        : scope === INBOX
          ? "The Inbox is empty."
          : settings?.activeTicket === scope
            ? `No captures in ${scope} yet. New captures go here: press ${prettyHotkey(settings.hotkeyRegion)}.`
            : `No captures in ${scope} yet.`;
  const noun = (n: number) => (n === 1 ? itemWord : `${itemWord}s`);
  const folderCards = showFolders ? exportFolders : [];
  const countLabel =
    folderCards.length > 0
      ? [plural(folderCards.length, "folder"), shown.length > 0 && plural(shown.length, "file")].filter(Boolean).join(" · ")
      : `${shown.length} ${noun(shown.length)}`;
  const exportsDir = settings ? `${settings.libraryRoot}\\_exports${exportFolder ? `\\${exportFolder}` : ""}` : null;
  const cardTitle = captureTitle;

  const captureEntry = (it: LibraryItem): Entry => {
    const title = cardTitle(it);
    const video = it.kind === "video";
    const type = video ? (it.durationMs != null ? `Recording ${clock(it.durationMs)}` : "Recording") : "Screenshot";
    const over = overLimit(it.size);
    return {
      key: it.path,
      path: it.path,
      title,
      tooltip: [it.caption, it.name, it.windowTitle, over && `${over}: lower the quality in Settings and export as MP4`]
        .filter(Boolean)
        .join(" · "),
      thumb: api.thumbUrl(it),
      icon: Images,
      videoMs: video ? it.durationMs : undefined,
      overLimit: over,
      draggable: true,
      meta: (
        <>
          <span>{timeLabel(it.modifiedMs)}</span>
          {scope === ALL && <span className="chip">{it.ticket ?? "Inbox"}</span>}
        </>
      ),
      // The card shows the window for a capture still named after its time stamp; the list adds the other one.
      sub: [title === it.name ? it.windowTitle : it.name, video ? type : null, formatBytes(it.size), over].filter(Boolean).join(" · "),
      chip: scope === ALL ? (it.ticket ?? "Inbox") : null,
      modifiedMs: it.modifiedMs,
      group: byDay ? dayLabel(it.modifiedMs) : "",
      size: it.size,
      cells: { name: it.name, type, where: it.ticket ?? "Inbox", window: it.windowTitle ?? "" },
      open: () => void open(it.path),
    };
  };
  const exportEntry = (it: ExportItem): Entry => {
    const where = it.folder ? folderLabel(it.folder) : "Exports";
    return {
      key: it.path,
      path: it.path,
      title: it.name,
      tooltip: [it.name, where, overLimit(it.size)].filter(Boolean).join(" · "),
      thumb: api.thumbUrl(it),
      icon: FileOutput,
      overLimit: overLimit(it.size),
      draggable: true,
      meta: (
        <>
          <span>{timeLabel(it.modifiedMs)}</span>
          <span className="muted">{formatBytes(it.size)}</span>
          <span className="chip">{exportFolder !== null ? it.format : `${where} · ${it.format}`}</span>
        </>
      ),
      sub: [it.format, formatBytes(it.size), overLimit(it.size)].filter(Boolean).join(" · "),
      chip: exportFolder === null ? where : null,
      modifiedMs: it.modifiedMs,
      group: byDay ? dayLabel(it.modifiedMs) : "",
      size: it.size,
      cells: { name: it.name, type: it.format, where, window: "" },
      open: () => void reveal([it.path]),
    };
  };
  const folderEntry = (f: (typeof exportFolders)[number]): Entry => ({
    key: `folder:${f.name}`,
    path: null,
    title: folderLabel(f.name),
    tooltip: `Open ${folderLabel(f.name)}`,
    thumb: null,
    icon: Folder,
    thumbClass: "folder-thumb",
    meta: (
      <>
        <span>{plural(f.count, "file")}</span>
        <span className="muted">{formatBytes(f.size)}</span>
      </>
    ),
    sub: `${plural(f.count, "file")} · ${formatBytes(f.size)}`,
    chip: null,
    modifiedMs: f.modifiedMs,
    group: FOLDERS_GROUP,
    size: f.size,
    cells: { name: folderLabel(f.name), type: `Folder · ${plural(f.count, "file")}`, where: "", window: "" },
    open: () => setScope(exportFolderScope(f.name)),
  });
  /** What is on screen, in order, under its headings: days, and "Folders" above the files in Exports. */
  const entries: Entry[] = inExports
    ? [...folderCards.map(folderEntry), ...visibleExports.map(exportEntry)]
    : visible.map(captureEntry);
  const sections: { group: string; heading: string | null; entries: Entry[] }[] = [];
  for (const e of entries) {
    const last = sections[sections.length - 1];
    if (last?.group === e.group) last.entries.push(e);
    else sections.push({ group: e.group, heading: e.group || null, entries: [e] });
  }
  // Folders alone need no heading; it only sets them apart from the files below.
  if (sections.length === 1 && sections[0].group === FOLDERS_GROUP) sections[0].heading = null;

  const columns: Column[] = inExports
    ? [
        COLUMNS.name,
        { ...COLUMNS.type, label: "Format" },
        ...(exportFolder === null ? [{ ...COLUMNS.where, label: "Folder" }] : []),
        COLUMNS.size,
        COLUMNS.modified,
      ]
    : [COLUMNS.name, COLUMNS.type, ...(scope === ALL ? [COLUMNS.where] : []), COLUMNS.window, COLUMNS.size, COLUMNS.modified];
  const cellText = (e: Entry, id: Column["id"]) =>
    id === "size" ? formatBytes(e.size) : id === "modified" ? timeLabel(e.modifiedMs) : e.cells[id];

  const deselectOnBlank = (e: React.MouseEvent) => !marquee.consumeDrag() && e.target === e.currentTarget && selectOnly(null);
  // What a drag on the blank of a view needs: the press that starts the box, and the box drawn over the cards.
  const blankProps = { onClick: deselectOnBlank, onPointerDown: marquee.onPointerDown };
  const marqueeBox = marquee.box && <div className="marquee" style={marquee.box} />;
  /** Files select, open a menu and open on double click; a folder opens on a single click, like its card did. */
  const entryProps = (e: Entry) => {
    const path = e.path;
    if (path === null) return { onClick: e.open, title: e.tooltip };
    return {
      "aria-pressed": selection.includes(path),
      "data-path": path,
      draggable: e.draggable,
      // The shell takes over the drag, so the drop target gets real files, as from Explorer.
      onDragStart: (ev: React.DragEvent) => {
        ev.preventDefault();
        if (!e.draggable) return;
        const paths = selection.includes(path) ? selection : [path];
        void api.startDrag(paths).catch(fail("Drag", undefined, "Drag it again, or copy it with Ctrl+C and paste it."));
      },
      onClick: (ev: React.MouseEvent) => clickCard(path, ev),
      onContextMenu: (ev: React.MouseEvent) => openMenu(path, ev),
      onDoubleClick: e.open,
      title: e.tooltip,
    };
  };
  const showPreview = (src: string) => (ev: React.MouseEvent<HTMLElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    // Beside the small picture, and never off the bottom of the window.
    setPreview({ src, left: r.right + 8, top: Math.max(8, Math.min(r.top - 80, window.innerHeight - 216)) });
  };
  const thumbTile = (e: Entry, iconSize: number) => (
    <div
      className={e.thumbClass ? `thumb ${e.thumbClass}` : "thumb"}
      onMouseEnter={view === "details" && e.thumb ? showPreview(e.thumb) : undefined}
      onMouseLeave={view === "details" ? () => setPreview(null) : undefined}
    >
      {e.thumb ? (
        <img src={e.thumb} loading="lazy" decoding="async" alt="" draggable={false} />
      ) : (
        <e.icon size={iconSize} strokeWidth={1.25} />
      )}
      {/* Lists and details show the length in words; the badge would cover their small pictures. */}
      {e.overLimit && (view === "thumbs" || view === "small") && (
        <span className="limit-badge" title="Bigger than the tracker takes. Right-click to Compress, or Export as JPEG">
          {e.overLimit}
        </span>
      )}
      {e.videoMs !== undefined && (view === "thumbs" || view === "small") && (
        <span className="video-badge">
          <Play size={12} fill="currentColor" />
          {e.videoMs !== null && clock(e.videoMs)}
        </span>
      )}
    </div>
  );

  return (
    <div className="library">
      <header className="lib-header">
        <div className="lib-header-side">
          <button className="btn primary" onClick={() => startCapture("region", "Capture")} title="Capture an area">
            <Scan size={16} /> Capture area
            {settings && <kbd className="btn-kbd">{prettyHotkey(settings.hotkeyRegion)}</kbd>}
          </button>
        </div>
        <div className="lib-header-main">
          <button
            className="btn"
            onClick={() => startCapture("fullscreen", "Capture")}
            title="Capture the whole screen under the mouse"
          >
            <Monitor size={16} /> Capture screen
            {settings && <kbd className="btn-kbd">{prettyHotkey(settings.hotkeyFullscreen)}</kbd>}
          </button>
          {recording ? (
            <button className="btn rec-stop-btn" onClick={stopRecording} title="Stop and save the recording">
              <Square size={12} fill="currentColor" /> Stop recording
            </button>
          ) : (
            <button className="btn" onClick={() => startCapture("record-region", "Record")} title="Record an area of the screen">
              <span className="rec-dot-mark" aria-hidden /> Record area
              {settings && <kbd className="btn-kbd">{prettyHotkey(settings.hotkeyRecord)}</kbd>}
            </button>
          )}
          <input
            type="search"
            className="search"
            aria-label={searchHint}
            placeholder={searchHint}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className="icon-btn" title="Settings" onClick={() => setShowSettings("general")}>
            <SettingsIcon size={18} />
          </button>
        </div>
      </header>

      {hotkeyErrors.length > 0 && (
        <div className="banner">
          <TriangleAlert size={16} />
          <span>{hotkeyErrors.join(" · ")}</span>
          <button className="btn" onClick={() => setShowSettings("hotkeys")}>
            Change hotkeys
          </button>
        </div>
      )}

      <div className="lib-body">
        <aside className="sidebar">
          <div className="active-ticket">
            <div className="label">
              New captures go to <kbd title="Type a ticket from anywhere in the library">Ctrl+T</kbd>
            </div>
            <TicketPicker
              ref={pickerRef}
              active={settings?.activeTicket ?? null}
              tickets={tickets}
              onPick={(t) => void setActive(t)}
              onCreate={(name) => void createTicket(name)}
            />
            {settings && !settings.activeTicket && (
              <div className="hint">Not tied to a ticket. Type one, e.g. AX-1234, and press Enter.</div>
            )}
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
            <div className="nav-heading">Tickets</div>
            {tickets.length === 0 && <div className="nav-hint">Type a ticket above to create one</div>}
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
          <div className={selecting ? "lib-main-head selecting" : "lib-main-head"}>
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
            <span className={selecting ? "head-count" : "head-count muted"}>
              {selecting ? `${selectedPaths.length} selected` : countLabel}
            </span>
            <div className="head-actions">
              {selecting ? (
                <div className="sel-actions" role="toolbar" aria-label={`Selected ${noun(selectedPaths.length)}`}>
                  <button
                    className="btn"
                    title={`${copyLabel(selectedPaths.length)} (Ctrl+C)`}
                    onClick={() => void copy(selectedPaths)}
                  >
                    <Copy size={14} /> Copy
                  </button>
                  {!inExports && (
                    <>
                      <button className="btn" aria-label="Export as" aria-haspopup="menu" title="Export as" onClick={dropMenu("export")}>
                        <FileOutput size={14} />
                        <span className="btn-label">Export as</span>
                      </button>
                      <button className="btn" aria-label="Move to" aria-haspopup="menu" title="Move to" onClick={dropMenu("move")}>
                        <FolderInput size={14} />
                        <span className="btn-label">Move to</span>
                      </button>
                      {combinable.length > 0 && (
                        <button
                          className="btn"
                          aria-label="Combine into one image"
                          title="Combine into one image: side by side, top to bottom or in a grid"
                          onClick={() => setCombining(combinable)}
                        >
                          <Combine size={14} />
                          <span className="btn-label">Combine</span>
                        </button>
                      )}
                    </>
                  )}
                  <button className="btn danger" aria-label="Delete" title="Delete (Del)" onClick={() => remove(selectedPaths)}>
                    <Trash2 size={14} />
                    <span className="btn-label">Delete</span>
                  </button>
                  <button
                    className="icon-btn"
                    aria-label="More actions"
                    aria-haspopup="menu"
                    title="More actions"
                    onClick={dropMenu("all")}
                  >
                    <Ellipsis size={16} />
                  </button>
                </div>
              ) : (
                <>
                  {inExports && exports.length > 0 && exportsDir && (
                    <button className="btn" onClick={() => void reveal(exportsDir)}>
                      <FolderOpen size={14} /> Show in folder
                    </button>
                  )}
                  {scope !== ALL && scope !== INBOX && !inExports && settings?.activeTicket !== scope && (
                    <button className="btn" onClick={() => void setActive(scope)}>
                      <Pin size={14} /> Send new captures here
                    </button>
                  )}
                </>
              )}
              <div className="view-switch" role="group" aria-label="View">
                {VIEWS.map((v) => (
                  <button
                    key={v.id}
                    className="icon-btn"
                    aria-pressed={view === v.id}
                    aria-label={v.label}
                    title={v.label}
                    onClick={() => chooseView(v.id)}
                  >
                    <v.icon size={16} />
                  </button>
                ))}
              </div>
            </div>
          </div>

          {sections.length === 0 ? (
            <div className="empty">
              <span>{emptyText}</span>
              {elsewhere > 0 && (
                <button className="btn" onClick={() => setScope(inExports ? EXPORTS : ALL)}>
                  Show {elsewhere} {elsewhere === 1 ? "match" : "matches"} in all {inExports ? "exports" : "captures"}
                </button>
              )}
            </div>
          ) : view === "thumbs" || view === "small" ? (
            <div className={view === "small" ? "grid small" : "grid"} role="presentation" {...blankProps}>
              {marqueeBox}
              {sections.map((s) => (
                <Fragment key={s.group}>
                  {s.heading && <div className="day">{s.heading}</div>}
                  {s.entries.map((e) => (
                    <button key={e.key} className={e.path === null ? "card folder-card" : "card"} {...entryProps(e)}>
                      {thumbTile(e, e.path === null ? 48 : 40)}
                      <div className="title">{e.title}</div>
                      <div className="meta">{e.meta}</div>
                    </button>
                  ))}
                </Fragment>
              ))}
            </div>
          ) : view === "list" ? (
            <div className="rows list" role="presentation" {...blankProps}>
              {marqueeBox}
              {sections.map((s) => (
                <Fragment key={s.group}>
                  {s.heading && <div className="day">{s.heading}</div>}
                  {s.entries.map((e) => (
                    <button key={e.key} className="row" {...entryProps(e)}>
                      {thumbTile(e, 20)}
                      <span className="row-text">
                        <span className="row-title">{e.title}</span>
                        <span className="row-sub">{e.sub}</span>
                      </span>
                      {e.chip && <span className="chip">{e.chip}</span>}
                      <span className="row-time">{e.path === null ? "" : timeLabel(e.modifiedMs)}</span>
                    </button>
                  ))}
                </Fragment>
              ))}
            </div>
          ) : (
            <div
              className="rows details"
              role="presentation"
              style={{ "--cols": ["40px", ...columns.map((c) => c.width)].join(" ") } as CSSProperties}
              {...blankProps}
            >
              {marqueeBox}
              <div className="row head">
                <span />
                {columns.map((c) => {
                  const sorted = sort.id === c.id;
                  const Arrow = sort.desc ? ChevronDown : ChevronUp;
                  return (
                    <button
                      key={c.id}
                      className={`col-head${c.end ? " end" : ""}${sorted ? " sorted" : ""}`}
                      title={sorted ? `Sorted by ${c.label}: click to reverse` : `Sort by ${c.label}`}
                      // Text reads A to Z first; sizes and times start from the largest and the newest.
                      onClick={() => setSort({ id: c.id, desc: sorted ? !sort.desc : c.id === "size" || c.id === "modified" })}
                    >
                      {c.label}
                      {sorted && <Arrow size={12} aria-label={sort.desc ? "descending" : "ascending"} />}
                    </button>
                  );
                })}
              </div>
              {sections.map((s) => (
                <Fragment key={s.group}>
                  {s.heading && <div className="day">{s.heading}</div>}
                  {s.entries.map((e) => (
                    <button key={e.key} className="row" {...entryProps(e)}>
                      {thumbTile(e, 14)}
                      {columns.map((c) => (
                        <span key={c.id} className={c.end ? "end" : undefined}>
                          {cellText(e, c.id)}
                        </span>
                      ))}
                    </button>
                  ))}
                </Fragment>
              ))}
            </div>
          )}
        </main>
      </div>

      {showSettings && settings && (
        <SettingsPanel
          settings={settings}
          initialTab={showSettings}
          hotkeyStatus={hotkeys}
          onClose={() => setShowSettings(null)}
          onSaved={(s, status) => {
            setSettings(s);
            setHotkeys(status);
            void refresh();
          }}
        />
      )}
      {menu && selecting && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          flipFrom={menu.flipFrom}
          autoFocus={menu.focus}
          entries={selectionMenu()[menu.part]}
          onClose={closeMenu}
        />
      )}
      {preview && view === "details" && (
        <img className="thumb-preview" src={preview.src} alt="" style={{ left: preview.left, top: preview.top }} />
      )}
      {ticketMenu && (
        <ContextMenu x={ticketMenu.x} y={ticketMenu.y} entries={ticketMenuEntries(ticketMenu.name)} onClose={closeTicketMenu} />
      )}
      {confirmTicket !== null && (
        <DialogBackdrop onClose={() => setConfirmTicket(null)}>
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
        </DialogBackdrop>
      )}
      {pendingDelete && (
        <DialogBackdrop onClose={() => setPendingDelete(null)}>
          <div className="modal confirm" role="alertdialog" aria-label="Delete">
            <div className="modal-head">
              <h2>
                {pendingDelete.paths.length === 1
                  ? `Delete ${fileOf(pendingDelete.paths[0])}?`
                  : `Delete ${plural(pendingDelete.paths.length, itemWord)}?`}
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
        </DialogBackdrop>
      )}
      {combining && (
        <CombineDialog
          key={combining.map((i) => i.path).join("|")}
          items={combining}
          titleOf={captureTitle}
          ticket={combineTicket(combining)}
          onClose={() => setCombining(null)}
          onCombined={(path, count) => void combined(path, count, combineTicket(combining))}
          onError={(what, e) => fail(what, () => undefined)(e)}
        />
      )}
      {renaming && (
        <DialogBackdrop onClose={() => setRenaming(null)}>
          <form
            className="modal confirm"
            role="dialog"
            aria-label="Rename"
            onSubmit={(e) => {
              e.preventDefault();
              void commitRename();
            }}
            onKeyDown={(e) => e.key === "Escape" && setRenaming(null)}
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
        </DialogBackdrop>
      )}
      <div className="notices">
        {problem && <ProblemNotice problem={problem} onClose={() => setProblem(null)} />}
        {(busy || toast) && (
          <div className="toast" role="status">
            {busy ?? toast}
            {busy && busyKind && (
              <button
                className="btn toast-cancel"
                onClick={() => void api.cancelJob(busyKind)}
                title="Stop here; files already written stay"
              >
                Cancel
              </button>
            )}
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
    </div>
  );
}
