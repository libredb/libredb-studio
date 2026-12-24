"use client";

import { useEffect, useRef, useState } from "react";
import {
  readScreenAnswer,
  type ScreenFailure,
  type ScreenRead,
  unreachable,
} from "@/components/admin/providers/screen-answer";
import { appFetch, onSessionEnded } from "@/lib/config/base-path";
import type { SettingRow, SettingsAnswer, SettingsSave } from "@/lib/settings/answer";

export type AdminSettingsView =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly sentence: string }
  | { readonly kind: "ready"; readonly answer: SettingsAnswer };

/** What became of the last request, shown where it was made. */
export interface SettingsNotice {
  readonly kind: "saved" | "failed" | "conflict";
  readonly sentence: string;
  /** What the notice itself offers: to read the settings again, or to sign in without leaving the page. */
  readonly next: "read-again" | "sign-in" | null;
  /** The settings the request was about; none where it was about the whole page. */
  readonly names: readonly string[];
}

type Texts = Readonly<Record<string, string>>;
type Change = Omit<SettingsSave, "baseVersion">;
type Ready = Extract<AdminSettingsView, { kind: "ready" }>;

/** A save whose outcome is not known, until the settings are read again. */
interface Unsettled {
  readonly change: Change;
  readonly names: readonly string[];
  readonly failure: ScreenFailure;
}

/** The text of a setting's field before anybody types: what Studio holds for it, empty where that is nothing. */
export function savedText(setting: SettingRow | undefined): string {
  return setting?.stored?.held ?? "";
}

function rowOf(answer: SettingsAnswer, name: string): SettingRow | undefined {
  return answer.settings.find((setting) => setting.name === name);
}

/** What was typed and is not what `answer` holds. The server leaves out the space around a text. */
function unsavedDrafts(drafts: Texts, answer: SettingsAnswer): Texts {
  return Object.fromEntries(
    Object.entries(drafts).filter(([name, text]) => text.trim() !== savedText(rowOf(answer, name))),
  );
}

/** Whether the stored settings in `answer` are in force and as `change` wants them. */
function holds(answer: SettingsAnswer, { set = {}, unset = [] }: Change): boolean {
  return (
    isInForce(answer) &&
    Object.entries(set).every(([name, text]) => rowOf(answer, name)?.stored?.held === text.trim()) &&
    unset.every((name) => rowOf(answer, name)?.stored === null)
  );
}

/** Whether `answer` shows a record in force that was read just now, and not one from the memory of the server. */
function isInForce({ record }: SettingsAnswer): boolean {
  return (record.state === "applied" || record.state === "empty") && record.sentence === null;
}

/** Whether the change holds something a person typed, which the page then still shows. */
function isTyped({ set = {}, startOver }: Change): boolean {
  return startOver !== true && Object.keys(set).length > 0;
}

function sentences(...parts: (string | false)[]): string {
  return parts.filter((part) => part !== false).join(" ");
}

/** What a refusal over another version than the store's comes to, once that one was read. */
function conflictSentence({ record }: SettingsAnswer, change: Change, isHeld: boolean): string {
  const typed = isTyped(change);
  const meanwhile = typed ? "while you were typing." : "while this page was open.";
  const what =
    record.by === null
      ? `The stored settings changed ${meanwhile}`
      : `Version ${record.version} was saved by ${record.by} ${meanwhile}`;
  if (!typed) return `${what} Check the values and try again.`;
  return isHeld ? `${what} It holds what you typed.` : `${what} Your text is still here: check it and save again.`;
}

async function request(init?: RequestInit): Promise<ScreenRead<SettingsAnswer>> {
  try {
    return await readScreenAnswer<SettingsAnswer>(await appFetch("/api/admin/settings", init));
  } catch (error) {
    return { ok: false, failure: unreachable(error) };
  }
}

/**
 * The settings of the server for Admin, Settings (GET and POST /api/admin/settings), and the texts typed on the page.
 *
 * One request runs at a time. What was typed goes only once an answer shows that Studio holds it: every refusal, and
 * every request without an answer, leaves it in place, and a save nobody confirmed is looked up.
 */
