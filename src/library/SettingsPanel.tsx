import { FileOutput, Keyboard, SlidersHorizontal, Video, X, type LucideIcon } from "lucide-react";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { api } from "../lib/api";
import { useDialogFocus } from "../lib/dialog";
import { takesTypingKey } from "../lib/hotkey";
import { ProblemNotice, useProblem } from "../lib/Problem";
import type { HotkeyStatus, Settings, ThemePref } from "../types";

const PRESETS = [
  "PrintScreen",
  "Ctrl+PrintScreen",
  "Shift+PrintScreen",
  "Ctrl+Shift+PrintScreen",
  "Ctrl+Alt+PrintScreen",
  "Ctrl+Shift+KeyA",
  "Ctrl+Shift+KeyS",
  "Ctrl+Alt+KeyA",
  "Ctrl+Alt+KeyS",
  "Ctrl+Alt+KeyP",
  "F9",
  "F10",
];

export function prettyHotkey(v: string): string {
  return v
    .split("+")
    .map((p) => p.replace(/^Key([A-Z])$/, "$1").replace(/^Digit(\d)$/, "$1").replace("PrintScreen", "PrtScn"))
    .join(" + ");
}

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);

function HotkeyField({
  label,
  value,
  onChange,
  note,
}: {
  label: string;
  value: string;
  onChange(v: string): void;
  /** Why this hotkey is not working, or will not. */
  note?: string | null;
}) {
  const [recording, setRecordingState] = useState(false);
  /** A typing key just pressed, waiting for the user to say they want it taken from every app. */
  const [pending, setPending] = useState<string | null>(null);
  const recordingRef = useRef(false);
  /** Space taken as the hotkey: its key-up must not click "Set key" again. */
  const swallowSpaceUp = useRef(false);
  const noteId = useId();
  const options = PRESETS.includes(value) ? PRESETS : [value, ...PRESETS];
  const typingKey = takesTypingKey(value);
  const described = pending || note || typingKey ? noteId : undefined;

  // While recording, the app's own hotkeys are released; otherwise pressing PrtScn would start a capture.
  const setRecording = (on: boolean) => {
    if (recordingRef.current === on) return;
    recordingRef.current = on;
    setRecordingState(on);
    if (on) setPending(null);
    void api.setHotkeysPaused(on);
  };
  useEffect(
    () => () => {
      if (recordingRef.current) void api.setHotkeysPaused(false);
    },
    [],
  );

  const record = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.altKey || e.metaKey;
    if (e.key === "Tab" && !mod) return setRecording(false);
    // Marked as handled, so the panel's own Escape does not close it as well.
    e.preventDefault();
    if (e.key === "Escape") return setRecording(false);
    if (MODIFIER_KEYS.has(e.key)) return;
    const parts: string[] = [];
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    if (e.metaKey) parts.push("Super");
    parts.push(e.code);
    const combo = parts.join("+");
    swallowSpaceUp.current = e.key === " ";
    setRecording(false);
    // A hotkey is taken from every app: a plain or shifted letter could no longer be typed anywhere.
    if (takesTypingKey(combo)) return setPending(combo);
    onChange(combo);
  };

  return (
    <>
      <label className="field">
        <span>{label}</span>
        <span className="hotkey-field">
          <select value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={described}>
            {options.map((p) => (
              <option key={p} value={p}>
                {prettyHotkey(p)}
              </option>
            ))}
          </select>
          <button
            className="btn"
            aria-describedby={described}
            onClick={() => setRecording(true)}
            onBlur={() => setRecording(false)}
            onKeyDown={recording ? record : undefined}
            onKeyUp={(e) => {
              if (recording && e.code === "PrintScreen") record(e);
              else if (swallowSpaceUp.current && e.key === " ") {
                swallowSpaceUp.current = false;
                e.preventDefault();
              }
            }}
          >
            {recording ? "Press the keys" : "Set key"}
          </button>
        </span>
      </label>
      {pending ? (
        <div className="hint warn hotkey-confirm" id={noteId} role="alert">
          <span>“{prettyHotkey(pending)}” will no longer type in any app while mscreen is running.</span>
          <button
            className="btn"
            onClick={() => {
              onChange(pending);
              setPending(null);
            }}
          >
            Use it anyway
          </button>
          <button className="btn" onClick={() => setPending(null)}>
            Keep {prettyHotkey(value)}
          </button>
        </div>
      ) : note ? (
        <p className="hint error" id={noteId}>
          {note}
        </p>
      ) : (
        typingKey && (
          <p className="hint warn" id={noteId}>
            “{prettyHotkey(value)}” does not type in other apps while mscreen is running.
          </p>
        )
      )}
    </>
  );
}

