"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  readScreenAnswer,
  type ScreenFailure,
  type ScreenRead,
  unexpected,
  unreachable,
} from "@/components/admin/providers/screen-answer";
import { MODEL_KEY, shownDestination, withoutKeyForAnother } from "@/components/admin/settings/model-drafts";
import { useSettingsDrafts } from "@/components/admin/settings/SettingsDrafts";
import {
  comparedText,
  savedText,
  saysWhatIsInForce,
  type SettingTexts,
  withText,
} from "@/components/admin/settings/setting-texts";
import { appFetch } from "@/lib/config/base-path";
import { httpAddress, withoutTrailingSlashes } from "@/lib/llm/model-defaults";
import type { SettingRow, SettingsAnswer, SettingsSave, ShownKeyPlace } from "@/lib/settings/answer";

export type AdminSettingsView =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly sentence: string; readonly next: "sign-in" | null }
  | { readonly kind: "ready"; readonly answer: SettingsAnswer };

/** What became of the last request, shown where it was made. */
export interface SettingsNotice {
  readonly kind: "saved" | "failed" | "conflict";
  readonly sentence: string;
  /** What the notice itself offers: to read the settings again, or to sign in without leaving the page. */
  readonly next: "read-again" | "sign-in" | null;
  /** The settings the request was about; none where it was about the whole page. */
  readonly names: readonly string[];
  /** Whether it is about the values that are marked, and so over with the last mark. */
  readonly isAboutMarks?: boolean;
  /** What the page showed before a save that was carried out. */
  readonly before?: SettingsAnswer | null;
}

type Change = Omit<SettingsSave, "baseVersion">;
type Ready = Extract<AdminSettingsView, { kind: "ready" }>;

/** A change as it was sent. */
interface Sent {
  readonly change: Change;
  readonly names: readonly string[];
  /** The version it was made on. */
  readonly base: number;
  /** What was typed for the settings of the change, which goes once the change is carried out. */
  readonly texts: SettingTexts;
  /** Whether the change holds something a person typed, which the page then still shows. */
  readonly isTyped: boolean;
}

/** A save whose outcome is not known, until the settings are read again. */
interface Unsettled extends Sent {
  readonly failure: ScreenFailure;
}

/**
 * Whether the store holds the text of the field in another spelling, which is not in force: saving it as it is shown
 * changes that. Nothing else keeps a text that is shown out of force without a variable.
 */
function isRespelled({ stored, lockedBy }: SettingRow): boolean {
  return stored !== null && stored.held !== null && !stored.inForce && lockedBy === null;
}

function rowOf(answer: SettingsAnswer, name: string): SettingRow | undefined {
  return answer.settings.find((setting) => setting.name === name);
}

/**
 * Whether `held` is what the server stores for `typed`: without the space around it, and a number, a choice and an
 * address in one form.
 */
function isStoredAs(row: SettingRow | undefined, typed: string, held: string): boolean {
  const text = typed.trim();
  if (text === held) return true;
  switch (row?.control?.kind) {
    case "number":
      return /^\d+$/.test(text) && String(Number(text)) === held;
    case "choice":
      return text.toLowerCase() === held;
    case "address": {
      const url = httpAddress(text);
      return url !== null && withoutTrailingSlashes(url.href) === held;
    }
    default:
      return false;
  }
}

function withoutNames(texts: SettingTexts, names: readonly string[]): SettingTexts {
  return Object.fromEntries(Object.entries(texts).filter(([name]) => !names.includes(name)));
}

/** What one save changes, and what a test of the AI model before it takes. */
export interface CardChange {
  readonly set: SettingTexts;
  readonly unset: readonly string[];
  /** With a typed key: whom the card shows it is for. */
  readonly keyFor?: ShownKeyPlace;
}

/**
 * What a save sends for the settings in `rows`: what was typed, what is shown in place of a stored text in another
 * spelling, and the name of each emptied field, whose stored value goes. A secret goes by its own button alone, since its
 * field is always empty, and nothing is sent for a setting behind a variable. A typed key goes with whom it is for.
 */
