import { ChevronRight, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "./contextMenu.css";

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  /** Shortcut or short note shown on the right. */
  hint?: string;
  danger?: boolean;
  /** Shown greyed out, e.g. an action that needs exactly one capture. */
  disabled?: boolean;
  onSelect?(): void;
  submenu?: MenuEntry[];
}

export type MenuEntry = MenuItem | "separator";

const MARGIN = 6;

/** Keeps a menu inside the window: flips it left/up when it would run off the right or bottom edge. */
function useFitted(ref: React.RefObject<HTMLDivElement | null>, x: number, y: number, flipFrom?: number) {
  const [pos, setPos] = useState({ left: x, top: y, ready: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    let left = x;
    if (left + width > window.innerWidth - MARGIN) left = (flipFrom ?? x) - width;
    let top = y;
    if (top + height > window.innerHeight - MARGIN) top = window.innerHeight - MARGIN - height;
    setPos({ left: Math.max(MARGIN, left), top: Math.max(MARGIN, top), ready: true });
  }, [ref, x, y, flipFrom]);
  return pos;
}

function focusSibling(from: HTMLElement, step: 1 | -1) {
  const menu = from.closest('[role="menu"]');
  if (!menu) return;
  const items = Array.from(menu.querySelectorAll<HTMLElement>(':scope > [role="menuitem"]'));
  const i = items.indexOf(from);
  items[(i + step + items.length) % items.length]?.focus();
}

function MenuList({
  entries,
  x,
  y,
  flipFrom,
  onClose,
  autoFocus,
  onBack,
}: {
  entries: MenuEntry[];
  x: number;
  y: number;
  flipFrom?: number;
  onClose(): void;
  autoFocus: boolean;
  onBack?(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = useFitted(ref, x, y, flipFrom);
  const [open, setOpen] = useState<{ index: number; x: number; y: number; flipFrom: number; focus: boolean } | null>(null);

  useEffect(() => {
    if (autoFocus && pos.ready) ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [autoFocus, pos.ready]);

  const openSub = (index: number, el: HTMLElement, focus: boolean) => {
    const r = el.getBoundingClientRect();
    setOpen({ index, x: r.right - 2, y: r.top - 4, flipFrom: r.left + 2, focus });
  };

  return (
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      tabIndex={-1}
      style={{ left: pos.left, top: pos.top, visibility: pos.ready ? "visible" : "hidden" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {entries.map((entry, i) => {
        if (entry === "separator") return <div key={`sep-${i}`} className="menu-sep" role="separator" />;
        const Icon = entry.icon;
        const choose = (el: HTMLElement, viaKey: boolean) => {
          if (entry.disabled) return;
          if (entry.submenu) return openSub(i, el, viaKey);
          onClose();
          entry.onSelect?.();
        };
        return (
          <button
            key={entry.label}
            role="menuitem"
            aria-haspopup={entry.submenu ? "menu" : undefined}
            aria-expanded={entry.submenu ? open?.index === i : undefined}
            aria-disabled={entry.disabled || undefined}
            className={`menu-item${entry.danger ? " danger" : ""}`}
            onMouseEnter={(e) => (entry.submenu && !entry.disabled ? openSub(i, e.currentTarget, false) : setOpen(null))}
            onClick={(e) => choose(e.currentTarget, e.detail === 0)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                focusSibling(e.currentTarget, e.key === "ArrowDown" ? 1 : -1);
              } else if (e.key === "ArrowRight" && entry.submenu) {
                e.preventDefault();
                openSub(i, e.currentTarget, true);
              } else if (e.key === "ArrowLeft" && onBack) {
                e.preventDefault();
                onBack();
              }
            }}
          >
            <span className="menu-icon">{Icon && <Icon size={15} />}</span>
            <span className="menu-label">{entry.label}</span>
            {entry.hint && <span className="menu-hint">{entry.hint}</span>}
            {entry.submenu && <ChevronRight size={14} className="menu-chevron" />}
          </button>
        );
      })}
      {open && (() => {
        const entry = entries[open.index];
        if (entry === "separator" || !entry.submenu) return null;
        const parentButton = () => ref.current?.querySelectorAll<HTMLElement>(':scope > [role="menuitem"]');
        return (
          <MenuList
            entries={entry.submenu}
            x={open.x}
            y={open.y}
            flipFrom={open.flipFrom}
            onClose={onClose}
            autoFocus={open.focus}
            onBack={() => {
              const idx = entries.slice(0, open.index).filter((e) => e !== "separator").length;
              setOpen(null);
              parentButton()?.[idx]?.focus();
            }}
          />
        );
      })()}
    </div>
  );
}

/**
 * A menu at (x, y): a right-click menu, or one dropped from a button. Closes on Escape, a click elsewhere,
 * scrolling or leaving the window. Too wide to fit, it ends at `flipFrom` instead (a button's right edge).
 */
export function ContextMenu({
  x,
  y,
  flipFrom,
  autoFocus = false,
  entries,
  onClose,
}: {
  x: number;
  y: number;
  flipFrom?: number;
  /** Opened from the keyboard: the first item takes the focus. */
  autoFocus?: boolean;
  entries: MenuEntry[];
  onClose(): void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outside = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("mousedown", outside, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    window.addEventListener("wheel", onClose, { passive: true });
    return () => {
      window.removeEventListener("mousedown", outside, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("wheel", onClose);
    };
  }, [onClose]);

  return (
    <div ref={rootRef}>
      <MenuList entries={entries} x={x} y={y} flipFrom={flipFrom} onClose={onClose} autoFocus={autoFocus} />
    </div>
  );
}
