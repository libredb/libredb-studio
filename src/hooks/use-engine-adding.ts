"use client";

import { useCallback, useRef, useState } from "react";
import { changeAtRestart } from "@/components/admin/engines/engines-model";
import { isNotSaved, NOT_CONFIRMED, postEngines, requestEngines } from "@/components/admin/engines/engines-request";
import { useShownAgain } from "@/components/admin/settings/use-shown-again";
import { lineOf, restartStops } from "@/components/engines-not-in-use/adding-model";
import type { EnginesAnswer } from "@/lib/provider-install/engines-answer-types";

export type AddingView =
  | { readonly kind: "unread" | "reading" }
  | { readonly kind: "failed"; readonly sentence: string }
  | { readonly kind: "ready"; readonly answer: EnginesAnswer };

/** What stands at the engine somebody pressed Add for, until the next press. */
export type AddNote = { readonly engine: string } & (
  | { readonly kind: "asks" | "moved" }
  | { readonly kind: "adding"; readonly wasAsked: boolean }
  | { readonly kind: "failed"; readonly sentence: string }
);

/**
 * Adds an engine from the connection dialog: reads the engines once somebody looks for one that is not in use, and saves
 * one more as the next version. Where a request was refused because the engines changed since they were read, or nobody
 * can say what became of it, they are read again, and what is saved then is what is shown. So are they when the person
 * comes back to the tab while an engine waits for a restart, which may have come meanwhile.
 */
export function useEngineAdding() {
  const [view, setView] = useState<AddingView>({ kind: "unread" });
  const [note, setNote] = useState<AddNote | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const isRunning = useRef(false);

  const look = useCallback(async (): Promise<EnginesAnswer | null> => {
    const read = await requestEngines();
    setView(read.ok ? { kind: "ready", answer: read.body } : { kind: "failed", sentence: read.failure.sentence });
    return read.ok ? read.body : null;
  }, []);

  /** Runs `work` unless a request runs already. */
  const alone = useCallback(async (work: () => Promise<unknown>) => {
    if (isRunning.current) return;
    isRunning.current = true;
    setIsBusy(true);
    await work();
    isRunning.current = false;
    setIsBusy(false);
  }, []);

  const read = useCallback(() => {
    setView((shown) => (shown.kind === "unread" ? { kind: "reading" } : shown));
    return alone(look);
  }, [alone, look]);

  useShownAgain(() => {
    if (view.kind !== "ready" || changeAtRestart(view.answer).comes.length === 0) return;
    void alone(async () => {
      const again = await requestEngines();
      // A server that is starting says nothing: what was read before stands, and the next look asks again.
      if (!again.ok) return;
      setView({ kind: "ready", answer: again.body });
      setNote((said) => (said?.kind === "asks" ? null : said));
    });
  });

  async function save(engine: string, name: string, over: EnginesAnswer, wasAsked: boolean) {
    setNote({ engine, kind: "adding", wasAsked });
    const saved = await postEngines({ from: over.newest, add: name });
    if (saved.ok) {
      setView({ kind: "ready", answer: saved.body });
      return setNote(null);
    }
    const { failure } = saved;
    // What was read is out of date: somebody saved, or the choice is read-only by now.
    const isStale = failure.newest !== undefined || failure.reason === "choice-read-only";
    if (!isStale && isNotSaved(failure)) return setNote({ engine, kind: "failed", sentence: failure.sentence });
    const answer = await look();
    if (answer === null || lineOf(answer, engine).kind !== "addable") return setNote(null);
    if (restartStops(answer).goes.length > 0) return setNote({ engine, kind: "asks" });
    if (answer.newest !== over.newest) return setNote({ engine, kind: "moved" });
    return setNote({ engine, kind: "failed", sentence: NOT_CONFIRMED });
  }

  return {
    view,
    note,
    isBusy,
    read,
    /** Adds `engine`, or asks first where the same restart takes others out of use. */
    add(engine: string) {
      if (view.kind !== "ready" || isRunning.current) return;
      const { answer } = view;
      const line = lineOf(answer, engine);
      if (line.kind !== "addable") return;
      const isAsked = note?.engine === engine && note.kind === "asks";
      if (!isAsked && restartStops(answer).goes.length > 0) return setNote({ engine, kind: "asks" });
      void alone(() => save(engine, line.package, answer, isAsked));
    },
    cancel: () => setNote(null),
  };
}

export type EngineAdding = ReturnType<typeof useEngineAdding>;