export function changesOf(typed: SettingTexts, rows: readonly SettingRow[]): CardChange {
  const set: Record<string, string> = {};
  const unset: string[] = [];
  for (const row of rows) {
    const { name, lockedBy, stored, secret } = row;
    const text = typed[name] ?? (isRespelled(row) ? savedText(row) : undefined);
    if (text === undefined || lockedBy !== null) continue;
    if (text.trim() !== "") set[name] = text;
    else if (stored !== null && !secret) unset.push(name);
  }
  return Object.hasOwn(set, MODEL_KEY) ? { set, unset, keyFor: shownDestination(typed, rows) } : { set, unset };
}

/**
 * What is still to be saved over `answer`: without what it holds, and without `done`, the texts a change carried out. An
 * answer that does not say what is in force holds only the values of this Studio's memory.
 */
function unsavedDrafts(typed: SettingTexts, answer: SettingsAnswer, done: SettingTexts = {}): SettingTexts {
  return Object.fromEntries(
    Object.entries(typed).filter(([name, text]) => {
      if (done[name] === text) return false;
      const row = rowOf(answer, name);
      const saved = comparedText(row);
      const isHeld = saysWhatIsInForce(answer) || row?.stored?.inForce === true;
      return !isHeld || saved === null || !isStoredAs(row, text, saved);
    }),
  );
}

/** The secrets among the names of `texts`: no answer shows what is stored for one. */
function secretsIn(answer: SettingsAnswer, texts: SettingTexts = {}): string[] {
  return Object.keys(texts).filter((name) => rowOf(answer, name)?.secret === true);
}

/**
 * Whether the stored settings in `answer` are in force and as `change` wants them; null where only a secret is left to
 * tell. Over a record that is replaced as a whole a secret may also be gone or have stayed.
 */
function holds(answer: SettingsAnswer, { set = {}, unset = [], startOver = false }: Change): boolean | null {
  const stored = answer.settings.filter((row) => row.stored !== null);
  const secrets = secretsIn(answer, set);
  const isAsSent =
    isInForce(answer) &&
    Object.entries(set).every(([name, text]) => {
      if (secrets.includes(name)) return true;
      const row = rowOf(answer, name);
      const held = row?.stored?.held ?? null;
      return row !== undefined && held !== null && !isRespelled(row) && isStoredAs(row, text, held);
    }) &&
    !stored.some(({ name, secret }) => unset.includes(name) || (startOver && !secret && !Object.hasOwn(set, name)));
  return isAsSent && secrets.length > 0 ? null : isAsSent;
}

/** The secrets that were stored before and are not any more, by label, without those the change named. */
function secretsGone(before: SettingsAnswer, after: SettingsAnswer, { unset = [] }: Change): string[] {
  return before.settings
    .filter(({ name, secret, stored }) => secret && stored !== null && !unset.includes(name))
    .filter(({ name }) => rowOf(after, name)?.stored === null)
    .map(({ label }) => label);
}

/** Whether `answer` shows a record in force that was read just now, and not one from the memory of the server. */
export function isInForce({ record }: SettingsAnswer): boolean {
  return (record.state === "applied" || record.state === "empty") && record.sentence === null;
}

/** `parts` one after the other. An answer from before the routes of the settings can lack its full stop, and gets it. */
export function sentences(...parts: (string | false)[]): string {
  return parts
    .filter((part) => part !== false)
    .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
    .join(" ");
}

/** What a refusal over another version than the store's comes to, once that one was read. */
function conflictSentence({ record }: SettingsAnswer, typed: boolean, isHeld: boolean, isLeft: boolean): string {
  const meanwhile = typed ? "while you were typing." : "while this page was open.";
  const what =
    record.by === null
      ? `The stored settings changed ${meanwhile}`
      : `Version ${record.version} was saved by ${record.by} ${meanwhile}`;
  if (typed && isHeld) return `${what} It holds what you typed.`;
  return typed && isLeft
    ? `${what} Your text is still here: check it and save again.`
    : `${what} Check the values and try again.`;
}

