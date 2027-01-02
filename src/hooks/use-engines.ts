"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useEngineTicks } from "@/components/admin/engines/EngineTicks";
import {
  type EnginesAsk,
  hasMoved,
  isSavedAs,
  tickedPackages,
  ticksAfterRead,
  ticksAfterSave,
  withTick,
} from "@/components/admin/engines/engines-model";
import { savedText } from "@/components/admin/engines/engines-texts";
import {
  readScreenAnswer,
  type ScreenFailure,
  type ScreenRead,
  unexpected,
  unreachable,
} from "@/components/admin/providers/screen-answer";
import { appFetch } from "@/lib/config/base-path";
import type { EngineRow, EnginesAnswer, NewestVersion } from "@/lib/provider-install/engines-answer-types";

const PATH = "/api/admin/engines";

export type EnginesView =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly sentence: string }
  | { readonly kind: "ready"; readonly answer: EnginesAnswer };

/** Where a change was asked, which is where its outcome is said. */
export type AskedAt = "card" | "history";

/** What became of the last request. */
export type EnginesNotice = { readonly at: AskedAt } & (
  | { readonly kind: "saved"; readonly sentence: string }
  | { readonly kind: "failed"; readonly sentence: string }
  /** Nobody can say yet whether the change was saved. */
  | { readonly kind: "unknown"; readonly sentence: string }
  /** What is shown could not be read again. */
  | { readonly kind: "unread"; readonly sentence: string }
  | { readonly kind: "moved"; readonly newest: NewestVersion }
);

/** One request, its answer read. */
async function request(init?: RequestInit): Promise<ScreenRead<EnginesAnswer>> {
  try {
    const read = await readScreenAnswer<EnginesAnswer>(await appFetch(PATH, init));
    return read.ok && !Array.isArray(read.body.rows) ? { ok: false, failure: unexpected(read.status) } : read;
  } catch (error) {
    return { ok: false, failure: unreachable(error) };
  }
}

/** Whether a change that failed this way was not saved: it was refused, or Studio says that it wrote nothing. */
function isNotSaved({ status, nothingSaved }: ScreenFailure): boolean {
  return nothingSaved === true || (status !== null && status >= 400 && status < 500);
}

const NOT_CONFIRMED = "Studio did not confirm the save, and the saved choice is as it was.";

/** The newest version as a refused save names it. */
function newestOf({ newest, saved }: EnginesAnswer): NewestVersion {
  return { version: newest, author: saved?.author ?? null, createdAt: saved?.createdAt ?? null };
}

/** A change whose answer never came, to be looked for in what is read next. */
interface Unconfirmed {
  readonly ask: EnginesAsk;
  readonly at: AskedAt;
  readonly over: EnginesAnswer;
}

/**
 * Everything Admin, Engines does: reads what it shows, saves the ticks and goes back to an earlier choice, one request
 * at a time. A change is made over the version the page was drawn from. Where no answer says what became of one, the
 * page is read again and looks: the choice may be saved all the same, and saving it a second time would be refused in
 * the words for somebody else's. Nothing but a save, a way back and Load again over somebody else's choice takes a tick
 * away.
 */
export function useEngines() {
  const { held, latest, hold } = useEngineTicks();
  const [view, setView] = useState<EnginesView>({ kind: "loading" });
  const [notice, setNotice] = useState<EnginesNotice | null>(null);
  const [running, setRunning] = useState<"read" | AskedAt | null>(null);
  const [changes, setChanges] = useState(0);
  const isRunning = useRef(false);
  const unconfirmed = useRef<Unconfirmed | null>(null);

  const show = useCallback(
    (answer: EnginesAnswer) => {
      hold(ticksAfterRead(latest(), answer));
      setView({ kind: "ready", answer });
    },
    [hold, latest],
  );

  const landed = useCallback(
    ({ ask, at, over }: Unconfirmed, answer: EnginesAnswer) => {
      // Going back is told to lose the ticks; those made while a save ran are over what it saved.
      hold("inUse" in ask ? ticksAfterSave(over, latest()?.ticks ?? {}, answer) : null);
      setView({ kind: "ready", answer });
      setNotice({ at, kind: "saved", sentence: savedText(answer) });
      setChanges((count) => count + 1);
    },
    [hold, latest],
  );

  /** Reads the page, and settles a change that was left open. Answers whether it was read. */
  const look = useCallback(
    async (at: AskedAt): Promise<boolean> => {
      const read = await request();
      const open = unconfirmed.current;
      if (!read.ok) {
        const { sentence } = read.failure;
        setView((shown) => (shown.kind === "ready" ? shown : { kind: "failed", sentence }));
        setNotice({ at, kind: open === null ? "unread" : "unknown", sentence });
        return false;
      }
      const answer = read.body;
      unconfirmed.current = null;
      if (open !== null && isSavedAs(answer, open.over.newest, open.ask)) {
        landed(open, answer);
        return true;
      }
      show(answer);
      if (open === null) setNotice(null);
      else if (answer.newest === open.over.newest) setNotice({ at: open.at, kind: "failed", sentence: NOT_CONFIRMED });
      else setNotice({ at: open.at, kind: "moved", newest: newestOf(answer) });
      return true;
    },
    [landed, show],
  );

  /** Runs `work` unless a request runs already. */
  const alone = useCallback(async (what: "read" | AskedAt, work: () => Promise<unknown>) => {
    if (isRunning.current) return;
    isRunning.current = true;
    setRunning(what);
    await work();
    isRunning.current = false;
    setRunning(null);
  }, []);

  const readAgain = useCallback((at: AskedAt) => alone("read", () => look(at)), [alone, look]);

  useEffect(() => {
    void readAgain("card");
  }, [readAgain]);

  async function change(over: EnginesAnswer, ask: EnginesAsk, at: AskedAt) {
    await alone(at, async () => {
      setNotice(null);
      const read = await request({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: over.newest, ...ask }),
      });
      if (read.ok) return landed({ ask, at, over }, read.body);
      const { failure } = read;
      if (failure.newest !== undefined) return setNotice({ at, kind: "moved", newest: failure.newest });
      if (isNotSaved(failure)) return setNotice({ at, kind: "failed", sentence: failure.sentence });
      unconfirmed.current = { ask, at, over };
      return look(at);
    });
  }

  const answer = view.kind === "ready" ? view.answer : null;
  return {
    view,
    running,
    /** What was said last; before it that somebody else's choice came between the ticks and a save. */
    notice:
      answer !== null && hasMoved(held, answer)
        ? ({ at: "card", kind: "moved", newest: newestOf(answer) } satisfies EnginesNotice)
        : notice,
    ticks: held?.ticks ?? {},
    hasTicks: held !== null,
    /** How many changes were saved here, for a part of the page that reads the same versions. */
    changes,
    tick(row: EngineRow, isOn: boolean) {
      if (answer === null) return;
      hold(withTick(answer, latest(), row, isOn));
      // What was saved is said until the next tick; what was refused stands until it is asked again.
      setNotice((said) => (said?.kind === "saved" ? null : said));
    },
    save() {
      if (answer !== null) void change(answer, { inUse: tickedPackages(answer, latest()?.ticks ?? {}) }, "card");
    },
    restore(version: number) {
      if (answer !== null) void change(answer, { restore: version }, "history");
    },
    readAgain,
    /** Takes somebody else's choice in place of the ticks. */
    takeNewest() {
      void alone("read", async () => {
        // After the answer: a read that fails takes nothing from the person.
        if (await look("card")) hold(null);
      });
    },
  };
}

export type Engines = ReturnType<typeof useEngines>;
