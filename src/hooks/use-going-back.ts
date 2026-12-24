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
import { STORE_FAILING } from "@/lib/settings/screen-sentences";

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

/** What was carried out, said where it was asked for while `version` is the newest one and in force. */
export interface WentBack {
  readonly from: AskedFrom;
  readonly version: number;
  readonly sentence: string;
}

const IN_A_NEW_TAB = "Sign in again in a new tab, then come back: this preview stays open.";
const ENDED = { running: null, said: `Your session has ended. ${IN_A_NEW_TAB}`, next: "sign-in" } as const;

type Unread = Pick<ScreenFailure, "status" | "reason" | "sentence">;

const UNAVAILABLE = "settings-store-unavailable";
/** Studio answered from its memory. */
const SILENT: Unread = { status: 200, reason: UNAVAILABLE, sentence: "The settings store did not answer." };
const NO_HISTORY: Unread = { status: 200, reason: null, sentence: "The history could not be read this time." };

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

const CHECK_AND_TRY = "Check the changes and try again.";

/** Whether `answer` tells what the store holds now, and not what the server remembers while the store is silent. */
function isFromStore({ record }: SettingsAnswer): boolean {
  return record.state !== "unread" && record.sentence?.includes(STORE_FAILING) !== true;
}

/** Says that the stored settings are others than at the last reading, and by whom where Studio can tell. */
function meanwhileSentence({ record }: SettingsAnswer, isNewer: boolean, wasShown: boolean): string {
  const what =
    record.by === null || !isNewer
      ? "The stored settings changed meanwhile."
      : `Version ${record.version} was saved by ${record.by} meanwhile.`;
  return `${what} Check the changes${wasShown ? " again" : ""}.`;
}

/** Whether `history` holds the version that going back as in `sent` writes: the store takes it only after its base. */
function isCarriedOut(history: SettingsAnswer["history"], sent: RevertPreview): boolean {
  return history?.some((line) => line.version === sent.base + 1 && line.wentBackTo === sent.version) ?? false;
}

/** Names the saved key as gone, as a save does, and where to type it again unless one is there already. */
function keyGoneSentences({ settings }: SettingsAnswer): string[] {
  return settings
    .filter(({ group, secret }) => group === "ai" && secret)
    .map(({ label, stored, lockedBy }) => {
      const isMissing = stored === null && lockedBy === null;
      return `Removed with it: ${label}.${isMissing ? " Type it again under AI model." : ""}`;
    });
}

function carriedOutSentence(answer: SettingsAnswer, { base, version, key }: RevertPreview): string {
  const own = base + 1;
  const newest = answer.record.version;
  const what =
    newest === own
      ? `Version ${own} is in force, with the values of version ${version}.`
      : `Version ${own} was saved with the values of version ${version}, and version ${newest} came after it.`;
  return [what, ...(key === "removed" ? keyGoneSentences(answer) : [])].join(" ");
}

/** Whether Studio refused the write, so that it saved nothing. */
function isRefusal({ reason, nothingSaved }: ScreenFailure): boolean {
  return nothingSaved === true || (reason !== null && reason !== UNAVAILABLE);
}

/** What is known of a write while the store cannot be asked about it. */
function knownSentence({ reason, sentence }: ScreenFailure): string {
  // An answer of Studio says itself how far it came.
  return reason === null ? `${sentence} So it is not known whether Studio went back.` : sentence;
}

