import {
  isVersionOneEnvelope,
  isVersionTwoEnvelope,
  openSecret,
  sealSecret,
  type StoredSecret,
  storedSecretRead,
} from "./encryption";
import {
  connectionBinding,
  connectionBindingProblem,
  type EnvelopeBinding,
  fieldsNestedTooDeep,
} from "./envelope-binding";
import { isEnvelopeClaim } from "./envelope-claim";
import { refusedConnectionSentence, shownPaths, shownText } from "./refused-connection-sentence";
import {
  type DeclaredFieldClasses,
  nonTextSecretPaths,
  secretPathValue,
  storedRecordClasses,
  unclassifiedFields,
  walkSecretFields,
  withoutSecretPaths,
} from "./secret-fields";
import {
  type ConnectionReadResult,
  type ConnectionRefusalReason,
  ConnectionWriteRefused,
  type CredentialEnvelopeState,
  type OmissionReason,
  type OmittedSecret,
  type RefusedConnection,
} from "./types";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Encryption at rest for a connection's credentials.
 *
 * Which fields are credentials, and the one walk that visits them, live in ./secret-fields.ts,
 * which imports no runtime code so a bundle that only splits and joins a connection (the VS Code
 * extension host) does not pull `./encryption` in. This module seals and opens through that same
 * walk, so the encrypt and decrypt paths and the split can never disagree about which fields they
 * cover. The classification names are re-exported here for the importers that already reach them
 * through this module.
 *
 * Every value is sealed for its place (./envelope-binding.ts): the row's owner, the connection's id,
 * the field path and the connection's identity fields. So every function here takes the owner, the
 * `user_id` of the user_storage row the list is written to or was read from.
 *
 * Which fields of a record are credentials depends on its engine too, since an engine may declare connection fields of
 * its own (./secret-fields.ts): every function here takes `classesOf`, which answers a record's `type` with the classes
 * Studio grants its engine and whether the engine is served, or null for an engine the server knows nothing of
 * (`storedFieldClasses` in src/lib/db/stored-field-classes.ts, which the store passes), and reads each record under the
 * classes its stored list settles for it (`storedList`), through `storedRecordClasses`, which also seals any other text
 * key of a stored record as a secret.
 *
 * What a package that is on the server and was not loaded says of its fields is how that version of it stores them, not
 * how the version that wrote a stored record did. So the classes of an engine that is served are used whatever is
 * stored, and those of one that is not are used for a record only where the store holds no record with its id and type,
 * or each such record was stored under them (`storedUnder`): every text at a secret path is a v2 value that opens for
 * its place, no secret path holds a value that is not text, the record has a binding, and no field the engine declares
 * readable holds a sealed value. While the store accepts unsealed secrets, a record with no sealed value and with text
 * only its engine classifies is not counted among them, since an older release may have left a secret there in clear.
 * Every other record of an engine that is not served has no classes here (null), as one of an engine the server knows
 * nothing of, so what another version stored is kept until a version that stores its fields that way is served. The
 * stored record decides, not the written one: a page opened while the engine was served sends opened values, which say
 * nothing of how they were stored. A record whose id is not text cannot be looked up, so it has no classes either.
 *
 * Five rules hold in every direction, so no value passes a seal or an open unexamined:
 *
 * - A list element that is not an object is not a connection, and is left exactly as it is.
 * - A secret path holding a value that is neither text nor null (`nonTextSecretPaths`) is refused by path: omitted on
 *   read as `not-text`, refused on write, left and named by the re-seal.
 * - A record that holds a v2 value which opens was written whole by this version, which seals every secret of a record
 *   on every write. A version 1 or unsealed value beside it was therefore put there outside Studio, and is refused as
 *   `mixed`: omitted on read, left and named by the re-seal, never sealed for the record.
 * - A record that has no classes, and that holds a field core does not classify (`unclassifiedFields`), is bound to an
 *   identity projection only its engine can compute, so nothing here opens or seals it: read, it is handed back exactly
 *   as stored and each such field is named `engine-unserved`; written, it is kept exactly as given when every core
 *   secret path holds nothing, an empty value, a well-formed v2 envelope or the value the store already holds at that
 *   path of a record with the same id, and every such field holding text holds an empty value, a well-formed v2
 *   envelope or the value the store already holds at that field of a record with the same id (`unheldTextFields`), and
 *   refused by its list index otherwise; the re-seal leaves and names it, and refuses to retire version 1 while it
 *   holds a version 1 value, an unsealed core secret or text only its engine classifies (`unservedValues`). Once its
 *   engine is served again, it opens.
 * - A well-formed version 1 or version 2 envelope a write holds in a secret path is never sealed as text: it is a
 *   sealed value a client hands back, which a client holds after a read handed it such a record as stored. Unless it
 *   opens as v2 for the record as written, it is kept only when the store already holds exactly that value at that path
 *   of a record with the same id, and then as the credential it seals (`heldCredentials`): opened as a read of that
 *   stored record opens it, in the store's envelope state, and sealed for the record as written, or kept exactly as
 *   stored when that read does not open it. Any other such value is refused by its list index and path, so a value
 *   sealed for another place, another connection or an older copy of the list is never stored as its own ciphertext,
 *   and never opened.
 */
