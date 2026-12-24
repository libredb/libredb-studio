/**
 * The service that holds the stored settings of this process: it reads the newest record of the server store, checks it,
 * keeps it in memory for the readers (./values.ts) and writes the next one.
 *
 * - Nothing polls. A check runs when work begins (`upToDate`), at most one every 5 seconds, and one at a time, so that an
 *   answer from before a save never arrives after the save was read.
 * - A caller waits at most 2 seconds, and not at all while the store is failing. The values read last stay in force.
 * - A record is in force when this server's key signed it and it is later than the one held here. Any other is refused:
 *   what is held stays, and a process that holds nothing answers `unknown` for every stored setting.
 *
 * The boot installs one service for the process on `globalThis` (`startStoredSettings`), and Next.js bundles the boot
 * apart from the routes, so a class of this module is not the class a route compares with. What crosses the service is
 * therefore plain data, never an error class: see `WriteOutcome`.
 */
import { logger } from "@/lib/logger";
import { getStorageProvider } from "@/lib/storage/factory";
import { documentIsGenuine, signDocument } from "@/lib/storage/settings-record";
import { versionAfter } from "@/lib/storage/settings-row";
import {
  SettingsConflict,
  type SettingsStore,
  type SettingsVersionRow,
  type StoredSettings,
} from "@/lib/storage/types";
import { acceptedText } from "./accepted";
import { readDocument, type SettingsDocument, shownValues } from "./document";
import { type SettingReading, STORED_SETTINGS_KEY, type StoredSettingsReader } from "./values";

/** What a version was saved for. */
export type SettingsAction = "save" | "revert" | "copy" | "start-over" | "discard";

/**
 * Why the newest record is not in force:
 * - `changed`: this server's key did not sign it as it stands, or it signed no record of this number;
 * - `deleted`: the store holds an earlier version than this process, or none;
 * - `older`: a record that is not later than the one this process holds stands under its number or a higher one;
 * - `newer`: a newer Studio wrote it in a form this one cannot read.
 */
export type RefusedReason = "changed" | "deleted" | "older" | "newer";

/** The record in force. */
export interface HeldSettings {
  /** 0 for a store that has never held a version. */
  readonly version: number;
  readonly at: string | null;
  readonly by: string | null;
  readonly values: Readonly<Record<string, string>>;
  /** The name of each stored secret, with the SHA-256 of its sealed text. */
  readonly secrets: Readonly<Record<string, string>>;
}

export interface RefusedSettings {
  readonly reason: RefusedReason;
  /** The refused record when Studio did sign it, and can read it. */
  readonly genuine: SettingsDocument | null;
  /** The names and texts it holds, for display only; null when there are none to read. */
  readonly shown: Readonly<Record<string, string>> | null;
}

export interface SettingsSnapshot {
  /** Null until a record in force or an empty store was read. */
  readonly held: HeldSettings | null;
  /** The highest version at the last good read, 0 for none. */
  readonly storeVersion: number;
  readonly refused: RefusedSettings | null;
  /** Every row of `settings_secrets` at the last good read, by name, whether a record names it or not. Never to be logged. */
  readonly sealed: Readonly<Record<string, string>>;
  /** Whether the last check failed, or has run for longer than a caller waits. */
  readonly failing: boolean;
}

export interface SettingsChange {
  /** The version the change was made on, which has to be the highest one still. */
  readonly base: number;
  readonly by: string;
  readonly action: SettingsAction;
  readonly changed: readonly string[];
  /** The complete values and digests of the new version. */
  readonly values: Readonly<Record<string, string>>;
  readonly secrets: Readonly<Record<string, string>>;
  /** The sealed texts to insert or replace, by name, and the names whose sealed text goes. */
  readonly seal: Readonly<Record<string, string>>;
  readonly remove: readonly string[];
}

export type WriteOutcome =
  /**
   * Written. `inForce` is false when this process did not read it back: the store did not answer, or it holds something
   * else in its place.
   */
  | { readonly kind: "saved"; readonly version: number; readonly inForce: boolean }
  /** Nothing was written: the store is at `version`. */
  | { readonly kind: "conflict"; readonly version: number }
  /** The store ended the save with an error, so nobody knows whether it was written. */
  | { readonly kind: "unconfirmed" };

export interface StoredSettingsService extends StoredSettingsReader {
  snapshot(): SettingsSnapshot;
  /** Reads the store afresh; false when it did not answer within the wait, or its answer could not be checked. */
  readNow(): Promise<boolean>;
  /**
   * Writes the version after `change.base`. Throws a RangeError when no version can follow it, and the error of the
   * storage key when it cannot sign the document; nothing was sent then.
   */
  write(change: SettingsChange): Promise<WriteOutcome>;
}

