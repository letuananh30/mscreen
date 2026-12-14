# mscreen

Capture a bug, mark it up, file it under its ticket. A Windows screenshot and screen-recording app for developers and QA.

[![CI](https://github.com/letuananh30/mscreen/actions/workflows/ci.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/ci.yml)
[![Security](https://github.com/letuananh30/mscreen/actions/workflows/security.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/security.yml)
[![CodeQL](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml/badge.svg)](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/letuananh30/mscreen/badge)](https://scorecard.dev/viewer/?uri=github.com/letuananh30/mscreen)
[![VirusTotal](https://img.shields.io/badge/VirusTotal-scanned-394EFF)](https://www.virustotal.com/gui/file/0c443b2a97e6574d0b4015309c25f9d37f5a1d7851b2f2431bdf49b7690a1543)

- **Capture** an area, the whole screen or a page that scrolls, from a hotkey.
- **Mark up** with arrows, numbered steps, text and highlights; redact or pixelate what must not be shown.
- **Record** the screen with system sound or a microphone, cut parts out, and export MP4, WebM or GIF.
- **Combine** several screenshots into one: side by side, top to bottom, in a grid, or with the first one large.
- **Organize** by ticket: one folder per ticket, and the original of every screenshot is kept.

Everything stays on your PC. mscreen has no account, no telemetry and no update check.

> [!TIP]
> **Checked in public, not taken on trust.**
> - Every installer is built by GitHub Actions from this source code, with a signed build attestation, and scanned by the antivirus engines on [VirusTotal](https://www.virustotal.com/gui/file/0c443b2a97e6574d0b4015309c25f9d37f5a1d7851b2f2431bdf49b7690a1543).
> - Every change is scanned by [CodeQL](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml) and [SonarCloud](https://sonarcloud.io/summary/overall?id=letuananh30_mscreen&branch=main), and every dependency is checked against known vulnerabilities, on each change and every week.
> - The app has no code that can open a network connection, and the build fails if any is added.
>
> [What is checked, and where to see it](#what-is-checked-and-where-to-see-it)

**[Website and step-by-step guide](https://letuananh30.github.io/mscreen/)**

## Why mscreen

For the moment you hit a bug in the middle of other work. You want it in the ticket, clear enough that nobody has to ask what you meant, and you want to get back to what you were doing.

### From the bug to the ticket

1. Press **PrtScn**. The screen holds still, with the open menu or the error tooltip still on it.
2. Drag over the part that matters, or click a window. It is saved already, in the ticket's folder, and the editor opens.
3. Add an arrow, number the steps, redact the customer's email.
4. Press **Copy**, paste it into the ticket or the chat, and carry on.

### What it saves you

- **Saving and naming.** No save dialog, no file name to type. Each capture goes to the ticket you are working on, named like `AX-1234_2026-12-12_140501.png`.
- **Looking for it later.** One folder per ticket, and a search that finds a capture by its caption, name, ticket or window.
- **Questions from whoever reads the ticket.** Numbered steps show the order, an arrow shows the place, and two screenshots side by side show before and after in one picture.
- **Doing it again.** The original is kept, every mark can be undone, and a recording cut short by a crash keeps its picture.
- **Losing your place.** The capture comes up as soon as you press the key. With the quick panel on, your latest captures wait in a corner to be dragged into a chat, while the keyboard stays where you were typing.
- **Worrying about what is on screen.** Bug screenshots show customer data and internal tools. mscreen has no account and sends nothing anywhere: no upload, no telemetry, no update check. What you redact cannot be brought back from the picture you share.

**Quiet while it waits.** Between captures mscreen barely touches the processor: under 0.1% of one core when we measured it. It starts with Windows only if you ask. It keeps about 250 MB of memory, so that the capture is ready the moment you press the key.

## Download

Get the installer from the [latest release](https://github.com/letuananh30/mscreen/releases/latest). It needs Windows 10 or 11, 64-bit, and installs for your user only, without administrator rights.

The installer is not code-signed yet, so Windows SmartScreen says "Windows protected your PC". Check the file as shown below, then choose **More info** and **Run anyway**.

mscreen draws its windows with Microsoft's WebView2, which is part of Windows 11. On a Windows 10 PC that lacks it, the installer downloads it from Microsoft.

## Check your download

Every release lists the installer's SHA-256 and carries a build attestation.

1. **The checksum.** In PowerShell, this prints the SHA-256 shown on the release page:

   ```powershell
   (Get-FileHash .\mscreen_0.1.5_x64-setup.exe -Algorithm SHA256).Hash
   ```

2. **Where it was built.** With the [GitHub CLI](https://cli.github.com), this confirms that GitHub Actions built this exact file from this repository, and shows the commit:

   ```powershell
   gh attestation verify .\mscreen_0.1.5_x64-setup.exe --repo letuananh30/mscreen
   ```

3. **What antivirus engines say.** Every release is sent to [VirusTotal](https://www.virustotal.com), and its release page shows how many engines flag the installer, with a link to the full report. See the [report for 0.1.5](https://www.virustotal.com/gui/file/0c443b2a97e6574d0b4015309c25f9d37f5a1d7851b2f2431bdf49b7690a1543). Two of 66 engines flag it by a machine-learning score (Sophos: "Generic ML PUA", Trapmine: "Suspicious.low.ml.score"), a verdict new installers that are not code-signed often get; VirusTotal's sandbox saw no network connection.

## What is checked, and where to see it

| Claim | How it is checked | See it |
|---|---|---|
| The installer comes from this source code | Releases are built by GitHub Actions from a tagged commit, never on a personal computer, and signed with a build attestation | [release.yml](.github/workflows/release.yml) |
| Antivirus engines have scanned the installer | Each release is sent to VirusTotal, and the release page shows the result | [Report for 0.1.5](https://www.virustotal.com/gui/file/0c443b2a97e6574d0b4015309c25f9d37f5a1d7851b2f2431bdf49b7690a1543) |
| It sends nothing over the network | No HTTP, WebSocket or TLS client is compiled into the app, and the build fails if one is added | [deny.toml](src-tauri/deny.toml) |
| No dependency has a known vulnerability | Rust crates and npm packages are checked against the advisory databases on every change and every week | [Security](https://github.com/letuananh30/mscreen/actions/workflows/security.yml) |
| The code is scanned for security bugs | CodeQL analyses the Rust, the TypeScript and the workflows | [CodeQL](https://github.com/letuananh30/mscreen/actions/workflows/codeql.yml) |
| Each change is checked for bugs and code smells | SonarCloud scans every pull request and the main branch, including the dependencies | [SonarCloud](https://sonarcloud.io/summary/overall?id=letuananh30_mscreen&branch=main) |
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

## Ideas and bugs

- **Missing something?** [Request a feature](https://github.com/letuananh30/mscreen/issues/new?template=feature_request.yml): say what you were doing and what got in the way. An idea of how to fix it is welcome, not required.
- **Something broken?** [Report a bug](https://github.com/letuananh30/mscreen/issues/new?labels=bug) with what you tried and what happened. A capture made with mscreen helps.
- **Want to change the code?** [CONTRIBUTING.md](CONTRIBUTING.md) says how to build it, run the checks and send a pull request.

## Security

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## License

mscreen is open source under the [GNU General Public License, version 3 or later](LICENSE) (GPL-3.0-or-later). You may use, change and share it; if you share a changed version, you share its source under the same license.

Copyright (C) 2026 Le Tuan Anh.

Version 0.1.0 was released under the MIT License, and that release stays under it.

It bundles FFmpeg, and is built on Tauri and other open-source packages, each under its own license. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