/** What became of a write that left the version it was sent for the newest one. */
function unchangedSentence(failure: ScreenFailure, version: number): string {
  if (!isRefusal(failure)) {
    return `Going back was not confirmed, and version ${version} is still the newest one. ${CHECK_AND_TRY}`;
  }
  return failure.reason === UNAVAILABLE
    ? `Nothing was saved, and the settings store answers again. ${CHECK_AND_TRY}`
    : failure.sentence;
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
  /** Why the last write was not carried out and the version it was sent for, until the store has told what became of it. */
  const failed = useRef<{ readonly failure: ScreenFailure; readonly base: number } | null>(null);
  /** The preview of a write nobody confirmed: the version it may have written is this person's own. */
  const unsettled = useRef<RevertPreview | null>(null);
  /** Whether the dialog closes because Studio went back. */
  const isDone = useRef(false);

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

  /**
   * Reads what going back to the version of `open` does, and then the settings: a record can be another one under the
   * same number, and the versions tell what became of a write.
   */
  async function look(open: AskedVersion) {
    const mine = ++turn.current;
    const before = edit.latest()?.record;
    const read = await requestPreview(open.version);
    if (mine !== turn.current) return;
    if (!read.ok && read.failure.status === 401) return say(ENDED);
    const settings = await requestSettings();
    if (mine !== turn.current) return;
    if (!settings.ok) return sayUnread(settings.failure);
    const answer = settings.body;
    const { record, history } = answer;
    if (!isFromStore(answer)) {
      edit.show(answer);
      return sayUnread(read.ok ? SILENT : read.failure);
    }

    const own = unsettled.current;
    if (own !== null && record.version !== own.base && history === null) return sayUnread(NO_HISTORY);
    if (own !== null && isCarriedOut(history, own)) {
      if (own.version === open.version) return done(answer, open, own);
      if (!read.ok) return sayUnread(read.failure);
      settled(answer, edit.showCarriedOut);
      return say({ preview: read.body, said: `${carriedOutSentence(answer, own)} Check the changes.` });
    }
    if (!read.ok) return sayUnread(read.failure);

    const { failure, base } = failed.current ?? { failure: null, base: before?.version };
    const isNewer = record.version !== base;
    const isRefusedNow = record.state === "refused" && before?.state !== "refused";
    settled(answer);
    if (isNewer || (isRefusedNow && (failure === null || isRefusal(failure)))) {
      const meanwhile = meanwhileSentence(answer, isNewer, open.preview !== null);
      return say({ preview: read.body, said: failure === null ? meanwhile : `Nothing was saved. ${meanwhile}` });
    }
    say({ preview: read.body, said: failure === null ? null : unchangedSentence(failure, record.version) });
  }

  /**
   * Shows `answer`, which told what became of the last write. While its base is the newest version, one nobody confirmed
   * can still arrive.
   */
  function settled(answer: SettingsAnswer, show = edit.show) {
    show(answer);
    failed.current = null;
    if (unsettled.current?.base !== answer.record.version) unsettled.current = null;
  }

  /** Says why there is no preview, after what is known of a write that was not looked up yet. */
  function sayUnread({ status, reason, sentence }: Unread) {
    if (status === 401) return say(ENDED);
    const failure = failed.current?.failure ?? null;
    const isSaid = failure?.sentence === sentence || (reason === UNAVAILABLE && failure?.reason === reason);
    const said = [failure !== null && knownSentence(failure), !isSaid && sentence].filter(Boolean).join(" ");
    say({ preview: null, said, next: "look-again" });
  }

  function open(version: number, from: AskedFrom) {
    const next = { version, from, preview: null, running: "look", said: null, next: null } as const;
    isDone.current = false;
    failed.current = null;
    setAsked(next);
    void look(next);
  }

  function close() {
    turn.current++;
    setAsked(null);
  }

  /** Reads everything again, also whether the sign-in is recent. */
  function lookAgain() {
    if (asked === null || asked.running !== null) return;
    say({ running: "look" });
    void look(asked);
  }

  function done(answer: SettingsAnswer, { from }: AskedVersion, sent: RevertPreview) {
    settled(answer, edit.showCarriedOut);
    setWentBack({ from, version: answer.record.version, sentence: carriedOutSentence(answer, sent) });
    isDone.current = true;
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
      // The dialog says beside its button what is needed.
      return say({ said: "Nothing was saved.", preview: { ...preview, needsRecentSignIn: true } });
    }
    if (status === 429 || status === 403) return say({ said: sentence });
    // Another version is there now, the end of the key is another one, or nobody knows what became of the write: the
    // preview is no longer what would happen.
    failed.current = { failure, base: preview.base };
    if (!isRefusal(failure)) unsettled.current = preview;
    return look(open);
  }

  /** Goes back as the preview says. A second click while that runs does nothing. */
  function goBack() {
    if (asked === null || asked.preview === null || asked.running !== null) return Promise.resolve();
    const { preview } = asked;
    const { base: baseVersion, version, at, key, mcpLabel } = preview;
    return edit.alone(async () => {
      say({ running: "send" });
      const body = JSON.stringify({ baseVersion, version, at, key, mcpLabel } satisfies SettingsRevert);
      const init = { method: "POST", headers: { "Content-Type": "application/json" }, body };
      const read = await requestSettings(init, PATH);
      return read.ok ? done(read.body, asked, preview) : refused(read.failure, asked, preview);
    });
  }

  /** Says, once the preview itself has ended the session, how to go on. */
  function signedOut() {
    say({ said: `You are signed out. ${IN_A_NEW_TAB}`, next: "sign-in" });
  }

  return { asked, wentBack, isDone: () => isDone.current, open, close, lookAgain, goBack, signedOut };
}

export type GoingBack = ReturnType<typeof useGoingBack>;
