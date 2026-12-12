# mscreen

Capture a bug, mark it up, file it under its ticket. A Windows screenshot and screen-recording app for developers and QA.

[![CI](https://github.com/letuananh30/mscreen/actions/workflows/ci.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/ci.yml)
[![Security](https://github.com/letuananh30/mscreen/actions/workflows/security.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/security.yml)
[![CodeQL](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/letuananh30/mscreen/badge)](https://scorecard.dev/viewer/?uri=github.com/letuananh30/mscreen)

- **Capture** an area, the whole screen or a page that scrolls, from a hotkey.
- **Mark up** with arrows, numbered steps, text and highlights; redact or pixelate what must not be shown.
- **Record** the screen with system sound or a microphone, cut parts out, and export MP4, WebM or GIF.
- **Combine** several screenshots into one: side by side, top to bottom, in a grid, or with the first one large.
- **Organize** by ticket: one folder per ticket, and the original of every screenshot is kept.

Everything stays on your PC. mscreen has no account, no telemetry and no update check.

**[Website and step-by-step guide](https://letuananh30.github.io/mscreen/)**

## Why mscreen

### Quick when you press the key

- **The capture window is ready before you need it.** It is made once, when mscreen starts, and kept hidden, so pressing the key does not wait for a new window to start.
- **The screen freezes first, then you choose.** Open menus, tooltips and hover states stay in the picture while you pick the area.
- **PrtScn opens mscreen, not Snipping Tool.** It does even with Windows' own Print screen setting on, and even while an mscreen window is in front.
- **Saving a recording does not encode it again.** When you stop, the sound is put next to the video as it is; the video is not converted a second time.

### Easy on the PC

Measured on Windows 11, with mscreen idle in the tray and no window open:

| | |
|---|---|
| Processor | 0.004 s of CPU time in 5 s, so close to 0% |
| Memory | about 250 MB in all: 9 MB for mscreen itself, the rest for the WebView2 processes that keep the capture window ready |
| Installer | 46 MB, most of it the bundled FFmpeg |

- **No browser inside.** mscreen draws its windows with Windows' own WebView2 instead of shipping a copy of Chrome.
- **Recording uses the graphics card.** The screen is read with Windows' Desktop Duplication when it can be, and encoded to H.264 by Windows' Media Foundation encoder, which runs on the GPU when the GPU has one.

The memory is the price of a capture window that is always ready. Startup with Windows is off until you turn it on.

### Pictures you can trust later

- **Lossless.** Screenshots are PNG files with the pixels exactly as they were on the screen.
- **Where it came from goes with the file.** The ticket, the time, the window and the app are written inside the PNG, so they stay with it after it leaves mscreen.
- **The original is kept.** Marking up never changes it, and a redaction cannot be undone in the picture you share.
- **A crash does not lose the picture.** A recording cut short by a crash or a power cut is saved the next time mscreen starts, picture only: its sound cannot be lined up again.

### Made for tickets, not just for screenshots

- **One folder per ticket**, and file names such as `AX-1234_2026-12-12_140501.png` that still make sense in a chat or a ticket.
- **The quick panel** shows your latest captures in a corner of the screen. Drag one into a chat or a ticket; the keyboard stays in the chat you are typing in.
- **One capture, several outputs**: copy, drag, export as PNG, JPEG, WebP or AVIF, combine several into one, or capture a page that scrolls.
- **Nothing to sign up for.** No account, no telemetry, no update check, and it works offline.

## Download

Get the installer from the [latest release](https://github.com/letuananh30/mscreen/releases/latest). It needs Windows 10 or 11, 64-bit, and installs for your user only, without administrator rights.

The installer is not code-signed yet, so Windows SmartScreen says "Windows protected your PC". Check the file as shown below, then choose **More info** and **Run anyway**.

mscreen draws its windows with Microsoft's WebView2, which is part of Windows 11. On a Windows 10 PC that lacks it, the installer downloads it from Microsoft.

## Check your download

Every release lists the installer's SHA-256 and carries a build attestation.

1. **The checksum.** In PowerShell, this prints the SHA-256 shown on the release page:

   ```powershell
   (Get-FileHash .\mscreen_0.1.2_x64-setup.exe -Algorithm SHA256).Hash
   ```

2. **Where it was built.** With the [GitHub CLI](https://cli.github.com), this confirms that GitHub Actions built this exact file from this repository, and shows the commit:

   ```powershell
   gh attestation verify .\mscreen_0.1.2_x64-setup.exe --repo letuananh30/mscreen
   ```

## What is checked, and where to see it

| Claim | How it is checked | See it |
|---|---|---|
| The installer comes from this source code | Releases are built by GitHub Actions from a tagged commit, never on a personal computer, and signed with a build attestation | [release.yml](.github/workflows/release.yml) |
| It sends nothing over the network | No HTTP, WebSocket or TLS client is compiled into the app, and the build fails if one is added | [deny.toml](src-tauri/deny.toml) |
| No dependency has a known vulnerability | Rust crates and npm packages are checked against the advisory databases on every change and every week | [Security](https://github.com/letuananh30/mscreen/actions/workflows/security.yml) |
| The code is scanned for security bugs | CodeQL analyses the Rust, the TypeScript and the workflows | [CodeQL](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml) |
| No password or key is in the repository | gitleaks scans every commit | [Security](https://github.com/letuananh30/mscreen/actions/workflows/security.yml) |
| The build pipeline is hard to tamper with | Actions are pinned to exact commits, each job gets the least access it needs, and OpenSSF Scorecard grades the setup | [Scorecard](https://scorecard.dev/viewer/?uri=github.com/letuananh30/mscreen) |
| It works | The tests run on Windows on every change | [CI](https://github.com/letuananh30/mscreen/actions/workflows/ci.yml) |

What this does not prove:

- The installer is not code-signed, so Windows cannot confirm who published it.
- Scanners find known kinds of problems. Nobody independent has audited the code.

## What mscreen can reach on your PC

- **Screen:** only when you capture or record.
- **Microphone and system sound:** only while you record, and only the ones turned on in Settings. The microphone is off until you turn it on.
- **Keyboard:** the hotkeys you set. Three keys that Windows gives to itself or to Snipping Tool first are caught by a keyboard hook instead: PrtScn in the hotkeys that use it, Win+Shift+S (off until you turn it on) and Esc during a capture. The hook looks for those keys only and stores no keystrokes. It runs in a small helper, a second copy of `mscreen.exe` started with `--key-hook`, which exits with mscreen. The code is in [snip_key.rs](src-tauri/src/snip_key.rs).
- **Files:** your library folder (`Pictures\mscreen` unless you change it), its settings in `%APPDATA%\com.mscreen.app` and a thumbnail cache in `%LOCALAPPDATA%\com.mscreen.app`. What you delete goes to the Recycle Bin.
- **Clipboard:** mscreen puts a capture on it when you copy. It never reads it.
- **Start with Windows:** only if you turn it on.
- **Network:** nothing. The bundled FFmpeg records the screen and converts files; mscreen never gives it a network address.

## Build it yourself

You need Node.js 24, Rust (stable, MSVC) and Git LFS.

```powershell
git lfs install
git clone https://github.com/letuananh30/mscreen
cd mscreen
npm ci
npm run tauri dev
npm run tauri build
```

## Security

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## License

mscreen is open source under the [GNU General Public License, version 3 or later](LICENSE) (GPL-3.0-or-later). You may use, change and share it; if you share a changed version, you share its source under the same license.

Copyright (C) 2026 Le Tuan Anh.

Version 0.1.0 was released under the MIT License, and that release stays under it.

It bundles FFmpeg, and is built on Tauri and other open-source packages, each under its own license. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
