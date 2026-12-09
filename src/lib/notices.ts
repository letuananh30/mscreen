import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef } from "react";
import { api, isTauri } from "./api";

/**
 * Shows the backend's notices (a recording saved without sound, one recovered after a crash) as a
 * toast instead of a blocking dialog. Only a visible window takes them, so none is lost in a hidden one.
 */
export function useNotices(show: (message: string) => void) {
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => {
    let gone = false;
    let unlisten: (() => void) | undefined;
    const take = async () => {
      if (isTauri && !(await getCurrentWindow().isVisible())) return;
      // Taking hands the notices out for good: an unmounted window must not take them and drop them.
      if (gone) return;
      const notices = await api.takeNotices().catch(() => [] as string[]);
      if (!gone && notices.length) showRef.current(notices.join(" · "));
    };
    void take();
    void api.on("notice", () => void take()).then((u) => (gone ? u() : (unlisten = u)));
    window.addEventListener("focus", take);
    return () => {
      gone = true;
      unlisten?.();
      window.removeEventListener("focus", take);
    };
  }, []);
}
