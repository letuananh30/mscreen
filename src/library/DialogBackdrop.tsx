import { type ReactNode, useEffect, useRef, useState } from "react";
import { useDialogFocus } from "../lib/dialog";

/** The backdrop of a small dialog: the focus moves into it, Tab stays in it, and goes back to the opener after. */
export function DialogBackdrop({ onClose, children }: { onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Taken while rendering: by the time an effect runs, autoFocus inside has already moved the focus.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useDialogFocus(ref);
  useEffect(() => {
    const box = ref.current;
    return () => {
      // Only once the dialog is really gone: Strict Mode runs this while it is still on screen.
      if (!box?.isConnected && opener?.isConnected) opener.focus();
    };
  }, [opener]);
  return (
    // Presentation only: Escape closes the dialog from the keyboard; a click outside is the pointer shortcut.
    <div className="modal-backdrop" role="presentation" ref={ref} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {children}
    </div>
  );
}
