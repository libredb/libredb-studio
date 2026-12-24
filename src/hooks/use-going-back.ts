"use client";

import { useEffect, useRef, useState } from "react";
import {
  readScreenAnswer,
  type ScreenFailure,
  type ScreenRead,
  unexpected,
  unreachable,
} from "@/components/admin/providers/screen-answer";
import { type AdminSettings, requestSettings } from "@/hooks/use-admin-settings";
import { appFetch, onSessionEnded } from "@/lib/config/base-path";
import type { RevertPreview, SettingsAnswer, SettingsRevert } from "@/lib/settings/answer";

const PATH = "/api/admin/settings/revert";

/** Where the preview was asked for: at a line of the history, or in the panel of a record that is not in force. */
export type AskedFrom = "history" | "panel";

/** The version whose preview is open. */
export interface AskedVersion {
  readonly version: number;
  readonly from: AskedFrom;
  /** What going back would do, or null while that is not known. */
  readonly preview: RevertPreview | null;
  /** The request that runs: one for the preview, or the one that goes back. */
  readonly running: "look" | "send" | null;
  /** What became of the last request, and what to do about it. */
  readonly said: string | null;
  readonly next: "look-again" | "sign-in" | null;
}

/** What was carried out, said where it was asked for until another version is saved. */
export interface WentBack {
  readonly from: AskedFrom;
  readonly version: number;
  readonly sentence: string;
}

const IN_A_NEW_TAB = "Sign in again in a new tab, then come back: this preview stays open.";
const ENDED = { running: null, said: `Your session has ended. ${IN_A_NEW_TAB}`, next: "sign-in" } as const;

async function requestPreview(version: number): Promise<ScreenRead<RevertPreview>> {
  try {
    const read = await readScreenAnswer<Partial<RevertPreview>>(await appFetch(`${PATH}?version=${version}`));
    if (!read.ok) return read;
    if (!Array.isArray(read.body.changes)) return { ok: false, failure: unexpected(read.status) };
    return { ...read, body: read.body as RevertPreview };
  } catch (error) {
    return { ok: false, failure: unreachable(error) };
  }
}

/** Says that another version is the newest one now, and by whom where Studio can tell. */
function meanwhileSentence({ record }: SettingsAnswer, wasShown: boolean): string {
  const what =
    record.by === null
      ? "The stored settings changed meanwhile."
      : `Version ${record.version} was saved by ${record.by} meanwhile.`;
  return `${what} Check the changes${wasShown ? " again" : ""}.`;
}

/** Whether `answer` shows that the version of `preview` was gone back to since. */
function isCarriedOut({ record, history }: SettingsAnswer, { base, version }: RevertPreview): boolean {
  const newest = history?.[0];
  return record.state === "applied" && record.version > base && newest?.wentBackTo === version;
}

/**
 * Going back to an earlier version of the stored settings (GET and POST /api/admin/settings/revert): the preview that is
 * open, and the request that carries out what it says.
 *
 * That request is sent once for each click, and only ever for the preview on the screen: whatever kept it from being
 * carried out, the preview is read again and the person decides anew. It is the one request of the page while it runs.
 */
