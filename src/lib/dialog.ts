import { type RefObject, useEffect, useRef } from "react";

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Keeps the keyboard inside an open dialog: the focus moves into it when it opens (unless something in
 * it already took it, as `autoFocus` does), Tab stays inside it, and the focus goes back to what opened it.
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, open = true) {
  // Noted while rendering: by the time an effect runs, `autoFocus` has already moved the focus inside.
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  wasOpen.current = open;

  useEffect(() => {
    const root = ref.current;
    if (!open || !root) return;
    const stops = () =>
      Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0,
      );
    if (!root.contains(document.activeElement)) stops()[0]?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const all = stops();
      if (all.length === 0) return;
      const first = all[0];
      const last = all[all.length - 1];
      const at = document.activeElement;
      if (!root.contains(at)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && at === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      const back = opener.current;
      // Strict Mode runs this once early in development, with the dialog still on screen: wait and see.
      window.setTimeout(() => {
        if (!root.isConnected && back?.isConnected) back.focus();
      });
    };
  }, [ref, open]);
}