/** Sends a request that is answered with the settings; `path` is another one where the change is no save. */
export async function requestSettings(
  init?: RequestInit,
  path = "/api/admin/settings",
): Promise<ScreenRead<SettingsAnswer>> {
  try {
    const read = await readScreenAnswer<Partial<SettingsAnswer>>(await appFetch(path, init));
    if (!read.ok) return read;
    const { settings, record } = read.body;
    if (!Array.isArray(settings) || typeof record !== "object" || record === null) {
      return { ok: false, failure: unexpected(read.status) };
    }
    return { ...read, body: read.body as SettingsAnswer };
  } catch (error) {
    return { ok: false, failure: unreachable(error) };
  }
}

/**
 * A sentence for each problem with no place of its own beside the change to `names`: its setting has no field in their
 * cards, or no row in the panel where the change is a decision about the whole record.
 */
function problemsElsewhere(answer: SettingsAnswer, problems: SettingTexts, names: readonly string[]): string[] {
  const cards = new Set(names.map((name) => rowOf(answer, name)?.group));
  return Object.entries(problems).flatMap(([name, problem]) => {
    const row = rowOf(answer, name);
    const isShown = names.length === 0 ? !!row?.stored : !!row?.control && cards.has(row.group);
    return isShown ? [] : [`${row?.label ?? name}: ${problem}`];
  });
}

/** Whether `notice` was about what was typed for one of `changed`, and nothing it was about is `left`. */
function isOver({ next, names }: SettingsNotice, changed: readonly string[], left: SettingTexts): boolean {
  if (next === "sign-in") return Object.keys(left).length === 0;
  return (
    next === null && names.some((name) => changed.includes(name)) && !names.some((name) => Object.hasOwn(left, name))
  );
}

const ENDED = "Your session has ended.";

/** What a save that got no answer comes to, once a version other than its own is found in force. */
function overtakenSentence({ record }: SettingsAnswer, isTypedChange: boolean): string {
  const by = record.by === null ? "" : `, saved by ${record.by},`;
  const next = isTypedChange ? "save again if yours is missing" : "try again if your change is missing";
  return `The save was not confirmed. Version ${record.version}${by} is in force now: check the values, then ${next}.`;
}

/** The same for a save with a key, which nobody can look up. */
function unknownKeySentence({ record }: SettingsAnswer, isLeft: boolean): string {
  const by = record.by === null ? "" : `, saved by ${record.by},`;
  return `The save was not confirmed. Version ${record.version}${by} is in force now, and Studio cannot tell whether it holds the key you typed. Check who saved it and the values, then ${isLeft ? "save the key again" : "type the key again and save it"} to be sure.`;
}

/**
 * The settings of the server for Admin, Settings (GET and POST /api/admin/settings), and the texts typed on the page.
 *
 * One request runs at a time. What was typed goes only once an answer shows that Studio holds it: every refusal, and
 * every request without an answer, leaves it in place, and a save nobody confirmed is looked up. It outlives the section
 * (components/admin/settings/SettingsDrafts.tsx), and so does a request that runs when the section is left.
 */
