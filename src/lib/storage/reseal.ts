import { serverEngine } from "@/lib/db/server-catalog";
import { storedFieldClasses } from "@/lib/db/stored-field-classes";
import { RESEALED_STATE, resealConnections, storedList, type UnservedValueShape } from "./connection-secrets";
import { isVersionOneEnvelope, openSecret, requireStorageEncryptionKey, sealSecret } from "./encryption";
import { type AccountFactorField, accountBinding, connectionBindingProblem } from "./envelope-binding";
import type { ServerStorageProvider, StoredFactorRow } from "./types";
import type { DatabaseConnection } from "@/lib/types";

/**
 * The operator re-seal of the server store (docs/STORAGE.md, "Re-sealing the store"), which
 * STORAGE_ENCRYPTION_RESEAL runs at boot (./reseal-at-boot.ts).
 *
 * The provider does the transaction and the backup (`rewriteStoredCredentials`); this module says
 * what happens to each stored value, synchronously inside that transaction: a v2 value that opens
 * for its place is kept; a version 1 envelope that opens, or an unsealed value, is sealed as v2 for
 * the place it is stored in. A well-formed version 1 envelope that does not open under the key in
 * use refuses the whole run by name (`ResealRefused`), before version 1 is retired: the key that
 * sealed it is likely another one, and once version 1 is retired that key could no longer open it.
 * With `leaveUnopened` (STORAGE_ENCRYPTION_RESEAL=leave-unopened) such values are left exactly as
 * they are and named instead. A malformed claim and a v2 value that does not open are not changed
 * by retirement, so they are always left as they are and named. A value that is not text, or a
 * version 1 or unsealed value beside a v2 value of its record, is left as it is and named, and so is a connection whose
 * engine the server does not serve that holds a field core does not classify, each such field named `engine-unserved`
 * (./connection-secrets.ts, whose rule leaves out one whose every sealed value is v2 and opens under the classes of its
 * package that was not loaded). Such a connection is read by place and shape alone, and when it holds a value retiring
 * version 1 would change (a version 1 envelope, an unsealed core secret, or text in a field only its engine classifies)
 * the whole run is refused by name (`ResealRefused`) whatever `leaveUnopened` says: only its engine can seal that value
 * as v2, and once version 1 is retired it would read as retired even after its engine is served again. Each
 * connection's classes are read from the server catalog (`storedFieldClasses` in src/lib/db/stored-field-classes.ts),
 * which boot admission installs before the re-seal runs (src/instrumentation.ts), so a provider package's engine is
 * classified by its own declaration. A row whose data is not a JSON list, a list element that is not an object, and a
 * connection that has no binding are left as they are and named; an element that
 * fails to re-seal, and a row that must be written back beside such an element and that the
 * serializer cannot write, fail the run by name (`ResealRowUnwritable`). Once the provider commits,
 * the store records that version 1 is retired.
 *
 * The key is derived before anything is read: without usable key material every value would read
 * as unopenable and be retired unopened, so the run throws by name instead.
 */

export type ResealReport =
  | { kind: "already-retired" }
  | {
      kind: "rewritten";
      /** Where the complete copy of the store as it was is. */
      backup: string;
      /** Values sealed as v2. */
      resealed: number;
      /** v2 values that already opened for their place. */
      kept: number;
      /**
       * Values left as they are because they open nowhere here, malformed claims and v2 values, which retiring version 1
       * does not change: `<owner> <connection id> <field>` or `<email> <field>`.
       */
      unopened: string[];
      /** Version 1 values left as they are because they do not open under the key in use; only with `leaveUnopened`. */
      unopenedVersionOne: string[];
      /**
       * Values left as they are because they are not text, sit beside a v2 value, or belong to a connection of an engine
       * the server does not serve: `<owner> <connection id> <field> (<reason>)`.
       */
      refused: string[];
      /**
       * Rows or list elements left as they are because they are not connections, or have no binding: `<owner> connections`
       * or `<owner> connections[<index>]`.
       */
      unread: string[];
    };

const FACTOR_FIELDS: readonly AccountFactorField[] = ["totpSecret", "totpPending"];

/** `pre-reseal-` and the UTC time to the second, `yyyymmddThhmmssZ`. */
export function resealBackupLabel(now: Date): string {
  const stamp = now
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/[-:]/g, "");
  return `pre-reseal-${stamp}`;
}