export { type FieldClass, SECRET_FIELD_MAPS } from "./secret-fields";

/**
 * The classes of a stored record's engine, by its `type`, and whether the engine is served or its package was not
 * loaded; null for an engine the server knows nothing of.
 */
export type StoredFieldClassesOf = (
  type: unknown,
) => { readonly classes: DeclaredFieldClasses; readonly served: boolean } | null;

/** The connection's id as a report names it: as the store holds it, `null` when absent. */
function idOf(connection: DatabaseConnection): unknown {
  return (connection as { id?: unknown }).id ?? null;
}

/** A list element that can be a connection: an object, and not an array. */
function isConnectionRecord(value: unknown): value is DatabaseConnection {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every text secret of `connection` under `classes`, opened under its binding, by path. */
function openEach(
  connection: DatabaseConnection,
  binding: { field(path: string): EnvelopeBinding },
  classes: DeclaredFieldClasses | null,
) {
  const reads = new Map<string, StoredSecret>();
  walkSecretFields(
    connection,
    (value, path) => {
      reads.set(path, openSecret(value, binding.field(path)));
      return value;
    },
    classes,
  );
  return { reads, holdsV2: [...reads.values()].some(({ kind }) => kind === "v2") };
}

/**
 * Whether `record`, as `owner`'s row holds it in the store's envelope `state`, was stored under `declared`, its
 * engine's classes (see the docblock).
 */
function storedUnder(
  owner: string,
  record: DatabaseConnection,
  declared: DeclaredFieldClasses,
  state: CredentialEnvelopeState,
): boolean {
  const classes = storedRecordClasses(record, declared);
  if (nonTextSecretPaths(record, classes).length > 0) return false;
  if (connectionBindingProblem(record, classes) !== null) return false;
  const sealedReadable = declared.some(({ field, class: kept }) => {
    const value = secretPathValue(record, field);
    return (
      kept !== "secret" && typeof value === "string" && (isVersionOneEnvelope(value) || isVersionTwoEnvelope(value))
    );
  });
  if (sealedReadable) return false;
  const { reads } = openEach(record, connectionBinding(owner, record, classes), classes);
  if (reads.size === 0 && state === "v1-accepted") {
    const fields = record as unknown as Record<string, unknown>;
    return !unclassifiedFields(record, null).some((field) => typeof fields[field] === "string" && fields[field] !== "");
  }
  return [...reads.values()].every(({ kind }) => kind === "v2");
}

/** The own value of `record` at the root key `field`. */
function rootValue(record: DatabaseConnection, field: string): unknown {
  return Object.hasOwn(record, field) ? (record as unknown as Record<string, unknown>)[field] : undefined;
}

/**
 * Answers which of `records` hold `value` at `place`, where `valueAt` reads it: one array for each place and value they
 * hold. A list is as long as a client sends it, may hold one id any number of times and a record any number of fields, so
 * the same `records` are gone through once for each place.
 */
function holdersBy(valueAt: (record: DatabaseConnection, place: string) => unknown) {
  const looked = new Map<readonly DatabaseConnection[], Map<string, Map<unknown, DatabaseConnection[]>>>();
  return (records: readonly DatabaseConnection[], place: string, value: string): readonly DatabaseConnection[] => {
    const places = looked.get(records) ?? new Map<string, Map<unknown, DatabaseConnection[]>>();
    looked.set(records, places);
    const holders = places.get(place) ?? Map.groupBy(records, (record) => valueAt(record, place));
    places.set(place, holders);
    return holders.get(value) ?? [];
  };
}

/** An owner's connection list as the store holds it, as a read or a write of it looks it up (`storedList`). */
interface StoredList {
  /**
   * The stored records with the text id of `connection`: the records whose values a write of it may hold. A record
   * whose id is not text has none.
   */
  held(connection: DatabaseConnection): readonly DatabaseConnection[];
  /** Those of `held` that hold `value` at the secret path `path`: one array for each id, path and value. */
  withSecret(connection: DatabaseConnection, path: string, value: string): readonly DatabaseConnection[];
  /** Those of `held` that hold `value` at the root key `field`. */
  withField(connection: DatabaseConnection, field: string, value: string): readonly DatabaseConnection[];
  /**
   * The classes `connection` is read, sealed and re-sealed under, by the rule of the module's docblock, or null where
   * it has none: the one place that decides. Ask for a record read from the store before it is opened: an opened copy
   * holds no sealed value.
   */
  classes(connection: DatabaseConnection): DeclaredFieldClasses | null;
}

/**
 * Looks up `stored`, `owner`'s connection list as the store holds it in its envelope `state`, which for a record read
 * from the store is the list it was read with; anything that is not a list holds no record. It is gone through once, and
 * the records with one id and type are held against their engine's classes once.
 */
export function storedList(
  owner: string,
  stored: unknown,
  state: CredentialEnvelopeState,
  classesOf: StoredFieldClassesOf,
): StoredList {
  const records = Array.isArray(stored) ? (stored as unknown[]).filter(isConnectionRecord) : [];
  const byId = Map.groupBy(records, idOf);
  const held = (connection: DatabaseConnection) => {
    const id = idOf(connection);
    return typeof id === "string" ? (byId.get(id) ?? []) : [];
  };
  const bySecret = holdersBy(secretPathValue);
  const byField = holdersBy(rootValue);
  const explained = new Map<string, boolean>();
  return {
    held,
    withSecret: (connection, path, value) => bySecret(held(connection), path, value),
    withField: (connection, field, value) => byField(held(connection), field, value),
    classes: (connection) => {
      const known = classesOf(connection.type);
      if (known === null) return null;
      if (!known.served) {
        const id = idOf(connection);
        if (typeof id !== "string") return null;
        const key = JSON.stringify([id, connection.type]);
        let under = explained.get(key);
        if (under === undefined) {
          const before = held(connection).filter(({ type }) => type === connection.type);
          under = before.every((record) => storedUnder(owner, record, known.classes, state));
          explained.set(key, under);
        }
        if (!under) return null;
      }
      return storedRecordClasses(connection, known.classes);
    },
  };
}

/**
 * The core secret paths of an opaque record that hold a value the store cannot keep as given: text that is neither
 * empty, a well-formed v2 envelope, nor the value the store, as `list`, already holds at that path, which would be
 * stored unsealed.
 */
function unsealedCorePaths(connection: DatabaseConnection, list: StoredList): string[] {
  const paths: string[] = [];
  walkSecretFields(
    connection,
    (value, path) => {
      if (!isVersionTwoEnvelope(value) && list.withSecret(connection, path, value).length === 0) paths.push(path);
      return value;
    },
    null,
  );
  return paths;
}

/**
 * The fields of an opaque record, among `fields`, holding text the store cannot keep as given: text that is neither
 * empty, a well-formed v2 envelope, nor the value the store, as `list`, already holds at that field. Which of them its
 * engine declares secret cannot be known while the engine is away, so a new plaintext value in any of them could be a
 * credential stored in the clear; a value the store already holds is not new.
 */
function unheldTextFields(connection: DatabaseConnection, fields: string[], list: StoredList): string[] {
  return fields.filter((field) => {
    const value = rootValue(connection, field);
    if (typeof value !== "string" || value.length === 0 || isVersionTwoEnvelope(value)) return false;
    return list.withField(connection, field, value).length === 0;
  });
}

/** The credential a stored record with the id of `connection` keeps as `value` at `path` (`heldCredentials`). */
type HeldCredential = (connection: DatabaseConnection, path: string, value: string) => string | null;

/**
 * Answers the credential a read of one of the records `list` holds with a written record's id hands back at a path
 * where it holds the written value: each is read exactly as `decryptConnections` reads it for `owner` in the store's
 * envelope `state`, so the value opens under its stored record's own classes and binding, version 1 only while the
 * state is `v1-accepted`, and never from a record the read keeps opaque, omits as `mixed` or cannot bind. Null when no
 * such read opens it. Each stored record is opened once, and each value looked for once, however many written records
 * and fields ask for them.
 */
function heldCredentials(owner: string, list: StoredList, state: CredentialEnvelopeState): HeldCredential {
  const opened = new Map<DatabaseConnection, DatabaseConnection | null>();
  /** `record` as a read hands it back, or null where the read keeps it opaque. */
  const read = (record: DatabaseConnection) => {
    let connection = opened.get(record);
    if (connection === undefined) {
      const classes = list.classes(record);
      const isOpaque = unclassifiedFields(record, classes).length > 0;
      connection = isOpaque ? null : openConnection(owner, record, state, classes).connection;
      opened.set(record, connection);
    }
    return connection;
  };
  const credential = (holders: readonly DatabaseConnection[], path: string) => {
    for (const record of holders) {
      const connection = read(record);
      const value = connection === null ? null : secretPathValue(connection, path);
      if (typeof value === "string") return value;
    }
    return null;
  };
  // By the records that hold the value, which are one array for each id, path and value (`StoredList`).
  const answers = new Map<readonly DatabaseConnection[], string | null>();
  return (connection, path, value) => {
    const holders = list.withSecret(connection, path, value);
    let answer = answers.get(holders);
    if (answer === undefined) {
      answer = credential(holders, path);
      answers.set(holders, answer);
    }
    return answer;
  };
}

/** A record as the store keeps it, or why the store does not take it, and the paths of the values that stand in the way. */
type SealOutcome =
  | { kind: "sealed"; connection: DatabaseConnection }
  | { kind: "refused"; reason: ConnectionRefusalReason; paths: string[]; problem: string };

/**
 * One record of a written list, sealed for its place under the rules of `encryptConnections`. `list` is the list as
 * stored. A refusal's `problem` is its technical sentence after the record's list index, with each path as
 * `shownPaths` shows it.
 */
function sealConnection(
  owner: string,
  connection: DatabaseConnection,
  list: StoredList,
  heldCredential: HeldCredential,
): SealOutcome {
  const classes = list.classes(connection);
  const nonText = nonTextSecretPaths(connection, classes);
  if (nonText.length > 0) {
    return {
      kind: "refused",
      reason: "not-text",
      paths: nonText,
      problem: `holds a value that is not text at ${shownPaths(nonText)}; a credential is text.`,
    };
  }
  const unclassified = unclassifiedFields(connection, classes);
  if (unclassified.length > 0) {
    const unsealed = unsealedCorePaths(connection, list);
    if (unsealed.length > 0) {
      return {
        kind: "refused",
        reason: "engine-unserved",
        paths: unsealed,
        problem: `cannot be stored: its engine ${shownText(String(connection.type))} is not served here, so its fields cannot be bound, and ${shownPaths(unsealed)} ${unsealed.length === 1 ? "holds a value that is" : "hold values that are"} neither sealed nor the value the store holds there.`,
      };
    }
    const unheld = unheldTextFields(connection, unclassified, list);
    if (unheld.length > 0) {
      return {
        kind: "refused",
        reason: "engine-unserved",
        paths: unheld,
        problem: `cannot be stored: its engine ${shownText(String(connection.type))} is not served here, so which of its fields are secret cannot be known, and ${shownPaths(unheld)} ${unheld.length === 1 ? "holds" : "hold"} text that is neither sealed nor the value the store holds there.`,
      };
    }
    return { kind: "sealed", connection };
  }
  const problem = connectionBindingProblem(connection, classes);
  if (problem !== null) {
    return {
      kind: "refused",
      reason: "unbindable",
      paths: fieldsNestedTooDeep(connection, classes),
      problem: `cannot be stored: ${problem}`,
    };
  }
  const binding = connectionBinding(owner, connection, classes);
  const unheld: string[] = [];
  const written = walkSecretFields(
    connection,
    (value, path) => {
      const here = binding.field(path);
      if (openSecret(value, here).kind === "v2") return value;
      if (!isVersionOneEnvelope(value) && !isVersionTwoEnvelope(value)) return sealSecret(value, here);
      if (list.withSecret(connection, path, value).length === 0) {
        unheld.push(path);
        return value;
      }
      const opened = heldCredential(connection, path, value);
      return opened === null ? value : sealSecret(opened, here);
    },
    classes,
  ).connection;
  if (unheld.length > 0) {
    return {
      kind: "refused",
      reason: "sealed-value",
      paths: unheld,
      problem:
        unheld.length === 1
          ? `cannot be stored: ${shownPaths(unheld)} holds a sealed value that is not the one the store holds there for this connection. Read the connection list again, or enter it again.`
          : `cannot be stored: ${shownPaths(unheld)} hold sealed values that are not the ones the store holds there for this connection. Read the connection list again, or enter them again.`,
    };
  }
  return { kind: "sealed", connection: written };
}

/** The most sentences one log line of a write holds, since a list may be as long as the client sends it. */
const MAX_LOGGED_SENTENCES = 20;

/** A written list as the store keeps it, and the connections of it the store does not take. */
export interface SealedConnectionList {
  readonly connections: DatabaseConnection[];
  readonly refused: readonly RefusedConnection[];
  /**
   * The technical sentences of `refused`, for the log, joined by a space: the first `MAX_LOGGED_SENTENCES`, and how many
   * more there are. Empty when nothing was refused.
   */
  readonly detail: string;
}

/**
 * Every write goes through this, and seals each secret under the binding of the record as written,
 * for `owner`. A value is left as it is only when it is a v2 envelope that opens under that binding,
 * so a re-save is not a re-encryption. A well-formed version 1 or version 2 envelope that does not is a sealed value
 * a client hands back (the rules above): when the store holds it at that path of a record with the same id, the
 * credential it seals is opened as a read of that stored record opens it, in the store's envelope `state`, and sealed
 * for the record as written, or the value is kept exactly as stored when that read does not open it; otherwise the
 * write is refused. Everything else is sealed as text: plaintext, and anything merely shaped like an envelope (a real
 * password `v2:hunter2`, or a corrupted three-segment value). The write opens only a value byte-equal to one the
 * owner's own stored list holds at the same connection id and path, so it opens nothing a read does not hand the same
 * owner. Never returns a connection with a plaintext value in a field it classifies as secret.
 *
 * A record that has no classes and holds a field core does not classify is kept exactly as given (the rules above), its
 * core secrets each empty, a well-formed v2 envelope or the value the store already holds there, and each of its other
 * fields that holds text empty, a well-formed v2 envelope or the value the store already holds there: which of them its
 * engine declares secret cannot be known while the engine is away, so no new plaintext value is stored in any of them.
 * `stored` is the connection list as the store holds it before this write, read in the same store operation (null when
 * it holds none).
 *
 * Refused, each by itself while the other records are sealed, are a record with a secret that is not text, a record that
 * has no binding (`connectionBindingProblem`), a record with a sealed value the store does not hold there, an opaque
 * record with a core secret that is neither sealed nor held, and an opaque record with another field holding text the
 * store does not already hold there: none can be sealed for its place. Where a refused one stood, the list keeps what
 * the store holds under its id, exactly as stored, so a refusal never deletes. Throws `ConnectionWriteRefused`, naming
 * the list index, when a refused record has no text id or shares its id with another record of the list: no answer could
 * name it, and which stored record to keep could not be told.
 */
export function encryptConnections(
  owner: string,
  connections: DatabaseConnection[],
  state: CredentialEnvelopeState,
  classesOf: StoredFieldClassesOf,
  stored: unknown,
): SealedConnectionList {
  const written: DatabaseConnection[] = [];
  const refused: RefusedConnection[] = [];
  const sentences: string[] = [];
  const timesListed = new Map<unknown, number>();
  for (const connection of connections) {
    if (!isConnectionRecord(connection)) continue;
    const id = idOf(connection);
    timesListed.set(id, (timesListed.get(id) ?? 0) + 1);
  }
  const list = storedList(owner, stored, state, classesOf);
  const heldCredential = heldCredentials(owner, list, state);
  for (const [index, connection] of connections.entries()) {
    if (!isConnectionRecord(connection)) {
      written.push(connection);
      continue;
    }
    const outcome = sealConnection(owner, connection, list, heldCredential);
    if (outcome.kind === "sealed") {
      written.push(outcome.connection);
      continue;
    }
    const sentence = `connections[${index}] ${outcome.problem}`;
    const id = idOf(connection);
    if (typeof id !== "string" || id.trim() === "" || timesListed.get(id) !== 1)
      throw new ConnectionWriteRefused(sentence);
    const held = list.held(connection);
    const keeps = held.length > 0;
    const message = refusedConnectionSentence(connection, outcome.reason, outcome.paths, keeps);
    written.push(...held);
    refused.push({ id, reason: outcome.reason, stored: keeps, message });
    sentences.push(sentence);
  }
  const more = sentences.length - MAX_LOGGED_SENTENCES;
  const detail = sentences.slice(0, MAX_LOGGED_SENTENCES).join(" ") + (more > 0 ? ` and ${more} more` : "");
  return { connections: written, refused, detail };
}

/**
 * Every read goes through this, for the row of `owner` and the store's envelope `state`
 * (`storedSecretRead`), under the rules above. A value that does not open is OMITTED and the record kept:
 *
 * - Throwing would empty all twelve collections for a rotated key, taking the user's query history,
 *   saved queries, charts and snapshots down with the passwords.
 * - Dropping the record would be worse. useStorageSync is a write-through cache, so a connection
 *   missing from a read is persisted as a deletion on the next push - destroying ciphertext that a
 *   restored key could still have opened.
 *
 * Omission leaves an empty password box the user can retype, and the next sync seals it again. A record that has no
 * binding (`connectionBindingProblem`) is kept with every secret omitted as `unbindable`. An opaque record (the rules
 * above) is handed back exactly as stored, each field no walk can classify named `engine-unserved`.
 */
export function decryptConnections(
  owner: string,
  connections: DatabaseConnection[],
  state: CredentialEnvelopeState,
  classesOf: StoredFieldClassesOf,
): ConnectionReadResult {
  const omitted: OmittedSecret[] = [];
  const list = storedList(owner, connections, state, classesOf);
  const opened = connections.map((connection) => {
    if (!isConnectionRecord(connection)) return connection;
    const read = openConnection(owner, connection, state, list.classes(connection));
    omitted.push(...read.omitted);
    return read.connection;
  });
  return { connections: opened, omitted };
}

/** One record of `decryptConnections`, read under `classes`, the ones its stored list settles for it (`storedList`). */
function openConnection(
  owner: string,
  connection: DatabaseConnection,
  state: CredentialEnvelopeState,
  classes: DeclaredFieldClasses | null,
): { connection: DatabaseConnection; omitted: OmittedSecret[] } {
  const omitted: OmittedSecret[] = [];
  const id = idOf(connection);
  const opaque = unclassifiedFields(connection, classes);
  if (opaque.length > 0) {
    return { connection, omitted: opaque.map((path) => ({ id, path, reason: "engine-unserved" })) };
  }
  const nonText = nonTextSecretPaths(connection, classes);
  for (const path of nonText) omitted.push({ id, path, reason: "not-text" });
  const record = withoutSecretPaths(connection, nonText);
  if (connectionBindingProblem(record, classes) !== null) {
    const unbound = walkSecretFields(
      record,
      (_value, path) => {
        omitted.push({ id, path, reason: "unbindable" });
        return undefined;
      },
      classes,
    ).connection;
    return { connection: unbound, omitted };
  }
  const { reads, holdsV2 } = openEach(record, connectionBinding(owner, record, classes), classes);
  const opened = walkSecretFields(
    record,
    (_value, path) => {
      const read = reads.get(path)!;
      if (holdsV2 && (read.kind === "v1" || read.kind === "plaintext")) {
        omitted.push({ id, path, reason: "mixed" });
        return undefined;
      }
      const decided = storedSecretRead(read, state);
      if (decided.kind === "opened") return decided.value;
      omitted.push({ id, path, reason: decided.reason });
      return undefined;
    },
    classes,
  ).connection;
  return { connection: opened, omitted };
}

export type ConnectionRebindResult =
  /** `omitted` are the values left out, none unless the caller asked to leave out what does not open. */
  | { kind: "rebound"; connections: DatabaseConnection[]; omitted: OmittedSecret[] }
  /** `unbindable` are list indexes of records with no binding; `omitted` the values of the others that stand in the way. */
  | { kind: "refused"; unbindable: number[]; omitted: OmittedSecret[] };

/**
 * The list of `from`'s row as `to`'s row holds it: each secret opened as a read for `from` opens it, in the store's
 * envelope `state`, and sealed for the same record under `to`. A read omits a value that does not open and keeps the
 * record, so that its owner can enter it again; here one such value, or one record with no binding
 * (`connectionBindingProblem`), refuses the whole list, so no credential is lost by a move.
 *
 * With `omitUnreadable`, an administrator's explicit choice, the values a read omits are left out as a read leaves them
 * out, and named. What has no binding still refuses the list: a record that cannot be bound, and one whose engine this
 * server does not serve and that has no classes here, which a read hands back as stored instead of omitting anything.
 */
export function rebindConnections(
  from: string,
  to: string,
  connections: DatabaseConnection[],
  state: CredentialEnvelopeState,
  classesOf: StoredFieldClassesOf,
  omitUnreadable: boolean,
): ConnectionRebindResult {
  const list = storedList(from, connections, state, classesOf);
  const settled = connections.map((connection) => ({
    connection,
    classes: isConnectionRecord(connection) ? list.classes(connection) : null,
  }));
  const unbindable = settled.flatMap(({ connection, classes }, index) =>
    isConnectionRecord(connection) && connectionBindingProblem(connection, classes) !== null ? [index] : [],
  );
  const omitted: OmittedSecret[] = [];
  const read = settled.flatMap(({ connection, classes }, index) => {
    if (unbindable.includes(index)) return [];
    if (!isConnectionRecord(connection)) return [{ connection, classes }];
    const opened = openConnection(from, connection, state, classes);
    omitted.push(...opened.omitted);
    return [{ connection: opened.connection, classes }];
  });
  const inTheWay = omitted.filter(
    ({ reason }) => !omitUnreadable || reason === "engine-unserved" || reason === "unbindable",
  );
  if (unbindable.length > 0 || inTheWay.length > 0) return { kind: "refused", unbindable, omitted: inTheWay };
  const rebound = read.map(({ connection, classes }) => {
    if (!isConnectionRecord(connection)) return connection;
    const binding = connectionBinding(to, connection, classes);
    return walkSecretFields(connection, (value, path) => sealSecret(value, binding.field(path)), classes).connection;
  });
  return { kind: "rebound", connections: rebound, omitted };
}

/** How a value of an opaque record is stored, where retiring version 1 would change how its engine reads it. */
export type UnservedValueShape = "version-1" | "unsealed" | "unclassified-text";

/** A value of an opaque record the re-seal cannot seal as v2, by its record's id and stored type, and its path. */
export interface UnservedValue {
  id: unknown;
  type: unknown;
  path: string;
  shape: UnservedValueShape;
}

/**
 * The values of `connection`, a record that has no classes and holds `opaque`, the fields core does not classify, whose
 * reading retiring version 1 would change, read by place and shape alone, with no key and no binding, so nothing of the
 * record is opened or sealed: at a core secret path, a well-formed version 1 envelope (`version-1`) and text that is no
 * envelope claim (`unsealed`); at a field core does not classify, a well-formed version 1 envelope (`version-1`) and
 * text that is no envelope claim (`unclassified-text`), which only its engine can tell apart as text it reads as stored
 * or a credential it seals. An empty value, a value that is not text, a well-formed v2 envelope and any other envelope
 * claim are none: retirement does not change how any of them reads.
 */
function unservedValues(connection: DatabaseConnection, opaque: readonly string[]): UnservedValue[] {
  const id = idOf(connection);
  const type = (connection as { type?: unknown }).type ?? null;
  const values: UnservedValue[] = [];
  walkSecretFields(
    connection,
    (value, path) => {
      if (isVersionOneEnvelope(value)) values.push({ id, type, path, shape: "version-1" });
      else if (!isEnvelopeClaim(value)) values.push({ id, type, path, shape: "unsealed" });
      return value;
    },
    null,
  );
  const record = connection as unknown as Record<string, unknown>;
  for (const path of opaque) {
    const value = record[path];
    if (typeof value !== "string" || value.length === 0) continue;
    if (isVersionOneEnvelope(value)) values.push({ id, type, path, shape: "version-1" });
    else if (!isEnvelopeClaim(value)) values.push({ id, type, path, shape: "unclassified-text" });
  }
  return values;
}

/** The envelope state of a store the re-seal rewrites: it rewrites none that has retired version 1. */
export const RESEALED_STATE: CredentialEnvelopeState = "v1-accepted";

export interface ConnectionResealResult {
  connections: DatabaseConnection[];
  /** Values sealed as v2: version 1 envelopes and unsealed values. */
  resealed: number;
  /** v2 values that already open for their place, left as they are. */
  kept: number;
  /** Values that open nowhere here and are not well-formed version 1 envelopes, left as they are. */
  unopened: OmittedSecret[];
  /** Well-formed version 1 envelopes the key in use does not open, left as they are: likely sealed under another key. */
  unopenedVersionOne: OmittedSecret[];
  /**
   * Values left as they are under the rules above: `not-text`, `mixed` beside a v2 value of their record, or
   * `engine-unserved`, each field no walk can classify of a record that has no classes.
   */
  refused: OmittedSecret[];
  /**
   * The values of such a record whose reading retiring version 1 would change (`unservedValues`): the re-seal refuses
   * to retire version 1 while any is stored.
   */
  unserved: UnservedValue[];
}

/**
 * The operator re-seal of one row (./reseal.ts): each secret of the record as stored, for `owner`,
 * is kept when it is a v2 value that opens for its place, sealed as v2 under that place when it is a
 * version 1 envelope that opens or an unsealed value, and left exactly as it is, and named, when it
 * opens as neither: a well-formed version 1 envelope apart (`unopenedVersionOne`), since the key that sealed it may be
 * another one, every other value in `unopened`. A value the rules above refuse is left exactly as it is and named too,
 * and so is an opaque record, whole, with each of its values retiring version 1 would change named in `unserved`.
 * Throws for a record that has no binding (`connectionBindingProblem`), which the caller checks first.
 */
export function resealConnections(
  owner: string,
  connections: DatabaseConnection[],
  classesOf: StoredFieldClassesOf,
): ConnectionResealResult {
  const unopened: OmittedSecret[] = [];
  const unopenedVersionOne: OmittedSecret[] = [];
  const refused: OmittedSecret[] = [];
  const unserved: UnservedValue[] = [];
  let resealed = 0;
  let kept = 0;
  const list = storedList(owner, connections, RESEALED_STATE, classesOf);
  const rewritten = connections.map((connection) => {
    const id = idOf(connection);
    const classes = list.classes(connection);
    const opaque = unclassifiedFields(connection, classes);
    if (opaque.length > 0) {
      for (const path of opaque) refused.push({ id, path, reason: "engine-unserved" });
      unserved.push(...unservedValues(connection, opaque));
      return connection;
    }
    for (const path of nonTextSecretPaths(connection, classes)) refused.push({ id, path, reason: "not-text" });
    const binding = connectionBinding(owner, connection, classes);
    const { reads, holdsV2 } = openEach(connection, binding, classes);
    return walkSecretFields(
      connection,
      (value, path) => {
        const read = reads.get(path)!;
        if (read.kind === "v2") {
          kept += 1;
          return value;
        }
        if (read.kind === "unopenable") {
          (isVersionOneEnvelope(value) ? unopenedVersionOne : unopened).push({ id, path, reason: "unopenable" });
          return value;
        }
        if (holdsV2) {
          refused.push({ id, path, reason: "mixed" });
          return value;
        }
        resealed += 1;
        return sealSecret(read.value, binding.field(path));
      },
      classes,
    ).connection;
  });
  return { connections: rewritten, resealed, kept, unopened, unopenedVersionOne, refused, unserved };
}
