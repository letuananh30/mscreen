# mscreen

Capture a bug, mark it up, file it under its ticket. A Windows screenshot and screen-recording app for developers and QA.

[![CI](https://github.com/letuananh30/mscreen/actions/workflows/ci.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/ci.yml)
[![Security](https://github.com/letuananh30/mscreen/actions/workflows/security.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/security.yml)
[![CodeQL](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/letuananh30/mscreen/badge)](https://scorecard.dev/viewer/?uri=github.com/letuananh30/mscreen)

- **Capture** an area, the whole screen or a page that scrolls, from a hotkey.
- **Mark up** with arrows, numbered steps, text and highlights; redact or pixelate what must not be shown.
- **Record** the screen with system sound or a microphone, cut parts out, and export MP4, WebM or GIF.
- **Organize** by ticket: one folder per ticket, and the original of every screenshot is kept.

Everything stays on your PC. mscreen has no account, no telemetry and no update check.

**[Website and step-by-step guide](https://letuananh30.github.io/mscreen/)**

## Download

Get the installer from the [latest release](https://github.com/letuananh30/mscreen/releases/latest). It needs Windows 10 or 11, 64-bit, and installs for your user only, without administrator rights.

The installer is not code-signed yet, so Windows SmartScreen says "Windows protected your PC". Check the file as shown below, then choose **More info** and **Run anyway**.

mscreen draws its windows with Microsoft's WebView2, which is part of Windows 11. On a Windows 10 PC that lacks it, the installer downloads it from Microsoft.

## Check your download

Every release lists the installer's SHA-256 and carries a build attestation.

1. **The checksum.** In PowerShell, this prints the SHA-256 shown on the release page:

   ```powershell
   (Get-FileHash .\mscreen_0.1.0_x64-setup.exe -Algorithm SHA256).Hash
   ```

2. **Where it was built.** With the [GitHub CLI](https://cli.github.com), this confirms that GitHub Actions built this exact file from this repository, and shows the commit:

   ```powershell
   gh attestation verify .\mscreen_0.1.0_x64-setup.exe --repo letuananh30/mscreen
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
- **Keyboard:** the hotkeys you set. Two keys that Windows does not let an app register, Win+Shift+S (off until you turn it on) and Esc during a capture, are caught by a keyboard hook that looks for those two only and stores no keystrokes. The code is in [snip_key.rs](src-tauri/src/snip_key.rs).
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
