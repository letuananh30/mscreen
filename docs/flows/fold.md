# Flow: fold
- Origin: existing code; Source of rules: code intent, approved by user 2026-12-15
- Actors / entry points (src/lib/fold.ts): `fold(s: string): string`
- Callers: library/TicketPicker.tsx (typed ticket filter), library/Library.tsx (search over names, tickets, window titles, captions, folders, formats; query is folded the same way as the text).
- Doc: "Lowercase, accent-free form so 'nguyen' matches 'Nguyễn'." Git: introduced with typed ticket picker.

## Rules
| ID | Rule (purpose) | Source | Clues (>=2) |
|---|---|---|---|
| FO-1 | Search is case-insensitive: strings differing only in letter case fold to the same result. | userConfirmed | doc "Lowercase"; callers fold both query and haystack for `includes` matching |
| FO-2 | Search ignores accents/diacritics: "Nguyễn" folds to the same as "nguyen" (and e.g. "café" = "cafe"), also for precomposed and decomposed input. | userConfirmed | doc example; Vietnamese-language product users (domainRule) |
| FO-3 | The Vietnamese letter đ/Đ folds to "d" (it is not decomposed by normalisation, so it needs special handling). | domainRule | Vietnamese alphabet: users type "d" for "đ"; doc example is Vietnamese so "Nguyen/Đặng"-style names must match |
| FO-4 | Folding is idempotent and leaves plain ASCII lowercase text, digits, spaces and punctuation unchanged. | userConfirmed | name/doc "lowercase, accent-free form" is a canonical form used on both sides of a match; callers fold the query and the target separately so folding twice must be harmless |
| FO-5 | Folding a string and a substring of it keeps the substring relationship, so `fold(whole).includes(fold(part))` holds (needed for typed search). | userConfirmed | callers use `.includes(fold(query))`; purpose stated in doc "so 'nguyen' matches" |
| FO-6 | Empty string folds to empty string. | userConfirmed | callers treat empty query as "show everything" (`!q`) |

## Outcomes
- Typing "nguyen" finds "Nguyễn"; "dang" finds "Đặng".

## No clear intent (not to be tested)
- Treatment of other letters that do not decompose (e.g. "ø", "ß", "ł").
- Non-letter combining marks in non-Latin scripts being stripped.
- Result for lone surrogate/invalid Unicode.
