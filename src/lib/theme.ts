import type { Settings, ThemePref } from "../types";
import { api } from "./api";

// Every window shares this origin, so a newly opened editor starts in the right theme before settings load.
const STORAGE_KEY = "mscreen.theme";
const systemLight = window.matchMedia("(prefers-color-scheme: light)");

function isPref(v: unknown): v is ThemePref {
  return v === "system" || v === "light" || v === "dark" || v === "twice" || v === "pinkdark";
}

function stored(): ThemePref {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isPref(v) ? v : "light";
  } catch {
    return "light";
  }
}

let pref: ThemePref = stored();

function render() {
  const light = pref === "light" || (pref === "system" && systemLight.matches);
  document.documentElement.dataset.theme = pref === "twice" || pref === "pinkdark" ? pref : light ? "light" : "dark";
}

function setPref(next: ThemePref) {
  pref = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Storage can be unavailable; the theme still applies for this window.
  }
  render();
}

/** Applies the saved theme now, then follows the setting and, for "system", Windows' own light/dark mode. */
export function initTheme() {
  render();
  systemLight.addEventListener("change", render);
  api.getSettings().then((s) => setPref(s.theme), () => {});
  void api.on<Settings>("settings-changed", (s) => setPref(s.theme));
}
