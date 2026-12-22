//! Sound added to a recording in the player: voice-overs spoken into the microphone while it plays, and
//! a music file the user picked. They are the ingredients of an edited copy, which
//! `convert::keep_segments` mixes in; the files live in a temporary folder until mscreen closes.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::audio::{Recorder, Source};
use crate::convert;
use crate::library::Result;

/// A voice-over just recorded: when its first sample was heard (ms since 1970) and how long it is.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceClip {
    pub id: u64,
    pub started_ms: u64,
    pub duration_ms: u64,
}

/// A music file picked for the edited copy.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Music {
    pub id: u64,
    pub name: String,
    pub duration_ms: u64,
}

/// One piece of a voice-over, on the recording's own timeline: `len_ms` of voice `id` from `from_ms`,
/// heard at `at_ms`. A voice-over spoken while playback jumped over a cut part is several pieces, one per
/// part it was heard over, so it stays with the picture it was spoken to.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoicePiece {
    pub id: u64,
    pub at_ms: u64,
    pub from_ms: u64,
    pub len_ms: u64,
}

/// The music for an edited copy, and how loud: 1.0 is as recorded.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicChoice {
    pub id: u64,
    pub volume: f32,
}

/// Voice-overs being recorded and recorded, and the music files picked, by id. Only files registered
/// here are served to the player or mixed into a copy: the page names them by id, never by path.
#[derive(Default)]
pub struct Sounds {
    next: u64,
    recording: HashMap<u64, Recorder>,
    voices: HashMap<u64, PathBuf>,
    music: HashMap<u64, PathBuf>,
}

fn work_dir() -> PathBuf {
    std::env::temp_dir().join(format!("mscreen-voice-{}", std::process::id()))
}

/// Deletes the voice-overs that runs of mscreen which have ended left behind.
pub fn remove_stale() {
    let Ok(entries) = fs::read_dir(std::env::temp_dir()) else { return };
    let mine = work_dir();
    for entry in entries.flatten() {
        let path = entry.path();
        if path != mine && entry.file_name().to_string_lossy().starts_with("mscreen-voice-") {
            let _ = fs::remove_dir_all(path);
        }
    }
}

impl Sounds {
    fn next_id(&mut self) -> u64 {
        self.next += 1;
        self.next
    }

    /// Starts recording a voice-over from the microphone; returns once it is listening.
    pub fn start_voice(&mut self, microphone: Option<String>) -> Result<u64> {
        let dir = work_dir();
        fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
        let id = self.next_id();
        let recorder = Recorder::start(Source::Microphone, microphone, &dir.join(format!("voice-{id}.f32")), None)
            .map_err(|e| format!("The microphone could not be opened: {e}"))?;
        self.recording.insert(id, recorder);
        Ok(id)
    }

    /// The voice-over being recorded as `id`, taken out to be finished by `finish_voice`.
    pub fn take_recording(&mut self, id: u64) -> Option<Recorder> {
        self.recording.remove(&id)
    }

    pub fn add_voice(&mut self, id: u64, wav: PathBuf) {
        self.voices.insert(id, wav);
    }

    pub fn voice(&self, id: u64) -> Option<&Path> {
        self.voices.get(&id).map(PathBuf::as_path)
    }

    pub fn add_music(&mut self, path: PathBuf) -> u64 {
        let id = self.next_id();
        self.music.insert(id, path);
        id
    }

    pub fn music(&self, id: u64) -> Option<&Path> {
        self.music.get(&id).map(PathBuf::as_path)
    }
}

/// Stops a voice-over and turns its raw samples into a WAV file the player can play and FFmpeg can mix.
pub fn finish_voice(ffmpeg: &Path, id: u64, recorder: Recorder) -> Result<(PathBuf, VoiceClip)> {
    let track = recorder.stop()?;
    let wav = track.path.with_extension("wav");
    let out = convert::command(ffmpeg)
        .args(["-loglevel", "error", "-nostdin", "-y", "-f", "f32le", "-ar"])
        .arg(track.sample_rate.to_string())
        .arg("-ac")
        .arg(track.channels.to_string())
        .arg("-i")
        .arg(&track.path)
        .args(["-c:a", "pcm_s16le"])
        .arg(&wav)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    let _ = fs::remove_file(&track.path);
    if !out.status.success() || !wav.is_file() {
        return Err(format!("The voice-over could not be saved: {}", convert::last_line(&out.stderr)));
    }
    let duration_ms = convert::probe_duration_ms(ffmpeg, &wav)?;
    let started_ms = track.started.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    Ok((wav, VoiceClip { id, started_ms, duration_ms }))
}
