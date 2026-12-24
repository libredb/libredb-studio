import { useEffect, useRef, useState } from "react";
import type { ScreenFailure } from "@/components/admin/providers/screen-answer";
import { type CopyRow, copyRows, KEY, placesBehindTheKey } from "@/components/admin/settings/copy-choices";
import { type AdminSettings, requestSettings } from "@/hooks/use-admin-settings";
import { onSessionEnded } from "@/lib/config/base-path";
import type { SettingGroup, SettingsAnswer, SettingsCopy } from "@/lib/settings/answer";

const PATH = "/api/admin/settings/copy";

/** A copy as it was sent. */
interface SentCopy {
  readonly names: readonly string[];
  /** The version it was made on. */
  readonly base: number;
  readonly failure: ScreenFailure;
}

/** The copy that is being chosen. */
export interface OpenCopy {
  /** The card it was opened from, or null for every setting. */
  readonly group: SettingGroup | null;
  /** What there is to copy, as last known: it stays while the store does not say what it holds. */
  readonly rows: readonly CopyRow[];
  /** The version `rows` were made on. A copy names it, so that the store refuses one whose list is no longer true. */
  readonly base: number;
  readonly takenOut: ReadonlySet<string>;
  /** The saved provider and address behind the key's variable, as last known. */
  readonly behindTheKey: readonly string[];
  readonly running: "look" | "send" | null;
  /** What became of the last request, and what to do about it. */
  readonly said: string | null;
  readonly next: "look-again" | "sign-in" | null;
  /** A copy whose outcome is not known, until the settings are read again. */
  readonly unsettled: SentCopy | null;
}

const IN_A_NEW_TAB = "Sign in again in a new tab, then come back: this list and your choices stay open.";
const ENDED = { running: null, said: `Your session has ended. ${IN_A_NEW_TAB}`, next: "sign-in" } as const;

/** Whether `answer` says what the store holds now, and not what the server remembers of it. */
function isKnown({ record }: SettingsAnswer): boolean {
  return (record.state === "applied" || record.state === "empty") && record.sentence === null;
}

function rowsFor(group: SettingGroup | null, answer: SettingsAnswer): CopyRow[] {
  return copyRows(answer.settings).filter((row) => group === null || row.group === group);
}

const behindTheKey = ({ settings }: SettingsAnswer): string[] => placesBehindTheKey(settings).map(({ name }) => name);

/** What the choice is over the settings in `answer`. */
function renewed(now: OpenCopy, answer: SettingsAnswer): OpenCopy {
  const behind = behindTheKey(answer);
  // The key would remove what is saved for later, so only a person who sees that puts it in.
  const isNew = behind.some((name) => !now.behindTheKey.includes(name));
  const takenOut = isNew ? new Set([...now.takenOut, KEY]) : now.takenOut;
  return { ...now, rows: rowsFor(now.group, answer), base: answer.record.version, takenOut, behindTheKey: behind };
}

/** Whether Studio holds what `sent` was to copy. */
function isCarriedOut({ record, settings }: SettingsAnswer, { names, base }: SentCopy): boolean {
  const isHeld = (name: string) => settings.find((row) => row.name === name)?.copy?.stored === "same";
  return record.version > base && names.every(isHeld);
}

function meanwhile({ record }: SettingsAnswer): string {
  const what =
    record.by === null
      ? "the stored settings changed meanwhile"
      : `version ${record.version} was saved by ${record.by} meanwhile`;
  return `${what}. Check the values and copy again.`;
}

/** What a copy that was not carried out comes to, once the store has said what it holds. */
function outcome(answer: SettingsAnswer, { base, failure }: SentCopy): string {
  if (failure.reason === "settings-conflict") return `Nothing was copied: ${meanwhile(answer)}`;
  if (failure.nothingSaved) return "Nothing was copied, and the settings store answers again. Copy again.";
  const { version } = answer.record;
  return `The copy was not confirmed, and ${version === base ? `version ${version} is still the newest one. Copy again.` : meanwhile(answer)}`;
}

function sentences(...parts: readonly (string | false)[]): string {
  return parts.filter((part) => part !== false).join(" ");
}

/**
 * Copying settings from the environment into the store (POST /api/admin/settings/copy): the choice that is open, and
 * the request that carries it out. It is the one request of the page while it runs.
 *
 * The choice stays open with everything in it until an answer shows that Studio holds what was chosen, and a copy nobody
 * confirmed is looked up. `linesId` is the heading that gets the keyboard once a copy is carried out, and `keepFocus`
 * the one of the page (`useKeptFocus`).
 */
