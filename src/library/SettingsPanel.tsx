import { FileOutput, Keyboard, SlidersHorizontal, Video, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { HotkeyStatus, Settings, ThemePref } from "../types";

const PRESETS = [
  "PrintScreen",
  "Ctrl+PrintScreen",
  "Shift+PrintScreen",
  "Ctrl+Shift+PrintScreen",
  "Ctrl+Shift+KeyA",
  "Ctrl+Shift+KeyS",
  "Ctrl+Alt+KeyA",
  "Ctrl+Alt+KeyS",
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

function HotkeyField({ value, onChange }: { value: string; onChange(v: string): void }) {
  const [recording, setRecordingState] = useState(false);
  const recordingRef = useRef(false);
  const options = PRESETS.includes(value) ? PRESETS : [value, ...PRESETS];

  // While recording, the app's own hotkeys are released; otherwise pressing PrtScn would start a capture.
  const setRecording = (on: boolean) => {
    if (recordingRef.current === on) return;
    recordingRef.current = on;
    setRecordingState(on);
    void api.setHotkeysPaused(on);
  };
  useEffect(
    () => () => {
      if (recordingRef.current) void api.setHotkeysPaused(false);
    },
    [],
  );

  const record = (e: React.KeyboardEvent) => {
    e.preventDefault();
    if (e.key === "Escape") return setRecording(false);
    if (MODIFIER_KEYS.has(e.key)) return;
    const parts: string[] = [];
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    if (e.metaKey) parts.push("Super");
    parts.push(e.code);
    onChange(parts.join("+"));
    setRecording(false);
  };

  return (
    <div className="hotkey-field">
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((p) => (
          <option key={p} value={p}>
            {prettyHotkey(p)}
          </option>
        ))}
      </select>
      <button
        className="btn"
        onClick={() => setRecording(true)}
        onBlur={() => setRecording(false)}
        onKeyDown={recording ? record : undefined}
        onKeyUp={recording ? (e) => e.code === "PrintScreen" && record(e) : undefined}
      >
        {recording ? "Press the keys" : "Set key"}
      </button>
    </div>
  );
}

type Tab = "general" | "hotkeys" | "recording" | "export";

const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: "general", label: "General", icon: SlidersHorizontal },
  { id: "hotkeys", label: "Hotkeys", icon: Keyboard },
  { id: "recording", label: "Recording", icon: Video },
  { id: "export", label: "Export", icon: FileOutput },
];

interface Props {
  settings: Settings;
  onClose(): void;
  onSaved(s: Settings, status: HotkeyStatus): void;
}

export function SettingsPanel({ settings, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState(settings);
  const [tab, setTab] = useState<Tab>("general");
  const [moveExisting, setMoveExisting] = useState(true);
  const rootChanged = draft.libraryRoot.trim() !== settings.libraryRoot;
  const [status, setStatus] = useState<HotkeyStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [microphones, setMicrophones] = useState<string[]>([]);
  useEffect(() => {
    api.listMicrophones().then(setMicrophones, () => undefined);
  }, []);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const hotkeyErrors = !!(status?.region || status?.regionCopy || status?.fullscreen || status?.record);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveSettings(draft, rootChanged && moveExisting);
      const st = await api.hotkeyStatus();
      onSaved(saved, st);
      if (st.region || st.regionCopy || st.fullscreen || st.record) {
        setStatus(st);
        setTab("hotkeys");
      } else onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const browse = async () => {
    const folder = await api.pickFolder(draft.libraryRoot);
    if (folder) set("libraryRoot", folder);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings" role="dialog" aria-label="Settings">
        <div className="modal-head">
          <h2>Settings</h2>
          <button className="icon-btn" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>

        <div className="settings-body">
          <nav className="settings-tabs" role="tablist" aria-orientation="vertical">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                className="nav-item"
                aria-selected={tab === t.id}
                aria-current={tab === t.id}
                onClick={() => setTab(t.id)}
              >
                <t.icon size={16} /> {t.label}
                {t.id === "hotkeys" && hotkeyErrors && <span className="tab-alert" title="A hotkey could not be set" />}
              </button>
            ))}
          </nav>

          <div className="settings-page" role="tabpanel">
            {tab === "general" && (
              <>
                <section>
                  <h3>Library folder</h3>
                  <div className="row">
                    <input type="text" value={draft.libraryRoot} onChange={(e) => set("libraryRoot", e.target.value)} />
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
                    <p className="hint">Each ticket is a sub-folder. Captures without a ticket go to “_inbox”.</p>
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
                          title="Counted from the capture, paused while the mouse is over the panel"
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
                    Copy it to the clipboard
                  </label>
                </section>

                <section>
                  <label className="field">
                    <span>Theme</span>
                    <select value={draft.theme} onChange={(e) => set("theme", e.target.value as ThemePref)}>
                      <option value="system">Match Windows</option>
                      <option value="light">Light</option>
                      <option value="dark">Dark</option>
                      <option value="twice">TWICE pink</option>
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
                <label className="field">
                  <span>Capture an area</span>
                  <HotkeyField value={draft.hotkeyRegion} onChange={(v) => set("hotkeyRegion", v)} />
                </label>
                {status?.region && <p className="hint error">{status.region}</p>}
                <label className="field">
                  <span>Capture an area to the clipboard</span>
                  <HotkeyField value={draft.hotkeyRegionCopy} onChange={(v) => set("hotkeyRegionCopy", v)} />
                </label>
                {status?.regionCopy && <p className="hint error">{status.regionCopy}</p>}
                <p className="hint">Saves to the library too, but skips the editor: paste it straight into the ticket.</p>
                <label className="field">
                  <span>Capture the whole screen</span>
                  <HotkeyField value={draft.hotkeyFullscreen} onChange={(v) => set("hotkeyFullscreen", v)} />
                </label>
                {status?.fullscreen && <p className="hint error">{status.fullscreen}</p>}
                <label className="field">
                  <span>Record an area</span>
                  <HotkeyField value={draft.hotkeyRecord} onChange={(v) => set("hotkeyRecord", v)} />
                </label>
                {status?.record && <p className="hint error">{status.record}</p>}
                <label className="check">
                  <input
                    type="checkbox"
                    checked={draft.takeOverWinShiftS}
                    onChange={(e) => set("takeOverWinShiftS", e.target.checked)}
                  />
                  Win+Shift+S captures an area with mscreen instead of Snipping Tool
                </label>
                <p className="hint">
                  Turn this on when the screenshot key opens Snipping Tool anyway: keyboard software such as Logi
                  Options+ turns that key into Win+Shift+S. If PrtScn does nothing, Windows may be using it for Snipping
                  Tool: Settings → Accessibility → Keyboard → turn off “Use the Print screen key to open screen capture”.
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
                <div className="field">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.recordMicrophone}
                      onChange={(e) => set("recordMicrophone", e.target.checked)}
                    />
                    Record the microphone
                  </label>
                  <select
                    value={draft.microphoneName ?? ""}
                    disabled={!draft.recordMicrophone}
                    onChange={(e) => set("microphoneName", e.target.value || null)}
                    title="Which microphone"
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
                </div>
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
                  For JPEG, WebP, AVIF and WebM it is the encoder's quality. MP4, MKV and MOV keep about that share of
                  the recording's size (85% gives a file about 85% as big), at the same size and frame rate; at 100%
                  they keep the recording as it is. PNG, BMP, TIFF and WebP lossless always keep every pixel.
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

        <div className="modal-foot">
          {error && <p className="hint error foot-error">{error}</p>}
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={saving} onClick={() => void save()}>
            {saving ? "Saving" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
