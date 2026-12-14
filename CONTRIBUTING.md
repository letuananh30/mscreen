# Contributing to mscreen

Thanks for helping. mscreen is maintained by one person, so a small, focused change with its reason spelled out is the one that gets merged fastest.

## Bugs, ideas and vulnerabilities

- **Something broken?** [Report a bug](https://github.com/letuananh30/mscreen/issues/new?labels=bug): what you tried, what happened, and which version you ran (Windows Settings, Apps, lists it). A capture made with mscreen helps.
- **Missing something?** [Request a feature](https://github.com/letuananh30/mscreen/issues/new?template=feature_request.yml): what you were doing and what got in the way.
- **A vulnerability?** Do not open an issue. Report it privately as [SECURITY.md](SECURITY.md) explains.

Issues are public and searchable, and every report gets an answer. Write in English.

## Before you write code

For anything larger than a small fix, open an issue first and say what you plan. It saves you building something that does not fit: mscreen works offline, keeps every capture on the user's PC, and keeps the path from a bug to the ticket as short as it can.

## Set up

You need Node.js 24, Rust (stable) and Git LFS. On Windows with the Visual Studio build tools (MSVC):

```powershell
git lfs install
git clone https://github.com/letuananh30/mscreen
cd mscreen
npm ci
npm run tauri dev
```

Without the Visual Studio build tools, [scripts/dev-gnu.ps1](scripts/dev-gnu.ps1) builds and runs the app with the free GNU toolchain instead: `.\scripts\dev-gnu.ps1` runs the app, `.\scripts\dev-gnu.ps1 cargo test` runs the Rust tests.

## Run the checks

These are the checks CI runs on every pull request. Run them before you push:

```powershell
npm run typecheck          # TypeScript, strict
npm test                   # TypeScript unit and property tests (vitest, fast-check)
cd src-tauri
cargo clippy --all-targets # Rust lints
cargo test                 # Rust tests
```

CI also runs CodeQL, cargo-deny, npm audit, dependency review and gitleaks, and `main` accepts a pull request only once they all pass. SonarCloud reports on every pull request too.

## What a change needs

- **Tests.** New behaviour comes with automated tests, and a bug fix with a test that fails without the fix. Plain logic gets unit tests next to it (`*.test.ts`, or `#[cfg(test)]` in the Rust file); logic that takes any user input, such as names or stored settings, also gets a property test (`*.property.test.ts`).
- **No new warnings.** `tsc` and `cargo clippy` stay clean for the code you touch.
- **One topic per pull request.** A fix and a cleanup are two pull requests.
- **Nothing that reaches the network.** mscreen sends nothing anywhere; [deny.toml](src-tauri/deny.toml) fails the build if an HTTP, WebSocket or TLS client is added.
- **A reason for every new dependency.** Say in the pull request why it is needed and what it adds to the installer.
- **English** in code, comments, commit messages and the interface text. The words in the interface are the user's words, not the code's.

## Commits and pull requests

Write the commit subject as what the change does, in the imperative, under about 70 characters: "Keep the startup entry pointing at the running app". In the body, say why. The pull request says what changed, how you checked it, and anything you did not check.

## License

mscreen is licensed under the [GNU General Public License, version 3 or later](LICENSE). By sending a contribution you agree that it is licensed the same way.
