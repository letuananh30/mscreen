import {
  Copy,
  ExternalLink,
  FolderOpen,
  Images,
  Inbox,
  Monitor,
  Pin,
  Plus,
  Scan,
  Settings as SettingsIcon,
  Ticket,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type CaptureSaved, type LibraryListing } from "../lib/api";
import { isTextEntry } from "../lib/dom";
import { sanitizeTicket } from "../lib/ticket";
import type { HotkeyStatus, LibraryItem, Settings } from "../types";
import { prettyHotkey, SettingsPanel } from "./SettingsPanel";
import "./library.css";

const ALL = "*";
const INBOX = "";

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
  const [settings, setSettings] = useState<Settings | null>(null);
  const [hotkeys, setHotkeys] = useState<HotkeyStatus | null>(null);
  const [scope, setScope] = useState<string>(ALL);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [newTicket, setNewTicket] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  };

  const fail = (what: string) => (e: unknown) => showToast(`${what} failed: ${e}`);

  const refresh = useCallback(async () => {
    try {
      setListing(await api.listLibrary());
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

  const current: LibraryItem | undefined = visible.find((i) => i.path === selected);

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
  const copy = (path: string) =>
    api.copyFile(path).then(() => showToast("Copied to clipboard"), fail("Copy"));
  const remove = async (path: string) => {
    try {
      await api.deleteItem(path);
      setSelected(null);
      showToast("Moved to Recycle Bin");
      await refresh();
    } catch (e) {
      fail("Delete")(e);
    }
  };
  const move = async (path: string, ticket: string | null) => {
    try {
      const next = await api.moveItem(path, ticket);
      setSelected(next);
      showToast(`Moved to ${ticket ?? "Inbox"}`);
      await refresh();
    } catch (e) {
      fail("Move")(e);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (showSettings || isTextEntry(e.target)) return;
      if (!current) return;
      if (e.key === "Enter") void open(current.path);
      else if (e.key === "Delete") void remove(current.path);
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        e.preventDefault();
        void copy(current.path);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const hotkeyErrors = [hotkeys?.region, hotkeys?.fullscreen].filter(Boolean) as string[];
  const scopeTitle = scope === ALL ? "All captures" : scope === INBOX ? "Inbox" : scope;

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
        <input
          type="search"
          className="search"
          placeholder="Search by name, ticket or window…"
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
              <button key={t.name} className="nav-item" aria-current={scope === t.name} onClick={() => setScope(t.name)}>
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
            <h1>{scopeTitle}</h1>
            <span className="muted">
              {visible.length} {visible.length === 1 ? "capture" : "captures"}
            </span>
            {scope !== ALL && scope !== INBOX && settings?.activeTicket !== scope && (
              <button className="btn" onClick={() => void setActive(scope)}>
                <Pin size={14} /> Capture into this ticket
              </button>
            )}
          </div>

          {visible.length === 0 ? (
            <div className="empty">
              {items.length === 0
                ? `No captures yet. Press ${prettyHotkey(settings?.hotkeyRegion ?? "PrintScreen")} or click “Capture area”.`
                : "Nothing matches."}
            </div>
          ) : (
            <div className="grid" onClick={(e) => e.target === e.currentTarget && setSelected(null)}>
              {visible.map((it, i) => {
                const day = dayLabel(it.modifiedMs);
                const showDay = i === 0 || dayLabel(visible[i - 1].modifiedMs) !== day;
                return (
                  <Fragment key={it.path}>
                    {showDay && <div className="day">{day}</div>}
                    <button
                      className="card"
                      aria-pressed={selected === it.path}
                      onClick={() => setSelected(it.path)}
                      onDoubleClick={() => void open(it.path)}
                      title={it.windowTitle ?? it.name}
                    >
                      <div className="thumb">
                        <img src={api.thumbUrl(it)} loading="lazy" decoding="async" alt="" draggable={false} />
                      </div>
                      <div className="meta">
                        <span>{timeLabel(it.modifiedMs)}</span>
                        {scope === ALL && <span className="chip">{it.ticket ?? "Inbox"}</span>}
                      </div>
                      <div className="title">{it.windowTitle ?? it.name}</div>
                    </button>
                  </Fragment>
                );
              })}
            </div>
          )}

          {current && (
            <div className="action-bar">
              <span className="name">{current.name}</span>
              <button className="btn primary" onClick={() => void open(current.path)} title="Open in editor (Enter)">
                <ExternalLink size={14} /> Open
              </button>
              <button className="btn" onClick={() => void copy(current.path)} title="Copy image (Ctrl+C)">
                <Copy size={14} /> Copy
              </button>
              <button className="btn" onClick={() => api.reveal(current.path).catch(fail("Show in folder"))}>
                <FolderOpen size={14} /> Show in folder
              </button>
              <select
                value={current.ticket ?? INBOX}
                onChange={(e) => void move(current.path, e.target.value || null)}
                title="Move to another ticket"
              >
                <option value={INBOX}>Inbox</option>
                {tickets.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
              <button className="btn danger" onClick={() => void remove(current.path)} title="Move to Recycle Bin (Delete)">
                <Trash2 size={14} /> Delete
              </button>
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
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