export function useEnvironmentCopy(
  edit: AdminSettings,
  linesId: string,
  keepFocus: (...ids: readonly string[]) => void,
) {
  const [open, setOpen] = useState<OpenCopy | null>(null);
  /** The version the last copy made, which is said until another one is the newest. */
  const [copied, setCopied] = useState<number | null>(null);
  const focusAfter = useRef<readonly string[]>([]);

  const isOpen = open !== null;
  useEffect(() => {
    if (!isOpen) return;
    // In place of what the page does, so that the choice is still there after the sign-in.
    return onSessionEnded(() => {
      setOpen((now) => now && { ...now, ...ENDED });
      return true;
    });
  }, [isOpen]);

  function say(change: Partial<OpenCopy>) {
    setOpen((now) => now && { ...now, running: null, said: null, next: null, ...change });
  }

  function done(answer: SettingsAnswer) {
    edit.show(answer);
    focusAfter.current = [linesId, ...focusAfter.current];
    setCopied(answer.record.version);
    setOpen(null);
  }

  /** Reads the settings, after `sent` or for their own sake, and says what they show of it. */
  async function look(sent: SentCopy | null) {
    const read = await requestSettings();
    const isCertain = sent !== null && (sent.failure.nothingSaved === true || !isUnconfirmed(sent.failure));
    const unsettled = isCertain ? null : sent;
    if (!read.ok) {
      if (read.failure.status === 401) return say({ ...ENDED, unsettled });
      const said =
        sent === null
          ? `The settings could not be read. ${read.failure.sentence}`
          : // An answer of Studio says itself how far it came.
            sentences(
              sent.failure.sentence,
              sent.failure.reason === null && "So it is not known whether the values were copied.",
            );
      return say({ said, next: "look-again", unsettled });
    }
    const answer = read.body;
    if (unsettled !== null && isCarriedOut(answer, unsettled)) return done(answer);
    edit.show(answer);
    if (!isKnown(answer)) {
      return say({ said: sent?.failure.sentence ?? answer.record.sentence, next: "look-again", unsettled });
    }
    setOpen((now) => now && renewed(now, answer));
    if (sent === null) return say({ unsettled: null });
    const isOutcome = isUnconfirmed(sent.failure) || sent.failure.reason === "settings-conflict";
    say({ said: isOutcome ? outcome(answer, sent) : sent.failure.sentence, unsettled: null });
  }

  /** Reads the settings once the choice is closed over `sent`, and says it where they show that it was carried out. */
  async function settle(sent: SentCopy) {
    // The button that opened the choice goes away where nothing is left to copy.
    keepFocus(...focusAfter.current.slice(0, 1), linesId);
    await edit.readAgain();
    const answer = edit.latest();
    if (answer !== null && isCarriedOut(answer, sent)) setCopied(answer.record.version);
  }

  /** Decides what a refusal, or no answer, means for the choice. */
  function refused(sent: SentCopy) {
    const { status, reason, sentence, problems = {} } = sent.failure;
    if (status === 401) return say(ENDED);
    const answer = edit.latest();
    if (reason === "settings-invalid") {
      const labelOf = (name: string) => answer?.settings.find((row) => row.name === name)?.label ?? name;
      const each = Object.entries(problems).map(([name, problem]) => `${labelOf(name)}: ${problem}`);
      return say({ said: sentences(sentence, ...each), next: "look-again" });
    }
    if (reason === "settings-sign-in-again" && answer !== null) edit.show({ ...answer, signedInRecently: false });
    if (status === 403 || status === 429) return say({ said: sentence });
    return look(sent);
  }

  return {
    open,
    copied,
    /** Opens the choice for the settings of `group`; `opener` is the id of the button, `heading` one that stays. */
    start(group: SettingGroup | null, opener: string, heading: string) {
      const answer = edit.latest();
      if (answer === null) return;
      focusAfter.current = [opener, heading];
      setCopied(null);
      const nothing = { rows: [], base: 0, takenOut: new Set<string>(), behindTheKey: [] };
      setOpen(renewed({ group, ...nothing, running: null, said: null, next: null, unsettled: null }, answer));
    },
    close() {
      setOpen(null);
      if (open?.unsettled) void settle(open.unsettled);
    },
    /** The ids that get the keyboard once the choice is closed, the first one that is there. */
    focusAfter: () => focusAfter.current,
    /** Takes the setting out of the copy, or puts it back. */
    toggle(name: string) {
      setOpen((now) => {
        if (now === null) return now;
        const takenOut = new Set(now.takenOut);
        if (!takenOut.delete(name)) takenOut.add(name);
        return { ...now, takenOut };
      });
    },
    lookAgain(): Promise<void> {
      if (open === null) return Promise.resolve();
      const { unsettled } = open;
      return edit.alone(async () => {
        setOpen((now) => now && { ...now, running: "look" });
        await look(unsettled);
      });
    },
    copy(names: readonly string[]) {
      if (open === null) return;
      const { base } = open;
      void edit.alone(async () => {
        say({ running: "send", unsettled: null });
        const body = JSON.stringify({ baseVersion: base, names } satisfies SettingsCopy);
        const init = { method: "POST", headers: { "Content-Type": "application/json" }, body };
        const read = await requestSettings(init, PATH);
        return read.ok ? done(read.body) : refused({ names, base, failure: read.failure });
      });
    },
    /** Says, once the choice itself has ended the session, how to go on. */
    signedOut: () => say({ said: `You are signed out. ${IN_A_NEW_TAB}`, next: "sign-in" }),
  };
}

/** Whether the request may have been carried out all the same, or only the store kept it from that. */
function isUnconfirmed({ reason }: ScreenFailure): boolean {
  return reason === null || reason === "settings-store-unavailable";
}

export type EnvironmentCopying = ReturnType<typeof useEnvironmentCopy>;
