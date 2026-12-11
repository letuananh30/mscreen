import { TriangleAlert, X } from "lucide-react";
import { useState } from "react";

/** Something that went wrong: it stays on screen until closed, and offers the way on when there is one. */
export interface Problem {
  title: string;
  /** The app's own reason, as it gave it. */
  detail: string;
  /** What to do when trying again cannot help. */
  next?: string;
  retry?: () => void;
  /** The retry button's words when "Try again" does not say what it does. */
  retryLabel?: string;
  /** A second way out, for when trying again is not the only choice (e.g. "Close without saving"). */
  other?: { label: string; run(): void };
}

export function reasonOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** One problem at a time: a new one replaces the old. `fail` makes the handler for a rejected call. */
export function useProblem() {
  const [problem, setProblem] = useState<Problem | null>(null);
  /** Reports a failed action; `retry` runs it again, `next` says what else to do. */
  const fail = (what: string, retry?: () => void, next?: string) => (e: unknown) =>
    setProblem({ title: `${what} failed`, detail: reasonOf(e), retry, next });
  return { problem, setProblem, fail };
}

/** Put it inside a `.notices` stack, above the window's toast. */
export function ProblemNotice({ problem, onClose }: { problem: Problem; onClose(): void }) {
  return (
    <div className="problem" role="alert">
      <TriangleAlert size={16} />
      <div className="problem-text">
        <strong>{problem.title}</strong>
        <span className="problem-detail">{problem.detail}</span>
        {problem.next && <span>{problem.next}</span>}
      </div>
      {problem.retry && (
        <button
          className="btn"
          onClick={() => {
            onClose();
            problem.retry?.();
          }}
        >
          {problem.retryLabel ?? "Try again"}
        </button>
      )}
      {problem.other && (
        <button
          className="btn"
          onClick={() => {
            onClose();
            problem.other?.run();
          }}
        >
          {problem.other.label}
        </button>
      )}
      <button className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}>
        <X size={16} />
      </button>
    </div>
  );
}