const HOTKEYS = [
  { key: "hotkeyRegion", status: "region", label: "Capture area" },
  { key: "hotkeyRegionCopy", status: "regionCopy", label: "Capture area to clipboard" },
  { key: "hotkeyFullscreen", status: "fullscreen", label: "Capture screen" },
  { key: "hotkeyRecord", status: "record", label: "Record area" },
  { key: "hotkeyRecordFullscreen", status: "recordFullscreen", label: "Record screen" },
  { key: "hotkeyPause", status: "pause", label: "Pause or resume recording" },
] as const;

/** Another action that has the same key in the draft; the backend refuses it too, but only after Save. */
function sharedWith(draft: Settings, key: (typeof HOTKEYS)[number]["key"]): string | null {
  const other = HOTKEYS.find((h) => h.key !== key && draft[h.key].toLowerCase() === draft[key].toLowerCase());
  return other ? `${other.label} uses this key too` : null;
}

export type SettingsTab = "general" | "hotkeys" | "recording" | "export";

const TABS: { id: SettingsTab; label: string; icon: LucideIcon }[] = [
  { id: "general", label: "General", icon: SlidersHorizontal },
  { id: "hotkeys", label: "Hotkeys", icon: Keyboard },
  { id: "recording", label: "Recording", icon: Video },
  { id: "export", label: "Export", icon: FileOutput },
];

interface Props {
  settings: Settings;
  /** The tab it opens on. */
  initialTab?: SettingsTab;
  /** Hotkeys that failed already, shown at their fields from the start. */
  hotkeyStatus?: HotkeyStatus | null;
  onClose(): void;
  onSaved(s: Settings, status: HotkeyStatus): void;
}

const hasErrors = (st: HotkeyStatus | null | undefined) => !!(st?.region || st?.regionCopy || st?.fullscreen || st?.record || st?.recordFullscreen || st?.pause);