export interface StoredSettingsOptions {
  /** Answers the store; asked at every check, so a store that could not be opened is opened again. */
  readonly open: () => Promise<SettingsStore>;
  /** The wall clock, for the time a version is saved. */
  readonly now?: () => number;
  /** A clock that only runs forward, for the time between checks: a wall clock set back would stop them. */
  readonly elapsed?: () => number;
  /** How long a caller waits at most, in milliseconds. */
  readonly waitMs?: number;
}

const CHECK_EVERY_MS = 5000;
const WAIT_MS = 2000;

const LOG = { route: "stored-settings" } as const;

const REFUSED_BECAUSE: Readonly<Record<RefusedReason, string>> = {
  changed: "the newest record was changed outside Studio, or the encryption key changed",
  deleted: "the newest versions were deleted outside Studio",
  older: "the newest record is not later than the one in force",
  newer: "a newer Studio saved the newest record in a form this version cannot read",
};

/** How a check fails, with the line for it and the one that ends it. */
const FAILURES = {
  unanswered: ["The settings store did not answer", "The settings store answers again"],
  /** The store answered, and the storage key cannot be used. */
  unchecked: ["The stored settings could not be checked", "The stored settings can be checked again"],
} as const;

/** The most characters of an error's text in a log line. */
const REASON_MAX = 300;

const NEVER_SAVED: HeldSettings = Object.freeze({ version: 0, at: null, by: null, values: {}, secrets: {} });

type Judged =
  { readonly held: HeldSettings; readonly refused: null } | { readonly held: null; readonly refused: RefusedSettings };

interface Check {
  /** Whether the store answered. Never rejects. */
  readonly done: Promise<boolean>;
  /** Resolves once the check has run for the whole wait; pending for good when it ended before. */
  readonly late: Promise<void>;
}

const sameRow = (a: SettingsVersionRow | null, b: SettingsVersionRow | null): boolean =>
  a === b ||
  (a !== null && b !== null && a.version === b.version && a.document === b.document && a.signature === b.signature);

