/** Toolbar checkboxes and color pickers keep focus after a click; shortcuts must still work then. */
export function isTextEntry(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest("textarea, select, input:not([type=checkbox]):not([type=color])");
}