function isConnectionRecord(value: unknown): value is DatabaseConnection {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An id as a report names it: a string as it is, any other JSON value as its JSON text. */
function idText(id: unknown): string {
  return typeof id === "string" ? id : JSON.stringify(id);
}

/** How the refusal words each shape of a value an unserved engine's connection holds. */
const UNSERVED_SHAPE_WORDS: Record<UnservedValueShape, string> = {
  "version-1": "version 1",
  unsealed: "unsealed",
  "unclassified-text": "text only its engine classifies",
};

/**
 * The re-seal refused to retire version 1, because version 1 values do not open under the key in use (`unopened`, as
 * the report would name them; empty under `leaveUnopened`), or because connections of an engine the server does not
 * serve hold values only their engine can seal as v2 (`unserved`, one text per connection naming its owner, its id, its
 * stored type and each such value by path and shape, never a value; `notInUse`, the ids of those engines that are on
 * this server and not in use, which the message says how to go on for). It threw inside the provider's transaction, so
 * the rows, the factors and the marker are as they were. The message says each cause that holds, the key's first.
 */
export class ResealRefused extends Error {
  constructor(
    readonly unopened: string[],
    readonly unserved: string[],
    readonly notInUse: readonly string[],
  ) {
    super(
      [
        ...(unopened.length === 0 ? [] : [unopenedSentence(unopened)]),
        ...(unserved.length === 0 ? [] : [unservedSentence(unserved, notInUse)]),
      ].join(" "),
    );
    this.name = "ResealRefused";
  }
}

function unopenedSentence(unopened: string[]): string {
  return `${unopened.length} version 1 value(s) do not open under the key in use: ${unopened.join(", ")}. The re-seal rolled back and version 1 is not retired, because the key in use is likely not the one that sealed them, and once version 1 is retired that key could not open them again. Start with the key that sealed them (STORAGE_ENCRYPTION_KEY, or JWT_SECRET when it is unset), or set STORAGE_ENCRYPTION_RESEAL=leave-unopened to retire version 1 and leave them as they are (docs/STORAGE.md, Re-sealing the store).`;
}

/**
 * How a start goes on over engines that are on this server and not in use, or nothing where there is none. Both places
 * that leave an engine out are named: the list in the environment, and the choice an administrator saves, which needs a
 * start of its own, since this one has stopped.
 */
function notInUseSentence(engines: readonly string[]): string {
  if (engines.length === 0) return "";
  const isOne = engines.length === 1;
  const [are, they, them] = isOne ? ["is", "it has", "it"] : ["are", "they have", "them"];
  return ` ${engines.join(", ")} ${are} on this server and not in use: ${they} to be in use for this start. Where LIBREDB_ENABLED_PROVIDERS decides, name ${them} there; otherwise start once without STORAGE_ENCRYPTION_RESEAL and put ${them} in use under Admin, Engines. ${isOne ? "It" : "They"} can be left out again once the store is re-sealed.`;
}

function unservedSentence(unserved: string[], notInUse: readonly string[]): string {
  return `${unserved.length} connection(s) of an engine this server does not serve hold values the re-seal cannot seal as version 2: ${unserved.join("; ")}. The re-seal rolled back and version 1 is not retired, because only a connection's engine says which of its fields are credentials and what its sealed values are bound to, and once version 1 is retired a version 1 or unsealed value among them is refused as retired even after its engine is served again, and the next save of that connection list drops it.${notInUseSentence(notInUse)} Start again with STORAGE_ENCRYPTION_RESEAL still set once every engine named is served (the provider-boot lines of this start name each provider package this server refused, and why) or those connections are deleted; STORAGE_ENCRYPTION_RESEAL=leave-unopened does not retire version 1 over them. To start without re-sealing, remove STORAGE_ENCRYPTION_RESEAL: version 1 stays accepted and nothing is lost (docs/STORAGE.md, Re-sealing the store).`;
}

/**
 * The re-seal could not handle a connections row: an element of it failed to re-seal (for example one nested deeper
 * than this runtime's serializer goes, in a field the binding check does not measure), or the rewritten list holds
 * elements the serializer cannot write. It threw inside the provider's transaction, so the store is as it was.
 * `elements` are their indexes in the row, and `cause` is the error of the step that failed.
 */
export class ResealRowUnwritable extends Error {
  constructor(
    readonly owner: string,
    readonly elements: number[],
    cause: unknown,
  ) {
    const names = elements.map((index) => `connections[${index}]`).join(", ");
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `The re-seal cannot write the connections row of ${owner} back: it cannot re-seal or serialize ${names} (${reason}). The re-seal rolled back and version 1 is not retired: remove or repair that element and start again.`,
      { cause },
    );
    this.name = "ResealRowUnwritable";
  }
}

