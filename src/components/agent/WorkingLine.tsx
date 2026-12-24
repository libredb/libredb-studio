import { useNow } from "./use-now";
import { RECONNECTING, WORKING, workingLine } from "./copy";
import type { ShownTurn } from "./conversation-turns";
import type { AgentWorkingStep } from "./turn-types";

/** After this long without news the person is told that it is the model that takes its time. */
const QUIET_MS = 10_000;

/** The steps in which nothing but the model works. While a query runs, the database is what is waited for. */
const MODEL_WORKS: ReadonlySet<AgentWorkingStep["kind"]> = new Set(["waiting", "answer", "retrying", "shortening"]);

/** What the agent does now, in the words of the screen. */
export function workingWords(step: AgentWorkingStep, quietMs: number): string {
  if (quietMs >= QUIET_MS && MODEL_WORKS.has(step.kind)) return workingLine({ kind: "waiting" });
  return step.kind === "waiting" ? WORKING : workingLine(step);
}

/** The last line of a question that is being answered: the step, and the seconds since it was asked. */
export function WorkingLine({
  shown: { turn, startedAtMs, newsAtMs },
  reconnecting,
}: {
  readonly shown: ShownTurn;
  readonly reconnecting: boolean;
}) {
  const nowMs = useNow(1_000);
  const seconds = Math.max(0, Math.floor((nowMs - startedAtMs) / 1_000));
  return (
    <p data-testid="agent-working" className="flex items-center gap-1.5 py-1 text-xs text-fg-secondary">
      <span
        aria-hidden
        className="size-2 shrink-0 animate-pulse rounded-full bg-brand-bright motion-reduce:animate-none"
      />
      <span className="min-w-0 flex-1 break-words">
        {reconnecting ? RECONNECTING : workingWords(turn.working ?? { kind: "waiting" }, nowMs - newsAtMs)}
      </span>
      <span className="shrink-0 tabular-nums">{seconds} s</span>
    </p>
  );
}
