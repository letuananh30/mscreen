import { X } from "lucide-react";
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
        {recording ? "Press the keys" : "Record"}
      </button>
    </div>
  );
}

interface Props {
  settings: Settings;
  onClose(): void;
  onSaved(s: Settings, status: HotkeyStatus): void;
}

export function SettingsPanel({ settings, onClose, onSaved }: Props) {
  const [draft, setDraft] = useState(settings);
  const [moveExisting, setMoveExisting] = useState(true);
  const rootChanged = draft.libraryRoot.trim() !== settings.libraryRoot;
  const [status, setStatus] = useState<HotkeyStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft((d) => ({ ...d, [k]: v }));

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
      if (st.region || st.fullscreen) setStatus(st);
      else onClose();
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
      <div className="modal" role="dialog" aria-label="Settings">
        <div className="modal-head">
          <h2>Settings</h2>
          <button className="icon-btn" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>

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
          <h3>Hotkeys</h3>
          <label className="field">
            <span>Capture an area</span>
            <HotkeyField value={draft.hotkeyRegion} onChange={(v) => set("hotkeyRegion", v)} />
          </label>
          {status?.region && <p className="hint error">{status.region}</p>}
          <label className="field">
            <span>Capture the whole screen</span>
            <HotkeyField value={draft.hotkeyFullscreen} onChange={(v) => set("hotkeyFullscreen", v)} />
          </label>
          {status?.fullscreen && <p className="hint error">{status.fullscreen}</p>}
          <p className="hint">
            If PrtScn does nothing, Windows may be using it for Snipping Tool: Settings → Accessibility → Keyboard →
            turn off “Use the Print screen key to open screen capture”.
          </p>
        </section>

        <section>
          <h3>After a capture</h3>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.openEditorAfterCapture}
              onChange={(e) => set("openEditorAfterCapture", e.target.checked)}
            />
            Open it in the editor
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
          <h3>Appearance</h3>
          <label className="field">
            <span>Theme</span>
            <select value={draft.theme} onChange={(e) => set("theme", e.target.value as ThemePref)}>
              <option value="system">Match Windows</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
        </section>

        <section>
          <h3>Startup</h3>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.launchAtStartup}
              onChange={(e) => set("launchAtStartup", e.target.checked)}
            />
            Start mscreen when I sign in to Windows
          </label>
        </section>

        {error && <p className="hint error">{error}</p>}

        <div className="modal-foot">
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
