import { Mic, MicOff, Pause, Play, Square, TriangleAlert, Volume2, VolumeX } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { isOnButton } from "../lib/dom";
import type { RecordingStatus } from "../types";
import "./recorder.css";

export function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The sound is muxed as AAC at 160 kb/s (record.rs `mux_args`). */
const SOUND_BYTES_PER_SECOND = 160_000 / 8;
/** From this share of the tracker's limit on, the bar shows the limit beside the size. */
const NEAR_LIMIT = 0.8;

/** The small always-on-top bar shown while recording. It is kept out of the recording itself. */
export function RecorderBar() {
  const [status, setStatus] = useState<RecordingStatus | null>(null);
  const [now, setNow] = useState(Date.now());
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    // Shown by the backend once drawn, so it never appears as an empty box.
    requestAnimationFrame(() => requestAnimationFrame(() => void api.windowReady()));
    void api.recordingStatus().then(setStatus);
    const t = window.setInterval(() => setNow(Date.now()), 250);
    // The size grows as FFmpeg writes; once a second is fresh enough to act on.
    const s = window.setInterval(() => void api.recordingStatus().then(setStatus), 1000);
    // Paused or resumed by its hotkey: the bar shows it at once, not at the next second.
    let unlisten: (() => void) | undefined;
    let gone = false;
    void api
      .on<boolean>("recording-paused", () => void api.recordingStatus().then(setStatus))
      .then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      window.clearInterval(t);
      window.clearInterval(s);
      gone = true;
      unlisten?.();
    };
  }, []);

  const stop = () => {
    setStopping(true);
    void api.stopRecording();
  };

  /** The source being turned on or off, shown in its new state until the status confirms it. */
  const [turning, setTurning] = useState<{ source: "microphone" | "system"; on: boolean } | null>(null);
  /** Why a source could not be turned on or off; cleared by the next try. */
  const [sourceError, setSourceError] = useState<string | null>(null);
  const turn = (source: "microphone" | "system", on: boolean) => {
    setTurning({ source, on });
    setSourceError(null);
    void api
      .setRecordingSource(source, on)
      .catch((e: unknown) => setSourceError(String(e)))
      .then(() => api.recordingStatus())
      .then(setStatus)
      .finally(() => setTurning(null));
  };
  const micOn = turning?.source === "microphone" ? turning.on : !!status?.microphone;
  const systemOn = turning?.source === "system" ? turning.on : !!status?.systemAudio;

  const paused = !!status?.paused;
  /** Set on click, so the button answers at once; the next status says whether the pause or resume is done. */
  const [asked, setAsked] = useState<boolean | null>(null);
  const showPaused = asked ?? paused;
  const togglePause = () => {
    const next = !showPaused;
    setAsked(next);
    void (next ? api.pauseRecording() : api.resumeRecording())
      .then(() => api.recordingStatus())
      .then(setStatus)
      .finally(() => setAsked(null));
  };
  // The time recorded: the pauses are left out, and during one the timer stands still.
  const elapsed = status?.active
    ? Math.max(0, (status.pausedSinceMs ?? now) - status.startedMs - (status.pausedTotalMs ?? 0))
    : 0;
  const warnings = [...(status?.warnings ?? []), ...(sourceError ? [sourceError] : [])];
  const withSound = !!status && (status.microphone || status.systemAudio);
  // The sound is written apart and joined at stop, so it is estimated from its bitrate.
  const bytes = (status?.bytes ?? 0) + (withSound ? (elapsed / 1000) * SOUND_BYTES_PER_SECOND : 0);
  const limit = status?.limitMb ?? 0;
  const nearLimit = limit > 0 && bytes >= NEAR_LIMIT * limit * 1048576;
  const overLimit = limit > 0 && bytes > limit * 1048576;
  const about = withSound ? "About the size of the file so far, sound included" : "Size of the file so far";

  return (
    <div className={showPaused ? "rec-bar paused" : "rec-bar"} data-tauri-drag-region>
      <span className="rec-dot" data-tauri-drag-region title={showPaused ? "Paused: nothing is being recorded" : "Recording"} />
      <span className="rec-time" data-tauri-drag-region>
        {clock(elapsed)}
      </span>
      {showPaused && (
        <span className="rec-paused" data-tauri-drag-region>
          Paused
        </span>
      )}
      {!!status?.bytes && (
        <span
          className={`rec-size${nearLimit ? " near" : ""}${overLimit ? " over" : ""}`}
          title={overLimit ? `Bigger than the tracker takes (${limit} MB). ${about}` : about}
          data-tauri-drag-region
        >
          {overLimit && <TriangleAlert size={13} aria-label="Over the tracker's limit" />}
          {(bytes / 1048576).toFixed(1)}
          {nearLimit ? ` / ${limit} MB` : " MB"}
        </span>
      )}
      <button
        className={`rec-src${micOn ? " on" : ""}`}
        aria-pressed={micOn}
        aria-label="Microphone"
        disabled={!status?.active || stopping || turning !== null || !!status?.busy}
        onClick={() => turn("microphone", !micOn)}
        title={micOn ? "Recording the microphone: click to turn it off" : "Microphone off: click to record it"}
      >
        {micOn ? <Mic size={14} /> : <MicOff size={14} />}
      </button>
      <button
        className={`rec-src${systemOn ? " on" : ""}`}
        aria-pressed={systemOn}
        aria-label="Computer sound"
        disabled={!status?.active || stopping || turning !== null || !!status?.busy}
        onClick={() => turn("system", !systemOn)}
        title={systemOn ? "Recording computer sound: click to turn it off" : "Computer sound off: click to record it"}
      >
        {systemOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
      </button>
      {warnings.length > 0 && (
        <span className="rec-warn" title={warnings.join("\n")}>
          <TriangleAlert size={14} />
        </span>
      )}
      <span className="rec-ticket" title="The recording is saved to this ticket" data-tauri-drag-region>
        {status ? status.ticket ?? "Inbox" : ""}
      </span>
      <span className="spacer" data-tauri-drag-region />
      <button
        className="btn rec-pause"
        onClick={togglePause}
        disabled={stopping || asked !== null || !!status?.busy}
        title={showPaused ? "Go on recording" : "Pause: nothing is recorded until you resume, and the video marks where"}
      >
        {showPaused ? <Play size={12} fill="currentColor" /> : <Pause size={12} fill="currentColor" />}
        {showPaused ? "Resume" : "Pause"}
      </button>
      <button
        className="btn rec-stop"
        onClick={stop}
        disabled={stopping}
        title={stopping ? undefined : "Stop and save the recording"}
        aria-label={stopping ? undefined : "Stop and save the recording"}
      >
        <Square size={12} fill="currentColor" /> {stopping ? "Saving" : "Stop"}
      </button>
    </div>
  );
}

