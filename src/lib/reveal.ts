import { useEffect, useRef } from "react";
import { api } from "./api";

/**
 * The editor and player windows open hidden, so they never flash an empty frame: this shows the window the
 * first time `ready` turns true (content drawn, or an error to show). The backend shows it anyway after a moment.
 */
export function useRevealWhen(ready: boolean) {
  const done = useRef(false);
  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    // After this commit has painted, not in the middle of it.
    window.setTimeout(() => void api.windowReady().catch(() => undefined), 0);
  }, [ready]);
}