export function SettingsPanel({ settings, initialTab = "general", hotkeyStatus = null, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState(settings);
  // What is stored, to tell whether closing would throw changes away.
  const [stored, setStored] = useState(settings);
  const [savedOnce, setSavedOnce] = useState(false);
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [moveExisting, setMoveExisting] = useState(true);
  const rootChanged = draft.libraryRoot.trim() !== settings.libraryRoot;
  const [status, setStatus] = useState<HotkeyStatus | null>(hasErrors(hotkeyStatus) ? hotkeyStatus : null);
  const { problem, setProblem, fail } = useProblem();
  const [saving, setSaving] = useState<"save" | "move" | null>(null);
  const [askDiscard, setAskDiscard] = useState(false);
  const [microphones, setMicrophones] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLElement>(null);
  const backTo = useRef<HTMLElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const ids = useId();
  useDialogFocus(ref);
  useEffect(() => {
    api.listMicrophones().then(setMicrophones, () => undefined);
  }, []);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const hotkeyErrors = hasErrors(status);
  const changed = JSON.stringify(draft) !== JSON.stringify(stored);

  const close = () => {
    if (saving) return;
    if (!changed) return onClose();
    backTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAskDiscard(true);
  };
  const keepEditing = () => setAskDiscard(false);
  useEffect(() => {
    if (askDiscard) return;
    const to = backTo.current;
    backTo.current = null;
    // Cancel itself was swapped out for the question, so a new Cancel takes the focus back.
    if (to?.isConnected) to.focus();
    else if (to) cancelRef.current?.focus();
  }, [askDiscard]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A control that used the key (the hotkey recorder) marks it handled.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (askDiscard) keepEditing();
      else if (problem) setProblem(null);
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const save = async () => {
    const move = rootChanged && moveExisting;
    setSaving(move ? "move" : "save");
    setProblem(null);
    setAskDiscard(false);
    try {
      // The ticket is not set here: one picked elsewhere while the panel was open must survive the save.
      const saved = await api.saveSettings({ ...draft, activeTicket: settings.activeTicket }, move);
      const st = await api.hotkeyStatus();
      onSaved(saved, st);
      if (hasErrors(st)) {
        setDraft(saved);
        setStored(saved);
        setSavedOnce(true);
        setStatus(st);
        setTab("hotkeys");
      } else onClose();
    } catch (e) {
      fail("Saving the settings", () => void saveLatest.current())(e);
    } finally {
      setSaving(null);
    }
  };
  // Try again saves what the panel shows then, not the draft that failed.
  const saveLatest = useRef(save);
  saveLatest.current = save;

  const browse = async () => {
    const folder = await api.pickFolder(draft.libraryRoot);
    if (folder) set("libraryRoot", folder);
  };

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const to =
      e.key === "ArrowDown" ? (i + 1) % TABS.length
      : e.key === "ArrowUp" ? (i - 1 + TABS.length) % TABS.length
      : e.key === "Home" ? 0
      : e.key === "End" ? TABS.length - 1
      : null;
    if (to === null) return;
    e.preventDefault();
    setTab(TABS[to].id);
    tabsRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };

  return (
    <div
      className="modal-backdrop"
      // Presentation only: Escape closes the panel from the keyboard.
      role="presentation"
      ref={ref}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // Keeps the focus where it is, or on Keep editing once that shows.
        e.preventDefault();
        close();
      }}
    >
      <div className="modal settings" role="dialog" aria-label="Settings" aria-busy={!!saving}>
        <div className="modal-head">
          <h2>Settings</h2>
          <button className="icon-btn" onClick={close} disabled={!!saving} title="Close">
            <X size={18} />
          </button>
        </div>

        <div className="settings-body">
          <nav className="settings-tabs" role="tablist" aria-orientation="vertical" ref={tabsRef}>
            {TABS.map((t, i) => (
              <button
                key={t.id}
                role="tab"
                id={`${ids}-tab-${t.id}`}
                className="nav-item"
                aria-selected={tab === t.id}
                aria-controls={`${ids}-page`}
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => onTabKey(e, i)}
              >
                <t.icon size={16} /> {t.label}
                {t.id === "hotkeys" && hotkeyErrors && <span className="tab-alert" title="A hotkey could not be set" />}
              </button>
            ))}
          </nav>

          <div className="settings-page" role="tabpanel" id={`${ids}-page`} aria-labelledby={`${ids}-tab-${tab}`}>
            {tab === "general" && (
              <>
                <section>
                  <h3>
                    <label htmlFor={`${ids}-root`}>Library folder</label>
                  </h3>
                  <div className="row">
                    <input
                      type="text"
                      id={`${ids}-root`}
                      value={draft.libraryRoot}
                      onChange={(e) => set("libraryRoot", e.target.value)}
                    />
                    <button className="btn" onClick={() => void browse()}>
                      Browse
                    </button>
                  </div>
                  {rootChanged ? (
                    <label className="check">
                      <input type="checkbox" checked={moveExisting} onChange={(e) => setMoveExisting(e.target.checked)} />
                      Move my existing captures to the new folder
                    </label>
                  ) : (
                    <p className="hint">Each ticket is a sub-folder. Captures without a ticket go to the Inbox.</p>
                  )}
                </section>

                <section>
                  <label className="field">
                    <span>After a capture</span>
                    <span className="field-pair">
                      <select
                        title="The quick panel lists your latest captures in the screen corner, to drag into a chat or ticket. The tray icon opens it too."
                        value={draft.quickPanel ? "quick" : draft.openEditorAfterCapture ? "editor" : "none"}
                        onChange={(e) => {
                          const v = e.target.value;
                          // The quick panel keeps the editor choice underneath, for when it is turned off again.
                          if (v === "quick") set("quickPanel", true);
                          else setDraft((d) => ({ ...d, quickPanel: false, openEditorAfterCapture: v === "editor" }));
                        }}
                      >
                        <option value="editor">Open it in the editor</option>
                        <option value="quick">Show it in the quick panel</option>
                        <option value="none">Only save it to the library</option>
                      </select>
                      {draft.quickPanel && (
                        <select
                          aria-label="How long the quick panel stays"
                          title="Counted from the capture; once the mouse goes over the panel, it stays until closed"
                          value={draft.quickPanelSeconds}
                          onChange={(e) => set("quickPanelSeconds", Number(e.target.value))}
                        >
                          {[...new Set([3, 5, 10, 15, 30, 60, 0, draft.quickPanelSeconds])].map((s) => (
                            <option key={s} value={s}>
                              {s === 0 ? "until closed" : `for ${s} s`}
                            </option>
                          ))}
                        </select>
                      )}
                    </span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.copyAfterCapture}
                      onChange={(e) => set("copyAfterCapture", e.target.checked)}
                    />
                    Copy a screenshot to the clipboard
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.copyRecordingAfterSave}
                      onChange={(e) => set("copyRecordingAfterSave", e.target.checked)}
                    />
                    Copy a recording to the clipboard once it is saved
                  </label>
                  <p className="hint">A recording goes on it as the file: paste it into a chat, a folder or an upload box.</p>
                </section>

                <section>
                  <label className="field">
                    <span>Theme</span>
                    <select value={draft.theme} onChange={(e) => set("theme", e.target.value as ThemePref)}>
                      <option value="system">Match Windows</option>
                      <option value="light">Light</option>
                      <option value="dark">Dark</option>
                      {/* "twice" stays the stored name, so settings saved before keep their theme. */}
                      <option value="twice">Pink, light</option>
                      <option value="pinkdark">Pink, dark</option>
                    </select>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.launchAtStartup}
                      onChange={(e) => set("launchAtStartup", e.target.checked)}
                    />
                    Start mscreen when I sign in to Windows
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.confirmDelete}
                      onChange={(e) => set("confirmDelete", e.target.checked)}
                    />
                    Ask before deleting captures and exported files
                  </label>
                </section>
              </>
            )}

            {tab === "hotkeys" && (
              <section>
                {HOTKEYS.map((h) => (
                  <Fragment key={h.key}>
                    <HotkeyField
                      label={h.label}
                      value={draft[h.key]}
                      onChange={(v) => set(h.key, v)}
                      note={sharedWith(draft, h.key) ?? status?.[h.status]}
                    />
                    {h.key === "hotkeyRegionCopy" && (
                      <p className="hint">Saves to the library too, but skips the editor: paste it straight into the ticket.</p>
                    )}
                    {h.key === "hotkeyPause" && (
                      <p className="hint">Only while recording: the rest of the time other apps keep this key.</p>
                    )}
                  </Fragment>
                ))}
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.takeOverWinShiftS}
                    onChange={(e) => set("takeOverWinShiftS", e.target.checked)}
                  />
                  Win+Shift+S captures an area with mscreen instead of Snipping Tool
                </label>
                <p className="hint">
                  PrtScn hotkeys always go to mscreen. Turn this on if a screenshot key still opens Snipping Tool:
                  software such as Logi Options+ sends Win+Shift+S.
                </p>
              </section>
            )}

            {tab === "recording" && (
              <section>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.recordSystemAudio}
                    onChange={(e) => set("recordSystemAudio", e.target.checked)}
                  />
                  Record computer sound
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.recordMicrophone}
                    onChange={(e) => set("recordMicrophone", e.target.checked)}
                  />
                  Record the microphone
                </label>
                <label className="field">
                  <span>Microphone</span>
                  <select
                    value={draft.microphoneName ?? ""}
                    disabled={!draft.recordMicrophone}
                    onChange={(e) => set("microphoneName", e.target.value || null)}
                  >
                    <option value="">Windows default</option>
                    {draft.microphoneName && !microphones.includes(draft.microphoneName) && (
                      <option value={draft.microphoneName}>{draft.microphoneName} (not connected)</option>
                    )}
                    {microphones.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.recordShowClicks}
                    onChange={(e) => set("recordShowClicks", e.target.checked)}
                  />
                  Show clicks in the recording
                </label>
                <label className="field">
                  <span>Countdown before recording</span>
                  <select value={draft.recordCountdown} onChange={(e) => set("recordCountdown", Number(e.target.value))}>
                    {[0, 1, 2, 3, 5, 10].map((s) => (
                      <option key={s} value={s}>
                        {s === 0 ? "Off" : `${s} s`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Frames per second</span>
                  <select value={draft.recordFps} onChange={(e) => set("recordFps", Number(e.target.value))}>
                    {[15, 24, 30, 60].map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="hint">
                  Press the record hotkey again, or Stop on the recording bar, to finish. Recordings are saved as MP4
                  next to your screenshots.
                </p>
              </section>
            )}

            {tab === "export" && (
              <section>
                <label className="field">
                  <span>Quality</span>
                  <span className="quality-field">
                    <input
                      type="range"
                      min={10}
                      max={100}
                      step={5}
                      value={draft.exportQuality}
                      onChange={(e) => set("exportQuality", Number(e.target.value))}
                    />
                    <span className="quality-value">{draft.exportQuality}%</span>
                  </span>
                </label>
                <p className="hint">
                  JPEG, WebP, AVIF and WebM use it as the encoder's quality; MP4, MKV and MOV keep about that share of
                  the file size at the same resolution and frame rate (100% keeps the recording as it is); PNG, BMP,
                  TIFF and lossless WebP keep every pixel.
                </p>
                <label className="field">
                  <span>Attachment limit of the tracker</span>
                  <span className="quality-field">
                    <input
                      type="number"
                      min={0}
                      max={4096}
                      value={draft.attachmentLimitMb}
                      onChange={(e) => set("attachmentLimitMb", Math.max(0, Math.min(4096, Math.round(Number(e.target.value) || 0))))}
                    />
                    <span>MB</span>
                  </span>
                </label>
                <p className="hint">
                  Captures and exports bigger than this are marked on their cards. 0 turns it off.
                </p>
              </section>
            )}
          </div>
        </div>

        {problem && (
          <div className="notices">
            <ProblemNotice problem={problem} onClose={() => setProblem(null)} />
          </div>
        )}
        <div className="modal-foot">
          {askDiscard ? (
            // Keyed, so these are new buttons and Keep editing takes the focus rather than reusing Cancel's.
            <Fragment key="ask">
              <p className="foot-note">Discard changes?</p>
              <button className="btn" autoFocus onClick={keepEditing}>
                Keep editing
              </button>
              <button className="btn danger" onClick={onClose}>
                Discard
              </button>
            </Fragment>
          ) : (
            <Fragment key="edit">
              {saving === "move" && (
                <p className="foot-note" role="status">
                  Moving the library…
                </p>
              )}
              <button className="btn" ref={cancelRef} onClick={close} disabled={!!saving}>
                {savedOnce && !changed ? "Close" : "Cancel"}
              </button>
              <button className="btn primary" disabled={!!saving} onClick={() => void save()}>
                {saving ? "Saving" : "Save"}
              </button>
            </Fragment>
          )}
        </div>
      </div>
    </div>
  );
}
