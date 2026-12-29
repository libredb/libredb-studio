import { useEffect, useRef, useState } from "react";
import { answerReady, NAMES, WORKING } from "./copy";
import type { ShownTurn } from "./conversation-turns";
import type { AgentTurn } from "./turn-types";
import { workingWords } from "./WorkingLine";

/** A step is said at most this often, so that a reader hears the end of one before the next. */
const STEP_PAUSE_MS = 5_000;

function endingOf({ state, failure, opened }: AgentTurn): string {
  if (state === "stopped") return NAMES.answerStopped;
  // Why there is no answer is said by the notice, which is an alert.
  if (failure !== null) return "";
  return answerReady(opened?.rowCount ?? null);
}

/** What the status region says of the last question: that it works, its steps, and how it ended. */
export function useSpokenStatus(last: ShownTurn | undefined): string {
  const [said, setSaid] = useState<{ readonly runId: string; readonly words: string } | null>(null);
  const saidAtMs = useRef(0);
  const runId = last?.turn.runId;
  const step = last?.turn.working ?? null;
  const words = step === null ? null : workingWords(step, 0);

  useEffect(() => {
    if (runId === undefined || words === null) return;
    const isFirst = said?.runId !== runId;
    const next = isFirst ? WORKING : words;
    if (!isFirst && said.words === next) return;
    const say = () => {
      saidAtMs.current = Date.now();
      setSaid({ runId, words: next });
    };
    const timer = setTimeout(say, isFirst ? 0 : Math.max(0, saidAtMs.current + STEP_PAUSE_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [runId, words, said]);

  if (last === undefined) return "";
  if (last.turn.state !== "working") return last.endedHere ? endingOf(last.turn) : "";
  return said !== null && said.runId === runId ? said.words : "";
}
