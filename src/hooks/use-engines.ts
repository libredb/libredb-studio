"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { EngineTicks } from "@/components/admin/engines/EngineTicks";
import {
  canGoBackTo,
  countTicks,
  drawnTicks,
  type EnginesAsk,
  hasMoved,
  isSavedAs,
  isSomethingToSave,
  needsConfirmation,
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
import { readOnlySentence } from "@/lib/provider-install/engines-sentences";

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
 * at a time. It is kept for as long as Admin is open (`EngineTicksProvider`), so a change that runs while another section
 * is shown is still the page's own when that comes back.
 *
 * Before a change the page is read again, so that the connections it stops are those of this moment and it is made over
 * the version that is the newest by now. Where no answer says what became of a change, the page is read once more and
 * looks: the choice may be saved all the same, and saving it a second time would be refused in the words for somebody
 * else's. Nothing but a save, a way back and Load again over somebody else's choice takes a tick away.
 */
export function useEnginesState({ held, latest, hold }: EngineTicks) {
  const [view, setView] = useState<EnginesView>({ kind: "loading" });
  const [notice, setNotice] = useState<EnginesNotice | null>(null);
  const [running, setRunning] = useState<"read" | AskedAt | null>(null);
  const [changes, setChanges] = useState(0);
  const isRunning = useRef(false);
  const unconfirmed = useRef<Unconfirmed | null>(null);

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

  /** Reads the page, and settles a change that was left open. `pressed` is what Save was pressed over, if it was. */
  const look = useCallback(
    async (at: AskedAt, pressed?: EnginesAnswer): Promise<ScreenRead<EnginesAnswer>> => {
      const read = await request();
      const open = unconfirmed.current;
      if (!read.ok) {
        const { sentence } = read.failure;
        setView((shown) => (shown.kind === "ready" ? shown : { kind: "failed", sentence }));
        setNotice({ at, kind: open === null ? "unread" : "unknown", sentence });
        return read;
      }
      const answer = read.body;
      unconfirmed.current = null;
      if (open !== null && isSavedAs(answer, open.over.newest, open.ask)) {
        landed(open, answer);
        return read;
      }
      hold(ticksAfterRead(pressed === undefined ? latest() : drawnTicks(pressed, latest()), answer));
      setView({ kind: "ready", answer });
      // What was refused stands until it is asked again, also for a person who was elsewhere when it was.
      if (open === null) setNotice((said) => (said?.kind === "failed" ? said : null));
      else if (answer.newest === open.over.newest) setNotice({ at: open.at, kind: "failed", sentence: NOT_CONFIRMED });
      else setNotice({ at: open.at, kind: "moved", newest: newestOf(answer) });
      return read;
    },
    [hold, landed, latest],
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

  async function change(over: EnginesAnswer, ask: EnginesAsk, at: AskedAt) {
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
  }

  const saveTicks = (over: EnginesAnswer) =>
    change(over, { inUse: tickedPackages(over, latest()?.ticks ?? {}) }, "card");

  /** The save up to its question: `ask` is called where connections stop or may, and nothing is saved yet. */
  async function saveOrAsk(pressed: EnginesAnswer, ask: () => void) {
    setNotice(null);
    const read = await look("card", pressed);
    const refuse = (sentence: string) => setNotice({ at: "card", kind: "failed", sentence });
    if (!read.ok) return refuse(read.failure.sentence);
    const now = read.body;
    if (!now.access.writable) return refuse(readOnlySentence(now.access, now));
    const ticks = latest()?.ticks ?? {};
    // Over somebody else's choice the page says so; where that is the same one nothing is left to save.
    if (hasMoved(latest(), now) || !isSomethingToSave(now, ticks)) return;
    if (needsConfirmation(now, countTicks(now, ticks).change.goes)) return ask();
    return saveTicks(now);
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
    /** Saves the ticks, or calls `ask` where that has to be asked first; `saveAsked` saves them then. */
    save(ask: () => void) {
      if (answer !== null) void alone("card", () => saveOrAsk(answer, ask));
    },
    saveAsked() {
      if (answer !== null) void alone("card", () => saveTicks(answer));
    },
    /** Calls `ask` where the way back to `version` is still one; `goBack` takes it then. */
    askToGoBack(version: number, ask: () => void) {
      void alone("history", async () => {
        setNotice(null);
        const read = await look("history");
        if (read.ok && canGoBackTo(read.body, version)) ask();
      });
    },
    goBack(version: number) {
      if (answer !== null) void alone("history", () => change(answer, { restore: version }, "history"));
    },
    readAgain,
    /** Takes somebody else's choice in place of the ticks. */
    takeNewest() {
      void alone("read", async () => {
        // After the answer: a read that fails takes nothing from the person.
        if ((await look("card")).ok) hold(null);
      });
    },
  };
}

export type Engines = ReturnType<typeof useEnginesState>;

/** What `useEnginesState` answers, for the page; `EngineTicksProvider` gives it. */
export const EnginesContext = createContext<Engines | null>(null);

/** Admin, Engines as it stands. Each opening of the page reads it again, unless a change of it still runs. */
export function useEngines(): Engines {
  const engines = useContext(EnginesContext);
  if (engines === null) throw new Error("useEngines was called outside EngineTicksProvider.");
  const { readAgain } = engines;
  useEffect(() => {
    void readAgain("card");
  }, [readAgain]);
  return engines;
}
