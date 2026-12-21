# Flow: caption-layout
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src/editor/exportPng.ts only): `captionLayout(width: number): { fontSize: number; pad: number; lineHeight: number }`, in image pixels.
- Callers: exportPng.ts `withCaption` (draws the caption strip under the exported image) and Editor.tsx (sizes the on-screen caption preview from the same function, with `Math.round(bounds.width)`).
- Doc: "Caption text size and spacing for an image `width` pixels wide, in image pixels." `withCaption` doc: caption goes in a white strip under the image "so the words go wherever the picture is pasted".

## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| CA-1 | Caption text scales with the image width: a wider image never gets a smaller caption than a narrower one (non-decreasing font size). | userConfirmed | doc "for an image width pixels wide"; two callers pass image width and want the strip to look proportionate |
| CA-2 | The caption stays legible on small images and not oversized on large ones: font size is bounded, with a legible floor and a cap, so very small and very large widths give the same size. | userConfirmed | `Math.max/min` shape visible in name `fontSize` + doc "size ... for an image width" (scaled, bounded) ; caption pasted into trackers must stay readable (domainRule) |
| CA-3 | Font size is a whole number of pixels. | userConfirmed | doc "in image pixels"; canvas text drawn at `${fontSize}px` |
| CA-4 | Padding and line height are in whole pixels and scale with the font: both grow (or stay) as the font grows. | userConfirmed | doc "text size and spacing"; fields named pad and lineHeight used by strip layout |
| CA-5 | Line height is larger than the font size (lines do not touch/overlap), and padding is a non-zero margin around the text. | domainRule | typographic convention (leading > 1); withCaption centres glyph within lineHeight using `lineHeight - fontSize`, so lineHeight must be >= fontSize |
| CA-6 | The preview in the editor and the exported strip use the same layout for the same width (deterministic, pure function of width only). | userConfirmed | two callers sharing one function; export doc "so the words go wherever the picture is pasted" (what you preview is what you export) |

## Outcomes
- Captions look proportionate on any image size and the editor preview matches the exported picture.

## No clear intent (not to be tested)
- Exact bounds (14 and 32), the divisor relating width to font size, pad ratio (0.7) and line height ratio (1.35): tuning values not stated in a doc comment. Only the properties CA-1..CA-6 are rules.
- Behaviour for width 0, negative, NaN or non-integer widths.
- `withCaption` and `wrapText` (out of scope for this area).
