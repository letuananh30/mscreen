import { Mic, MicOff, Square, TriangleAlert, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { RecordingStatus } from "../types";
import "./recorder.css";

export function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The small always-on-top bar shown while recording. It is kept out of the recording itself. */
export function RecorderBar() {
  const [status, setStatus] = useState<RecordingStatus | null>(null);
  const [now, setNow] = useState(Date.now());
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [stopping, setStopping] = useState(false);
  const discardTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    void api.recordingStatus().then(setStatus);
    const t = window.setInterval(() => setNow(Date.now()), 250);
    // The size grows as FFmpeg writes; once a second is fresh enough to act on.
    const s = window.setInterval(() => void api.recordingStatus().then(setStatus), 1000);
    return () => {
      window.clearInterval(t);
      window.clearInterval(s);
    };
  }, []);

  const stop = () => {
    setStopping(true);
    void api.stopRecording();
  };

  // A second click within 3 s really throws the recording away.
  const discard = () => {
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      window.clearTimeout(discardTimer.current);
      discardTimer.current = window.setTimeout(() => setConfirmDiscard(false), 3000);
      return;
    }
    void api.cancelRecording();
  };

  const elapsed = status?.active ? Math.max(0, now - status.startedMs) : 0;
  const warnings = status?.warnings ?? [];
  const overLimit = !!status && status.limitMb > 0 && status.bytes > status.limitMb * 1024 * 1024;

  return (
    <div className="rec-bar" data-tauri-drag-region>
      <span className="rec-dot" data-tauri-drag-region />
      <span className="rec-time" data-tauri-drag-region>
        {clock(elapsed)}
      </span>
      {!!status?.bytes && (
        <span
          className={`rec-size${overLimit ? " over" : ""}`}
          title={
            overLimit
              ? `Bigger than the tracker takes (${status.limitMb} MB)`
              : "Video size so far; the sound is added at stop"
          }
          data-tauri-drag-region
        >
          {(status.bytes / 1048576).toFixed(1)} MB
        </span>
      )}
      <span
        className={`rec-src${status?.microphone ? " on" : ""}`}
        title={status?.microphone ? "Recording the microphone" : "Microphone off"}
        data-tauri-drag-region
      >
        {status?.microphone ? <Mic size={14} /> : <MicOff size={14} />}
      </span>
      <span
        className={`rec-src${status?.systemAudio ? " on" : ""}`}
        title={status?.systemAudio ? "Recording computer sound" : "Computer sound off"}
        data-tauri-drag-region
      >
        {status?.systemAudio ? <Volume2 size={14} /> : <VolumeX size={14} />}
      </span>
      {warnings.length > 0 && (
        <span className="rec-warn" title={warnings.join("\n")}>
          <TriangleAlert size={14} />
        </span>
      )}
      <span className="rec-ticket" title="The recording is saved to this ticket" data-tauri-drag-region>
        {status ? status.ticket ?? "Inbox" : ""}
      </span>
      <span className="spacer" data-tauri-drag-region />
      <button className="btn rec-stop" onClick={stop} disabled={stopping} title="Stop and save">
        <Square size={12} fill="currentColor" /> {stopping ? "Saving" : "Stop"}
      </button>
      <button
        className={`icon-btn rec-discard${confirmDiscard ? " confirm" : ""}`}
        onClick={discard}
        disabled={stopping}
        title={confirmDiscard ? "Click again to throw the recording away" : "Discard"}
      >
        <X size={16} />
      </button>
    </div>
  );
}

/** "3, 2, 1" before a recording starts. Esc or a click cancels it. */
export function Countdown({
  seconds,
  microphone,
  systemAudio,
  ticket,
}: {
  seconds: number;
  microphone: boolean;
  systemAudio: boolean;
  ticket: string | null;
}) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    const started = performance.now();
    const t = window.setInterval(() => {
      setLeft(Math.max(1, seconds - Math.floor((performance.now() - started) / 1000)));
    }, 100);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && void api.cancelCountdown();
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [seconds]);
  return (
    <button className="countdown" onClick={() => void api.cancelCountdown()} title="Esc or click to cancel">
      <span key={left} className="countdown-number">
        {left}
      </span>
      <span className="countdown-sources">
        <span className={microphone ? "on" : ""} title={microphone ? "The microphone will be recorded" : "Microphone off"}>
          {microphone ? <Mic size={14} /> : <MicOff size={14} />}
        </span>
        <span className={systemAudio ? "on" : ""} title={systemAudio ? "Computer sound will be recorded" : "Computer sound off"}>
          {systemAudio ? <Volume2 size={14} /> : <VolumeX size={14} />}
        </span>
        <span className="countdown-ticket">{ticket ?? "Inbox"}</span>
      </span>
      <span className="countdown-hint">Esc to cancel</span>
    </button>
  );
}

/** A red outline around the recorded area; the window is click-through and left out of the recording. */
export function RecFrame() {
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
  }, []);
  return <div className="rec-frame" />;
}
