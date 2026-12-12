# Third-party software

## FFmpeg

mscreen installs `ffmpeg.exe` next to itself and runs it as a separate program to record and convert video.

- **Version:** n9.1-15-gf808c539ae, unmodified.
- **License:** [GNU Lesser General Public License, version 3 or later](https://www.gnu.org/licenses/lgpl-3.0.html).
- **Build:** `ffmpeg-n9.1-15-gf808c539ae-win64-lgpl-9.1.zip` from [BtbN/FFmpeg-Builds](https://github.com/BtbN/FFmpeg-Builds), release `autobuild-2026-12-08-12-40`. The LGPL build leaves out the GPL-only encoders. [fetch-ffmpeg.ps1](scripts/fetch-ffmpeg.ps1) downloads it and checks its SHA-256.
- **Source:** [FFmpeg](https://github.com/FFmpeg/FFmpeg) at commit `f808c539ae`; the build scripts are in BtbN/FFmpeg-Builds.

You may replace `ffmpeg.exe` in the install folder with your own build.

FFmpeg is a trademark of Fabrice Bellard. mscreen is not affiliated with the FFmpeg project.

## Rust crates and npm packages

mscreen is built with [Tauri](https://tauri.app), [React](https://react.dev), [Konva](https://konvajs.org) and other open-source packages, each under its own license. Every release lists them with their licenses:

- `mscreen-rust-crates.txt`: every Rust crate compiled into the app.
- `mscreen-web.cdx.json`: every npm package in the app, as a CycloneDX SBOM.

Only the licenses listed in [deny.toml](src-tauri/deny.toml) are accepted for Rust crates; the build fails on any other.

## The project page

The project page in `docs/` is not part of the app. Its stylesheet is built with [Tailwind CSS](https://tailwindcss.com) and [daisyUI](https://daisyui.com), both under the MIT License; their license lines stay at the top of `docs/site.css`. Its icons are from [Lucide](https://lucide.dev) (ISC License) and the GitHub mark from [Simple Icons](https://simpleicons.org) (CC0 1.0). [PhotoSwipe](https://photoswipe.com) 5.4.4 opens the pictures larger, under the MIT License; it is kept in `docs/vendor/photoswipe/` with its license.