/** "3, 2, 1" before a recording starts. Enter starts it now, Esc cancels it. */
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
    const started = performance.now();
    const t = window.setInterval(() => {
      setLeft(Math.max(1, seconds - Math.floor((performance.now() - started) / 1000)));
    }, 100);
    // A focused button takes Enter itself: Enter on Cancel cancels.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void api.cancelCountdown();
      else if (e.key === "Enter" && !isOnButton(e.target)) void api.skipCountdown();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [seconds]);
  return (
    <div className="countdown">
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
      <span className="countdown-actions">
        <button className="countdown-start" onClick={() => void api.skipCountdown()} title="Start recording now (Enter)">
          Start now
        </button>
        <button className="countdown-cancel" onClick={() => void api.cancelCountdown()} title="Do not record (Esc)">
          Cancel
        </button>
      </span>
    </div>
  );
}

interface ClickAt {
  x: number;
  y: number;
  right: boolean;
}

/** How long a click's ring stays, in ms: matches the animation in recorder.css. */
const RING_MS = 600;

/**
 * Rings where the mouse is pressed, in a click-through window exactly over the recorded area. Unlike the
 * bar and the frame, this window is recorded: the rings are there for whoever watches the video.
 */
export function RecClicks() {
  const [rings, setRings] = useState<(ClickAt & { id: number })[]>([]);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    let next = 0;
    void api
      .on<ClickAt>("rec-click", (at) => {
        const id = next++;
        setRings((r) => [...r, { ...at, id }]);
        window.setTimeout(() => setRings((r) => r.filter((x) => x.id !== id)), RING_MS);
      })
      .then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);
  return (
    <>
      {rings.map((r) => (
        <span key={r.id} className={r.right ? "click-ring right" : "click-ring"} style={{ left: r.x, top: r.y }} />
      ))}
    </>
  );
}

/** A red outline around the recorded area; the window is click-through and left out of the recording.
 *  While paused it turns to a dashed amber line: nothing inside is being recorded. */
export function RecFrame() {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    void api.recordingStatus().then((s) => setPaused(s.paused), () => undefined);
    void api.on<boolean>("recording-paused", setPaused).then((u) => (gone ? u() : (unlisten = u)));
    return () => {
      gone = true;
      unlisten?.();
    };
  }, []);
  return <div className={paused ? "rec-frame paused" : "rec-frame"} />;
}
