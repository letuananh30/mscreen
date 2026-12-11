/** Toolbar checkboxes and color pickers keep focus after a click; shortcuts must still work then. */
export function isTextEntry(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("textarea, select, input:not([type=checkbox]):not([type=color])");
}

/** A focused button takes Enter and Space itself; a window-wide shortcut on those keys must leave them to it. */
export function isOnButton(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("button, a[href], summary, [role=button], [role=menuitem]");
}
