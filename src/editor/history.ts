import { useCallback, useState } from "react";

const LIMIT = 200;

interface HistoryState<T> {
  past: T[];
  present: T;
  future: T[];
  /** Bumps on commit/undo/redo only, so callers can react to user edits but not to loads. */
  version: number;
}

export interface History<T> {
  present: T;
  version: number;
  canUndo: boolean;
  canRedo: boolean;
  commit(next: T | ((prev: T) => T)): void;
  undo(): void;
  redo(): void;
  reset(initial: T): void;
}

export function useHistory<T>(initial: T): History<T> {
  const [h, setH] = useState<HistoryState<T>>({ past: [], present: initial, future: [], version: 0 });

  const commit = useCallback((next: T | ((prev: T) => T)) => {
    setH((s) => {
      const value = typeof next === "function" ? (next as (p: T) => T)(s.present) : next;
      if (value === s.present) return s;
      return { past: [...s.past, s.present].slice(-LIMIT), present: value, future: [], version: s.version + 1 };
    });
  }, []);

  const undo = useCallback(() => {
    setH((s) => {
      if (s.past.length === 0) return s;
      const prev = s.past[s.past.length - 1];
      return { past: s.past.slice(0, -1), present: prev, future: [s.present, ...s.future], version: s.version + 1 };
    });
  }, []);

  const redo = useCallback(() => {
    setH((s) => {
      if (s.future.length === 0) return s;
      const [next, ...rest] = s.future;
      return { past: [...s.past, s.present], present: next, future: rest, version: s.version + 1 };
    });
  }, []);

  const reset = useCallback((value: T) => {
    setH((s) => ({ past: [], present: value, future: [], version: s.version }));
  }, []);

  return {
    present: h.present,
    version: h.version,
    canUndo: h.past.length > 0,
    canRedo: h.future.length > 0,
    commit,
    undo,
    redo,
    reset,
  };
}