export function useAdminSettings() {
  const {
    drafts,
    latest,
    change: changeDrafts,
    answered,
    lastInForce,
    keepAnswer,
    isKeyTakenOut,
    tellKeyTakenOut,
    hold,
    held,
    listen,
  } = useSettingsDrafts();
  const [view, setView] = useState<AdminSettingsView>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [problems, setProblems] = useState<SettingTexts>({});
  const [notice, setNotice] = useState<SettingsNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const unsettled = useRef<Unsettled | null>(null);

  const hasDrafts = useCallback(() => Object.keys(latest()).length > 0, [latest]);

  /**
   * Every answer the page shows passes through here. It lets go of the texts that `answer` holds and of `done`, those a
   * change carried out, and of a typed key that would now go to another provider or address. That is judged by all the
   * texts, because an address goes in the same step in which `answer` turns out to hold it. An answer that does not say
   * what is in force decides nothing about the key; the next one that does is compared with the last one that did.
   */
  const settle = useCallback(
    (answer: SettingsAnswer, done?: SettingTexts) => {
      const before = lastInForce();
      keepAnswer(answer);
      const typed = latest();
      const isKeyDone = done !== undefined && done[MODEL_KEY] === typed[MODEL_KEY];
      const isLeft = before === null || isKeyDone || !saysWhatIsInForce(answer);
      const left = isLeft ? typed : withoutKeyForAnother(typed, before.settings, answer.settings);
      if (left !== typed) tellKeyTakenOut(true);
      changeDrafts(() => unsavedDrafts(left, answer, done));
    },
    [lastInForce, keepAnswer, latest, tellKeyTakenOut, changeDrafts],
  );

  useEffect(() => {
    let ignore = false;
    void (async () => {
      // The save of an earlier visit decides about its text before the settings are read.
      const earlier = held();
      if (earlier !== null) await earlier;
      const read = await requestSettings();
      if (ignore) return;
      if (read.ok) {
        settle(read.body);
        setNotice(null);
        return setView({ kind: "ready", answer: read.body });
      }
      if (read.failure.status !== 401 || !hasDrafts()) {
        return setView({ kind: "failed", sentence: sentences(read.failure.sentence), next: null });
      }
      const sentence = `${ENDED} What you typed is still here: sign in again in a new tab, then come back.`;
      setView({ kind: "failed", sentence, next: "sign-in" });
    })();
    return () => {
      ignore = true;
    };
  }, [reload, settle, hasDrafts, held]);

  /** Says that no session is left, on the settings in `names`. */
  const sayEnded = useCallback(
    (names: readonly string[]) => {
      const sentence = sentences(
        ENDED,
        hasDrafts() && "Your text is still here: sign in again in a new tab, then come back and save it.",
      );
      setNotice({ kind: "failed", sentence, next: "sign-in", names });
    },
    [hasDrafts],
  );
  useEffect(() => listen(() => sayEnded(Object.keys(latest()))), [listen, sayEnded, latest]);

  function refresh() {
    setView({ kind: "loading" });
    setReload((value) => value + 1);
  }

  /** Shows `answer`, and lets go of what it holds and of `done`. */
  function show(answer: SettingsAnswer, done?: SettingTexts, keepsProblems = false) {
    setView({ kind: "ready", answer });
    if (!keepsProblems) setProblems({});
    settle(answer, done);
  }

  /**
   * Shows what another request of the page read. Over the same version, what is wrong with a typed text and the notice
   * stay true. Over another one only the word of a save that is still to be looked up does.
   */
  function showRead(answer: SettingsAnswer) {
    const isSame = answer.record.version === answered()?.record.version;
    show(answer, undefined, isSame);
    if (!isSame && unsettled.current === null) setNotice(null);
  }

  /** Shows what another change of the page came to. A save from before it, whose outcome nobody told, is over with it. */
  function showCarriedOut(answer: SettingsAnswer) {
    unsettled.current = null;
    showRead(answer);
  }

  function saved(answer: SettingsAnswer, { change, names, texts }: Sent) {
    const before = answered();
    const gone = before === null ? [] : secretsGone(before, answer, change);
    tellKeyTakenOut(false);
    show(answer, texts);
    const sentence = sentences(
      `Saved. Version ${answer.record.version} is in force.`,
      gone.length > 0 && `Removed with it: ${gone.join(", ")}.`,
    );
    setNotice({ kind: "saved", sentence, next: null, names, before });
  }

  /** Reads the settings after a save that was refused or not confirmed, and says what became of it. */
  async function lookUp(open: Unsettled) {
    const { change, names, base, failure, isTyped } = open;
    const say = (kind: SettingsNotice["kind"], sentence: string, next: SettingsNotice["next"] = null) =>
      setNotice({ kind, sentence, next, names });
    const refusal = () => sentences(failure.sentence, hasDrafts() && "Your text is still here.");
    const again = () => (isTyped && hasDrafts() ? "Your text is still here: save it again." : "Try again.");

    const read = await requestSettings();
    if (!read.ok) {
      unsettled.current = open;
      return read.failure.status === 401 ? sayEnded(names) : say("failed", refusal(), "read-again");
    }
    const answer = read.body;
    const { version } = answer.record;
    const isHeld = holds(answer, change);
    const isStoreSilent = failure.reason === "settings-store-unavailable";
    const isRefused = failure.nothingSaved === true || (failure.reason !== null && !isStoreSilent);
    // The server named the version it saved, so a key that version holds is the one that was sent.
    if (!isRefused && (isHeld ?? failure.version === version)) return saved(answer, open);
    show(answer);
    const isLeft = Object.keys(change.set ?? {}).some((name) => latest()[name] !== undefined);
    if (!isInForce(answer)) {
      if (isRefused && !isStoreSilent) return say("failed", refusal());
      unsettled.current = open;
      return say("failed", refusal(), "read-again");
    }
    // Over the same version nobody saved, and the server says what else is not as the page showed it.
    if (failure.reason === "settings-conflict" && version === base) return say("conflict", refusal());
    if (failure.reason === "settings-conflict" || (isRefused && isStoreSilent && version !== base)) {
      return say("conflict", conflictSentence(answer, isTyped, isHeld === true, isLeft));
    }
    if (isRefused) {
      const sentence = `Nothing was saved, and the settings store answers again. ${again()}`;
      return say("failed", isStoreSilent ? sentence : refusal());
    }
    if (version !== base) {
      const hasKey = secretsIn(answer, change.set).length > 0;
      return say(
        "conflict",
        hasKey ? unknownKeySentence(answer, latest()[MODEL_KEY] !== undefined) : overtakenSentence(answer, isTyped),
      );
    }
    const still = version === 0 ? "nothing is saved yet" : `version ${version} is still in force`;
    say("failed", `The save was not confirmed, and ${still}. ${again()}`);
  }

  /**
   * Takes in what a refusal of a change to `names` says about the page, whichever request met it: that no session is
   * left, that the sign-in is too old, and what is wrong at which field. Answers the sentence for the place the request
   * was made from, null where the page says it already.
   */
  function takeRefusal({ status, reason, sentence, problems: found = {} }: ScreenFailure, names: readonly string[]) {
    if (status === 401) {
      sayEnded(names);
      return null;
    }
    if (reason === "settings-sign-in-again") {
      setView((now) => (now.kind === "ready" ? { ...now, answer: { ...now.answer, signedInRecently: false } } : now));
    }
    const shown = answered();
    if (reason !== "settings-invalid" || shown === null) return sentence;
    setProblems((texts) => ({ ...withoutNames(texts, names), ...found }));
    return sentences(sentence, ...problemsElsewhere(shown, found, names));
  }

  async function send(sent: Sent) {
    const { change, names, base } = sent;
    const read = await requestSettings({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseVersion: base, ...change } satisfies SettingsSave),
    });
    if (read.ok) return saved(read.body, sent);
    const { failure } = read;
    // The notice of an earlier refusal went when this change began, so its marks go too, on any card.
    if (failure.reason === "settings-invalid") setProblems({});
    const told = takeRefusal(failure, names);
    if (told === null) return;
    if (failure.reason === "settings-invalid") {
      return setNotice({ kind: "failed", sentence: told, next: null, names, isAboutMarks: true });
    }
    if (failure.status === 429 || failure.status === 403) {
      const sentence = sentences(told, hasDrafts() && "Your text is still here.");
      return setNotice({ kind: "failed", sentence, next: null, names });
    }
    return lookUp({ ...sent, failure });
  }

  /** Runs one request at a time: a second click while one runs does nothing. */
  function alone(work: (ready: Ready) => Promise<void>): Promise<void> {
    if (running.current || view.kind !== "ready") return Promise.resolve();
    running.current = true;
    setSaving(true);
    setNotice(null);
    const run = async () => {
      await work(view);
      running.current = false;
      setSaving(false);
      // A text put back to the saved one while the request ran was kept until its answer.
      const answer = answered();
      if (answer !== null) changeDrafts((typed) => unsavedDrafts(typed, answer));
    };
    const request = run();
    hold(request);
    return request;
  }

  /**
   * Reads the settings again behind the page, and answers whether it shows them. `from` are the settings of the card it
   * was asked on, beside which a failure is told then.
   */
  async function readAgain(from?: readonly string[]): Promise<boolean> {
    const names = from ?? notice?.names ?? [];
    let isShown = false;
    await alone(async () => {
      const open = unsettled.current;
      unsettled.current = null;
      if (open !== null) return lookUp(open);
      const read = await requestSettings();
      if (read.ok) {
        isShown = true;
        return show(read.body);
      }
      if (read.failure.status === 401) return sayEnded(names);
      const sentence = sentences("The settings could not be read.", read.failure.sentence);
      setNotice({ kind: "failed", sentence, next: "read-again", names: from ?? [] });
    });
    return isShown;
  }

  function change(what: Change, names: readonly string[], texts: SettingTexts = {}, isTyped = false) {
    return alone((ready) => {
      unsettled.current = null;
      return send({ change: what, names, base: ready.answer.record.version, texts, isTyped });
    });
  }

  /** The texts typed for `names`. */
  function typedFor(names: readonly string[]): SettingTexts {
    return Object.fromEntries(Object.entries(drafts).filter(([name]) => names.includes(name)));
  }

  /**
   * Changes what is typed for `names` in one step, for a card whose fields hang together. `next` is told whether a
   * request runs: a text put back to the saved one stays until its answer then.
   */
  function changeTexts(names: readonly string[], next: (typed: SettingTexts, isRunning: boolean) => SettingTexts) {
    changeDrafts((typed) => next(typed, running.current));
    const marks = withoutNames(problems, names);
    setProblems(marks);
    const left = latest();
    const isLastMark = Object.keys(marks).length === 0;
    setNotice((said) => {
      const isDone = said?.kind === "saved" || (said?.isAboutMarks === true && isLastMark);
      return said === null || isDone || isOver(said, names, left) ? null : said;
    });
  }

  /** Keeps what is typed for a setting. Null takes it back, and so does the text it had, unless a request runs. */
  function setDraft(name: string, text: string | null) {
    const saved = view.kind === "ready" ? comparedText(rowOf(view.answer, name)) : "";
    changeTexts([name], (typed, isRunning) => withText(typed, { name, text, saved, isRunning }));
  }

  /**
   * Saves what the fields of `names` show and the store does not hold. `given` holds the texts the card itself gives,
   * each in place of what was typed for its setting.
   */
  function save(names: readonly string[], given: SettingTexts = {}) {
    if (view.kind !== "ready") return Promise.resolve();
    const rows = view.answer.settings.filter(({ name }) => names.includes(name));
    const what = changesOf({ ...drafts, ...given }, rows);
    const changed = [...Object.keys(what.set), ...what.unset];
    if (changed.length === 0) return Promise.resolve();
    const isTyped = Object.keys(what.set).some((name) => !Object.hasOwn(given, name));
    return change(what, changed, { ...what.set, ...typedFor(changed) }, isTyped);
  }

  /** Removes the stored value of `name`, and what was typed over it. A new secret beside a stored one is another text. */
  function clear(name: string) {
    const isSecret = view.kind === "ready" && rowOf(view.answer, name)?.secret === true;
    return change({ set: {}, unset: [name] }, [name], isSecret ? {} : typedFor([name]));
  }

  /** Replaces a record that is not in force by `set` alone, and removes the secrets in `unset` with it. */
  function startOver(set: SettingTexts, unset: readonly string[] = []) {
    return change({ set, startOver: true, ...(unset.length > 0 && { unset }) }, []);
  }

  /** Says, once the page itself has ended the session, that what was typed is still here. */
  function signedOut() {
    const sentence = "You are signed out. Your text is still here: sign in again in a new tab, then come back.";
    setNotice({ kind: "failed", sentence, next: "sign-in", names: [] });
  }

  return {
    view,
    refresh,
    readAgain,
    drafts,
    setDraft,
    changeTexts,
    isKeyTakenOut,
    tellKeyTakenOut,
    problems,
    notice,
    saving,
    save,
    clear,
    startOver,
    signedOut,
    takeRefusal,
    // For another request of the page (use-going-back.ts, use-environment-copy.ts).
    alone,
    show: showRead,
    showCarriedOut,
    latest: answered,
  };
}

export type AdminSettings = ReturnType<typeof useAdminSettings>;