export function useGoingBack(edit: AdminSettings) {
  const [asked, setAsked] = useState<AskedVersion | null>(null);
  const [wentBack, setWentBack] = useState<WentBack | null>(null);
  /** Counts the previews opened, closed and read again, so that a late answer about an earlier one changes nothing. */
  const turn = useRef(0);

  const isOpen = asked !== null;
  useEffect(() => {
    if (!isOpen) return;
    // In place of what the page does, so that the preview is still there after the sign-in.
    return onSessionEnded(() => {
      setAsked((open) => open && { ...open, ...ENDED });
      return true;
    });
  }, [isOpen]);

  function say(change: Partial<AskedVersion>) {
    setAsked((open) => open && { ...open, running: null, said: null, next: null, ...change });
  }

  /** Reads the preview of `version`, and the settings too where another version than the page's is the newest one. */
  async function look(version: number, wasShown: boolean, said: string | null = null) {
    const mine = ++turn.current;
    say({ running: "look" });
    const read = await requestPreview(version);
    if (mine !== turn.current) return;
    if (!read.ok) return sayUnread(read.failure);
    if (read.body.base === edit.latest()?.record.version) return say({ preview: read.body, said });
    const settings = await requestSettings();
    if (mine !== turn.current) return;
    if (!settings.ok) return sayUnread(settings.failure);
    edit.show(settings.body);
    say({ preview: read.body, said: meanwhileSentence(settings.body, wasShown) });
  }

  function sayUnread({ status, sentence }: ScreenFailure) {
    if (status === 401) return say(ENDED);
    say({ preview: null, said: sentence, next: "look-again" });
  }

  function open(version: number, from: AskedFrom) {
    setWentBack(null);
    setAsked({ version, from, preview: null, running: "look", said: null, next: null });
    void look(version, false);
  }

  function close() {
    turn.current++;
    setAsked(null);
  }

  /** Reads the preview again, and the settings, which say whether the sign-in is recent. */
  function lookAgain() {
    if (asked === null || asked.running !== null) return;
    void edit.readAgain();
    void look(asked.version, asked.preview !== null);
  }

  function done(answer: SettingsAnswer, { version, from }: AskedVersion) {
    edit.show(answer);
    const now = answer.record.version;
    setWentBack({ from, version: now, sentence: `Version ${now} is in force, with the values of version ${version}.` });
    close();
  }

  /** Decides what a refusal, or no answer, means for the preview. */
  async function refused(failure: ScreenFailure, open: AskedVersion, preview: RevertPreview) {
    const { status, reason, sentence, problems = {} } = failure;
    if (status === 401) return say(ENDED);
    if (reason === "settings-invalid") return say({ said: sentence, preview: { ...preview, problems } });
    if (reason === "settings-sign-in-again") {
      const answer = edit.latest();
      if (answer !== null) edit.show({ ...answer, signedInRecently: false });
      return say({ said: sentence, preview: { ...preview, needsRecentSignIn: true } });
    }
    if (status === 429 || status === 403) return say({ said: sentence });
    // Another version is there now, or the end of the key is another one: the preview is no longer what would happen.
    if (reason !== null && reason !== "settings-store-unavailable") return look(open.version, true, sentence);

    const read = await requestSettings();
    const isCertain = failure.nothingSaved === true;
    if (!read.ok) {
      if (read.failure.status === 401) return say(ENDED);
      // An answer of Studio says itself how far it came.
      const said = reason === null ? `${sentence} So it is not known whether Studio went back.` : sentence;
      return say({ said, next: "look-again" });
    }
    if (!isCertain && isCarriedOut(read.body, preview)) return done(read.body, open);
    const what = isCertain
      ? "Nothing was saved, and the settings store answers again."
      : `Going back was not confirmed, and version ${preview.base} is still the newest one.`;
    return look(open.version, true, `${what} Check the changes and try again.`);
  }

  /** Goes back as the preview says. A second click while that runs does nothing. */
  function goBack() {
    if (asked === null || asked.preview === null || asked.running !== null) return Promise.resolve();
    const { preview } = asked;
    const { base: baseVersion, version, at, key } = preview;
    return edit.alone(async () => {
      say({ running: "send" });
      const body = JSON.stringify({ baseVersion, version, at, key } satisfies SettingsRevert);
      const init = { method: "POST", headers: { "Content-Type": "application/json" }, body };
      const read = await requestSettings(init, PATH);
      return read.ok ? done(read.body, asked) : refused(read.failure, asked, preview);
    });
  }

  /** Says, once the preview itself has ended the session, how to go on. */
  function signedOut() {
    say({ said: `You are signed out. ${IN_A_NEW_TAB}`, next: "sign-in" });
  }

  return { asked, wentBack, open, close, lookAgain, goBack, signedOut };
}

export type GoingBack = ReturnType<typeof useGoingBack>;
