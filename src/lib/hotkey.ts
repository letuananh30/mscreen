/** Keys no app types with, so they may be a hotkey on their own. */
const LONE_KEY = /^(F([1-9]|1\d|2[0-4])|PrintScreen|Pause|ScrollLock|Insert)$/;

const MODIFIER = /^(ctrl|control|alt|super|win|meta|cmd|command)$/i;

/**
 * A hotkey with no Ctrl, Alt or Win on a key that is typed: while mscreen runs, that key no longer
 * reaches any other app. Allowed, since it is the user's keyboard, but only once they have said so.
 */
export function takesTypingKey(hotkey: string): boolean {
  const parts = hotkey.split("+");
  const key = parts[parts.length - 1];
  return !parts.some((p) => MODIFIER.test(p)) && !LONE_KEY.test(key);
}
