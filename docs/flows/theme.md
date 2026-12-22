# Flow: theme
- Origin: new feature (PR #39, "the black and pink theme"); Source of rules: user confirmation, approved by user 2026-12-22
- Entry point (src/lib/theme.ts): the stored theme preference (`mscreen.theme`) and the `data-theme` it puts on the page.

## Rules
| ID | Rule (purpose) | Source | Basis |
|---|---|---|---|
| TH-1 | "Pink dark" is a theme the user can pick: chosen, it shows as `pinkdark`, and it is still chosen after the app restarts. | userConfirmed | PR notes: black and pink theme |
| TH-2 | A stored preference that is not a known theme falls back to the light theme. | userConfirmed | unchanged behaviour |
