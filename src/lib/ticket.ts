const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_LEN = 80;

/** Strips any of `chars` from the end; a loop, so a long run cannot make a regex backtrack. */
function trimEnd(s: string, chars: string): string {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1])) end--;
  return s.slice(0, end);
}

function trimStart(s: string, chars: string): string {
  let start = 0;
  while (start < s.length && chars.includes(s[start])) start++;
  return s.slice(start);
}

/** Mirrors `library::sanitize_ticket` in Rust so the UI can preview the folder name. */
export function sanitizeTicket(raw: string): string {
  const replaced = [...raw.trim()]
    .map((c) => (FORBIDDEN.test(c) ? "-" : c))
    .slice(0, MAX_LEN)
    .join("");
  const name = trimStart(trimEnd(replaced, ". "), "._ ");
  return RESERVED.test(name.split(".")[0]) ? `T-${name}` : name;
}