/** An error's message, or its code where it has none, as the AggregateError of a host with two addresses. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error).slice(0, REASON_MAX);
  const { code } = error as { code?: unknown };
  return (error.message || (typeof code === "string" ? code : error.name)).slice(0, REASON_MAX);
}

export function createStoredSettings({
  open,
  now = Date.now,
  elapsed = () => performance.now(),
  waitMs = WAIT_MS,
}: StoredSettingsOptions): StoredSettingsService {
  let held: HeldSettings | null = null;
  let heldRow: SettingsVersionRow | null = null;
  /** The newest row at the last good read; undefined before the first. */
  let lastRow: SettingsVersionRow | null | undefined;
  let refused: RefusedSettings | null = null;
  let sealed: Readonly<Record<string, string>> = {};
  let failing = false;
  /** The failure the log speaks of; null when it speaks of none. */
  let logged: keyof typeof FAILURES | null = null;
  let running: Check | null = null;
  /** When the last check began, by `elapsed`; null when the next caller has to read whatever the time. */
  let began: number | null = null;

  function judge(row: SettingsVersionRow | null): Judged {
    const refuse = (reason: RefusedReason, genuine: SettingsDocument | null = null): Judged => ({
      held: null,
      refused: { reason, genuine, shown: row === null || reason === "newer" ? null : shownValues(row.document) },
    });
    if (row === null)
      return held !== null && held.version > 0 ? refuse("deleted") : { held: NEVER_SAVED, refused: null };
    // The record held here, put back after it was changed or deleted.
    if (held !== null && sameRow(row, heldRow)) return { held, refused: null };
    if (!documentIsGenuine(row.document, row.signature)) return refuse("changed");
    const read = readDocument(row.document);
    if (read.kind === "newer") return refuse("newer");
    if (read.kind === "unreadable" || read.document.version !== row.version) return refuse("changed");
    const { version, at, by, values, secrets } = read.document;
    if (held !== null && held.at !== null && Date.parse(at) <= Date.parse(held.at)) {
      return refuse(version < held.version ? "deleted" : "older", read.document);
    }
    return { held: { version, at, by, values, secrets }, refused: null };
  }

  function inForce(): string {
    if (held === null) return "No stored settings are in force.";
    return held.version === 0 ? "The defaults stay in force." : `Version ${held.version} stays in force.`;
  }

  function take(stored: StoredSettings): void {
    const { newest } = stored;
    if (lastRow === undefined || !sameRow(newest, lastRow)) {
      const judged = judge(newest);
      const version = newest?.version ?? 0;
      if (judged.refused !== null) {
        const { reason } = judged.refused;
        const said = `What the settings store holds is not applied: ${REFUSED_BECAUSE[reason]}. ${inForce()}`;
        logger.warn(said, { ...LOG, version, reason });
      } else {
        const none = "The settings store holds no version, so the defaults are in force";
        if (version > 0) logger.info("The stored settings are in force", { ...LOG, version });
        else if (refused === null) logger.info(none, LOG);
        // Rows this process saw are gone.
        else logger.warn(none, LOG);
        held = judged.held;
        heldRow = newest;
      }
      refused = judged.refused;
      lastRow = newest;
    }
    ({ sealed } = stored);
  }

  /** Ends a check that failed. False, as `readStore` answers. */
  function failed(how: keyof typeof FAILURES, error: unknown): false {
    failing = true;
    if (logged !== how) logger.warn(`${FAILURES[how][0]}. ${inForce()}`, { ...LOG, reason: reasonOf(error) });
    logged = how;
    return false;
  }

  async function readStore(): Promise<boolean> {
    let stored: StoredSettings;
    try {
      const store = await open();
      stored = await store.readNewestSettings();
    } catch (error) {
      return failed("unanswered", error);
    }
    try {
      take(stored);
    } catch (error) {
      return failed("unchecked", error);
    }
    if (logged !== null) logger.info(FAILURES[logged][1], LOG);
    logged = null;
    failing = false;
    return true;
  }

  /** Begins a check. Only while none runs. */
  function check(): Check {
    began = elapsed();
    const late = Promise.withResolvers<void>();
    const timer = setTimeout(() => {
      // Callers stop waiting; the log waits for how the check ends.
      failing = true;
      late.resolve();
    }, waitMs);
    const done = readStore().finally(() => {
      clearTimeout(timer);
      running = null;
    });
    running = { done, late: late.promise };
    return running;
  }

  async function upToDate(): Promise<void> {
    if (running === null && began !== null && elapsed() - began < CHECK_EVERY_MS) return;
    const current = running ?? check();
    // A caller begins no wait for a store known not to answer; the check goes on behind it.
    if (failing) return;
    await Promise.race([current.done, current.late]);
  }

  async function readNow(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const givenUp = new Promise<"given up">((resolve) => {
      timer = setTimeout(() => resolve("given up"), waitMs);
    });
    try {
      // What runs already may have been answered before the change this caller asks about.
      if (running !== null && (await Promise.race([running.done, givenUp])) === "given up") return false;
      // Another caller that waited too may have begun the next check, which began after this call as well.
      return (await Promise.race([(running ?? check()).done, givenUp])) === true;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Later than the record held here, whatever this clock says, since a record that is not later is refused. */
  function timeOfSave(): string {
    const after = held === null || held.at === null ? 0 : Date.parse(held.at) + 1;
    return new Date(Math.max(now(), after)).toISOString();
  }

  async function write(change: SettingsChange): Promise<WriteOutcome> {
    const { base, by, action, changed, values, secrets, seal, remove } = change;
    const version = versionAfter(base);
    const written: SettingsDocument = { v: 1, version, at: timeOfSave(), by, action, changed, values, secrets };
    const document = JSON.stringify(written);
    const signature = signDocument(document);
    try {
      const store = await open();
      await store.saveSettings({ base, document, signature, seal, remove });
    } catch (error) {
      if (error instanceof SettingsConflict) return { kind: "conflict", version: error.version };
      began = null;
      logger.warn("The settings store did not confirm a save", { ...LOG, version, reason: reasonOf(error) });
      return { kind: "unconfirmed" };
    }
    const readBack = await readNow();
    const inForce = readBack && refused === null && held !== null && held.version >= version;
    return { kind: "saved", version, inForce };
  }

  return {
    read(name): SettingReading {
      if (held === null) return { from: "unknown", reason: refused === null ? "unread" : "refused" };
      const text = held.values[name];
      if (text === undefined) return { from: "default" };
      return "problem" in acceptedText(name, text) ? { from: "unknown", reason: "invalid" } : { from: "store", text };
    },
    upToDate,
    snapshot: () => ({ held, storeVersion: lastRow?.version ?? 0, refused, sealed, failing }),
    readNow,
    write,
  };
}

const holder = globalThis as { [STORED_SETTINGS_KEY]?: StoredSettingsReader };

/** Makes `service` the one the readers of this process ask, or takes it away. */
export function installStoredSettings(service: StoredSettingsService | null): void {
  if (service === null) delete holder[STORED_SETTINGS_KEY];
  else holder[STORED_SETTINGS_KEY] = service;
}

/** The service of this process; null where the settings are read-only (./screen-guard.ts). */
export function installedStoredSettings(): StoredSettingsService | null {
  // Only installStoredSettings puts a service there; ./values.ts types it as what a reader needs of it.
  return (holder[STORED_SETTINGS_KEY] as StoredSettingsService | undefined) ?? null;
}

/**
 * Installs the service over the server store and begins the first read. Resolves when that read has ended or after 2
 * seconds, and never rejects. Only for a server with a store (./screen-guard.ts).
 */
export function startStoredSettings(): Promise<void> {
  const service = createStoredSettings({ open: async () => (await getStorageProvider()) as SettingsStore });
  installStoredSettings(service);
  return service.upToDate();
}