export interface ResealOptions {
  /**
   * Retire version 1 over version 1 values the key in use does not open, leaving and naming them, instead of refusing.
   * It does not lift the refusal over the values of a connection whose engine the server does not serve.
   */
  leaveUnopened: boolean;
}

/** Whether this runtime's serializer writes `value`; a value nested deeper than it goes throws a RangeError. */
function serializes(value: unknown): boolean {
  try {
    JSON.stringify(value);
    return true;
  } catch {
    return false;
  }
}

/** Re-seals every stored credential of `provider` after a complete backup, and retires version 1. */
export async function resealStore(
  provider: ServerStorageProvider,
  now: Date,
  options: ResealOptions = { leaveUnopened: false },
): Promise<ResealReport> {
  requireStorageEncryptionKey();
  let resealed = 0;
  let kept = 0;
  const unopened: string[] = [];
  const unopenedVersionOne: string[] = [];
  const refused: string[] = [];
  const unread: string[] = [];
  const unserved: string[] = [];
  const notInUse = new Set<string>();

  const connections = (owner: string, data: string): string | null => {
    let list: unknown;
    try {
      list = JSON.parse(data);
    } catch {
      unread.push(`${owner} connections`);
      return null;
    }
    if (!Array.isArray(list)) {
      unread.push(`${owner} connections`);
      return null;
    }
    let changed = false;
    const next = list.map((element: unknown, index) => {
      if (
        !isConnectionRecord(element) ||
        connectionBindingProblem(
          element,
          storedList(owner, [element], RESEALED_STATE, storedFieldClasses).classes(element),
        ) !== null
      ) {
        unread.push(`${owner} connections[${index}]`);
        return element;
      }
      let result: ReturnType<typeof resealConnections>;
      try {
        result = resealConnections(owner, [element], storedFieldClasses);
      } catch (error) {
        throw new ResealRowUnwritable(owner, [index], error);
      }
      resealed += result.resealed;
      kept += result.kept;
      for (const { id, path } of result.unopened) unopened.push(`${owner} ${idText(id)} ${path}`);
      for (const { id, path } of result.unopenedVersionOne) unopenedVersionOne.push(`${owner} ${idText(id)} ${path}`);
      for (const { id, path, reason } of result.refused) refused.push(`${owner} ${idText(id)} ${path} (${reason})`);
      // One element per call, so every value named is of this one connection.
      if (result.unserved.length > 0) {
        const [{ id, type }] = result.unserved;
        const values = result.unserved.map(({ path, shape }) => `${path} (${UNSERVED_SHAPE_WORDS[shape]})`).join(", ");
        unserved.push(`${owner} ${idText(id)} (${idText(type)}): ${values}`);
        const engine = serverEngine(type);
        if (engine.kind === "not-in-use") notInUse.add(engine.id);
      }
      if (result.resealed > 0) changed = true;
      return result.connections[0];
    });
    if (!changed) return null;
    try {
      return JSON.stringify(next);
    } catch (error) {
      // Each element is tried at the depth it has inside the list.
      const unwritable = next.flatMap((element, index) => (serializes([element]) ? [] : [index]));
      throw new ResealRowUnwritable(owner, unwritable, error);
    }
  };

  const factors = (row: StoredFactorRow): Pick<StoredFactorRow, "totpSecret" | "totpPending"> | null => {
    const binding = accountBinding(row.email);
    const next = { totpSecret: row.totpSecret, totpPending: row.totpPending };
    let changed = false;
    for (const field of FACTOR_FIELDS) {
      const value = row[field];
      if (value === null) continue;
      const read = openSecret(value, binding.field(field));
      if (read.kind === "v2") {
        kept += 1;
      } else if (read.kind === "unopenable") {
        (isVersionOneEnvelope(value) ? unopenedVersionOne : unopened).push(`${row.email} ${field}`);
      } else {
        next[field] = sealSecret(read.value, binding.field(field));
        resealed += 1;
        changed = true;
      }
    }
    return changed ? next : null;
  };

  const beforeRetire = (): void => {
    const unopened = options.leaveUnopened ? [] : unopenedVersionOne;
    if (unopened.length > 0 || unserved.length > 0) throw new ResealRefused(unopened, unserved, [...notInUse]);
  };

  const result = await provider.rewriteStoredCredentials(
    { connections, factors, beforeRetire },
    resealBackupLabel(now),
  );
  if (result.kind === "already-retired") return result;
  return { kind: "rewritten", backup: result.backup, resealed, kept, unopened, unopenedVersionOne, refused, unread };
}