export function useAdminSettings() {
  const [view, setView] = useState<AdminSettingsView>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [drafts, setDrafts] = useState<Texts>({});
  const [problems, setProblems] = useState<Texts>({});
  const [notice, setNotice] = useState<SettingsNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  const unsettled = useRef<Unsettled | null>(null);

  useEffect(() => {
    let ignore = false;
    void request().then((read) => {
      if (ignore) return;
      setView(read.ok ? { kind: "ready", answer: read.body } : { kind: "failed", sentence: read.failure.sentence });
    });
    return () => {
      ignore = true;
    };
  }, [reload]);

  const hasDrafts = Object.keys(drafts).length > 0;
  useEffect(() => {
    if (!hasDrafts) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    // An ended session sends the browser to sign in, which would drop what was typed: the notice says it here instead.
    const stay = onSessionEnded(() => {});
    return () => {
      window.removeEventListener("beforeunload", ask);
      stay();
    };
  }, [hasDrafts]);

  function refresh() {
    setView({ kind: "loading" });
    setReload((value) => value + 1);
  }

  /** Shows `answer`, and forgets what was typed for the settings of a change it carried out. */
  function show(answer: SettingsAnswer, done: readonly string[] = []) {
    setView({ kind: "ready", answer });
    setProblems({});
    setDrafts((typed) => {
      const left = unsavedDrafts(typed, answer);
      return Object.fromEntries(Object.entries(left).filter(([name]) => !done.includes(name)));
    });
  }

  function saved(answer: SettingsAnswer, change: Change, names: readonly string[]) {
    show(answer, change.unset);
    setNotice({ kind: "saved", sentence: `Saved. Version ${answer.record.version} is in force.`, next: null, names });
  }

  function sayEnded(failure: ScreenFailure, names: readonly string[], hasText: boolean) {
    const sentence = sentences(
      failure.sentence,
      hasText && "Your text is still here: sign in in a new tab, then come back and save it.",
    );
    setNotice({ kind: "failed", sentence, next: "sign-in", names });
  }

  /** Reads the settings after a save that was refused or not confirmed, and says what became of it. */
  async function lookUp({ change, names, failure }: Unsettled) {
    const typed = isTyped(change);
    const say = (kind: SettingsNotice["kind"], sentence: string, next: SettingsNotice["next"] = null) =>
      setNotice({ kind, sentence, next, names });
    const refusal = sentences(failure.sentence, typed && "Your text is still here.");

    const read = await request();
    if (!read.ok) {
      if (read.failure.status === 401) return sayEnded(read.failure, names, typed);
      unsettled.current = { change, names, failure };
      return say("failed", refusal, "read-again");
    }
    const answer = read.body;
    const isHeld = holds(answer, change);
    const wasRefused = failure.reason !== null && failure.reason !== "settings-store-unavailable";
    if (!wasRefused && isHeld) return saved(answer, change, names);
    show(answer);
    if (wasRefused) {
      const isConflict = failure.reason === "settings-conflict" && isInForce(answer);
      return isConflict ? say("conflict", conflictSentence(answer, change, isHeld)) : say("failed", refusal);
    }
    if (isInForce(answer)) {
      const next = typed ? "Your text is still here: save it again." : "Try again.";
      return say("failed", `The save was not confirmed, and the stored settings do not hold it. ${next}`);
    }
    unsettled.current = { change, names, failure };
    say("failed", refusal, "read-again");
  }

  async function send({ answer }: Ready, change: Change, names: readonly string[]) {
    const read = await request({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseVersion: answer.record.version, ...change } satisfies SettingsSave),
    });
    if (read.ok) return saved(read.body, change, names);
    const { failure } = read;
    const typed = isTyped(change);
    if (failure.status === 401) return sayEnded(failure, names, typed);
    if (failure.reason === "settings-invalid") {
      setProblems(failure.problems ?? {});
      return setNotice({ kind: "failed", sentence: failure.sentence, next: null, names });
    }
    if (failure.reason === "settings-sign-in-again") {
      setView({ kind: "ready", answer: { ...answer, signedInRecently: false } });
      return setNotice({ kind: "failed", sentence: failure.sentence, next: null, names });
    }
    if (failure.status === 429 || failure.status === 403) {
      const sentence = sentences(failure.sentence, typed && "Your text is still here.");
      return setNotice({ kind: "failed", sentence, next: null, names });
    }
    return lookUp({ change, names, failure });
  }

  /** Runs one request at a time: a second click while one runs does nothing. */
  async function alone(work: (ready: Ready) => Promise<void>) {
    if (running.current || view.kind !== "ready") return;
    running.current = true;
    setSaving(true);
    setNotice(null);
    await work(view);
    running.current = false;
    setSaving(false);
  }

  /** Reads the settings again behind the page. */
  function readAgain() {
    return alone(async () => {
      const open = unsettled.current;
      unsettled.current = null;
      if (open !== null) return lookUp(open);
      const read = await request();
      if (read.ok) return show(read.body);
      if (read.failure.status === 401) return sayEnded(read.failure, [], hasDrafts);
      const sentence = `The settings could not be read. ${read.failure.sentence}`;
      setNotice({ kind: "failed", sentence, next: "read-again", names: [] });
    });
  }

  function change(what: Change, names: readonly string[]) {
    return alone((ready) => {
      unsettled.current = null;
      return send(ready, what, names);
    });
  }

  /** Keeps what is typed for a setting; null, or the text it had, is no change. */
  function setDraft(name: string, text: string | null) {
    const saved = view.kind === "ready" ? savedText(rowOf(view.answer, name)) : "";
    const without = (texts: Texts) => Object.fromEntries(Object.entries(texts).filter(([other]) => other !== name));
    setDrafts((typed) => (text === null || text === saved ? without(typed) : { ...typed, [name]: text }));
    setProblems(without);
    setNotice((said) => (said?.kind === "saved" ? null : said));
  }

  /** Saves what was typed for `names`. */
  function save(names: readonly string[]) {
    const typed = names.filter((name) => drafts[name] !== undefined);
    if (typed.length === 0) return Promise.resolve();
    return change({ set: Object.fromEntries(typed.map((name) => [name, drafts[name] ?? ""])), unset: [] }, typed);
  }

  /** Removes the stored value of `name`. */
  function clear(name: string) {
    return change({ set: {}, unset: [name] }, [name]);
  }

  /** Replaces a record that is not in force by `set` alone. */
  function startOver(set: Texts) {
    return change({ set, startOver: true }, []);
  }

  return { view, refresh, readAgain, drafts, setDraft, problems, notice, saving, save, clear, startOver };
}

export type AdminSettings = ReturnType<typeof useAdminSettings>;
