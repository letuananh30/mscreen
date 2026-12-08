const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_LEN = 80;

/** Mirrors `library::sanitize_ticket` in Rust so the UI can preview the folder name. */
export function sanitizeTicket(raw: string): string {
  const replaced = [...raw.trim()]
    .map((c) => (FORBIDDEN.test(c) ? "-" : c))
    .slice(0, MAX_LEN)
    .join("");
  const name = replaced.replace(/[. ]+$/, "").replace(/^[._ ]+/, "");
  return RESERVED.test(name.split(".")[0]) ? `T-${name}` : name;
}
