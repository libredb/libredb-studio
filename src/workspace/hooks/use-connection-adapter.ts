"use client";

import { useState, useCallback, useMemo } from "react";
import type { DatabaseConnection } from "@/lib/types";
import type {
  ObjectProfileInput,
  ObjectRequestInput,
  SqlWritingAnswer,
  SqlWritingAnswerOf,
  SqlWritingInput,
} from "@/lib/db/types";
import type { ColumnProfile, ProfileData } from "@/lib/export/data-profile";
import { answerOfForm } from "@/lib/db/sql-writing-answer";
import { schemaContextOf, type DetailedObject } from "@/lib/db/detailed-object";
import type { ProviderMetadata } from "@/hooks/use-provider-metadata";
import type { ObjectSource } from "@/components/object-tree";
import type { ObjectSourceApplier, ObjectSourceReader } from "@/components/object-source";
import { EDIT_PLAN_EXECUTABLE_LIMIT } from "@/lib/db/object-edit";
import { checkFunctionAnswer, SOURCE_CHARACTER_LIMIT } from "@libredb/provider-sdk/calls";
import { useReadGeneration } from "@/hooks/use-read-generation";
import { defaultConnection, unavailableConnectionNotice, type UnavailableNotice } from "@/lib/connection-availability";
import { engineRefusal } from "@/lib/catalog/client-catalog";
import { useEngineCatalog } from "@/hooks/use-client-catalog";
import type { WorkspaceConnection, WorkspaceObjectReader } from "@/workspace/types";

/**
 * The largest host answer this shell will read, in UTF-16 code units, and the arithmetic behind
 * every term of it (#789 Phase 3, from discussion #778).
 *
 * WHY THIS EXISTS HERE. The two edit routes bound only what they RECEIVE: `grep -nE "LIMIT|length"`
 * over `src/app/api/db/objects/edit-plan/route.ts` and `.../edit-apply/route.ts` finds exactly three
 * bounds and all three are inbound, the body bytes (`EDIT_BODY_BYTE_LIMIT`), the submitted text
 * (`EDIT_CHARACTER_LIMIT`) and the plan's executable length (`EDIT_PLAN_EXECUTABLE_LIMIT`). Nothing
 * there bounds what they ANSWER: a provider's catalog read builds a consequence's `observed`, and a
 * refusal sentence is whatever the engine said. So
 * the hazard is on BOTH shells and only its author differs: there a provider's catalog read, here a
 * plain JavaScript object an adopter constructed.
 *
 * WHAT HAS CHANGED UNDER THIS PARAGRAPH SINCE IT WAS WRITTEN, said here because the round-1 text
 * closed on "the standalone half is filed rather than claimed as covered" and that is no longer the
 * state. `src/lib/api/object-edit-wire.ts` now bounds every string its four shape predicates accept
 * (D80), and `ObjectSourceView` runs those predicates on every build answer on EITHER shell, so the
 * per-string half of the hazard is closed for both. THIS BOUND DOES NOT BECOME REDUNDANT: it
 * measures the WHOLE answer, which no per-string bound can, and it measures it BEFORE any predicate
 * walks the object, so an answer too large to read is refused rather than traversed.
 *
 * What the hazard IS, on either shell. The answer reaches `ApplyPreviewDialog`, and the dialog
 * bounds exactly one of the strings in it, the plan's executable text, which it refuses to draw a
 * diff above. Every other supplied string in a plan or an outcome, `refusal.sentence`,
 * `refusal.hint`, `revision.reason` and each consequence's `fact.observed`, is rendered verbatim
 * into an element with nothing in front of it. Phase 2's `isSourceDocumentShape` bounds its three
 * host-supplied strings with `SOURCE_CHARACTER_LIMIT` for this reason, MEASURED: a part carrying a
 * five-million-character truncation reason passed that predicate before the bound was added, and
 * the whole of it reached a `div`.
 *
 * THE NUMBER, derived from two constants this repository already publishes rather than picked:
 * - `EDIT_PLAN_EXECUTABLE_LIMIT` (1,200,000) is the whole executable text of a plan.
 * - A plan carries that text a second time at most: a step's `provider` segments hold their own
 *   framing text, while its `user` segments are offsets and hold none, so the segments cannot
 *   exceed the step text they describe. Hence the factor of two.
 * - `SOURCE_CHARACTER_LIMIT` (1,000,000) is one part's text as a READ may answer it, which bounds
 *   the build's `preimage.text` and a conflict outcome's `current.text`. Neither answer carries
 *   both, and the sum takes both anyway.
 * So the largest LEGITIMATE answer either method can produce is about 3,400,000 characters and
 * this bound is 4,400,000, which leaves a million characters for identifiers, sentences and keys.
 *
 * What it costs, stated as a cost: a host that answers a well-formed plan above this size has its
 * apply refused, with a sentence, on a shell where nothing else would have stopped it.
 */
const EMBEDDED_ANSWER_CHARACTER_LIMIT = EDIT_PLAN_EXECUTABLE_LIMIT * 2 + SOURCE_CHARACTER_LIMIT * 2;

/** OURS, and it says nothing was sent, because a build refusal happens before any apply. */
const UNREADABLE_BUILD_ANSWER =
  "The host answered the apply preview with more text than LibreDB can read, so nothing was previewed and nothing was sent.";

/**
 * OURS, and it deliberately does NOT say the apply failed. The apply was sent, the host answered,
 * and the answer could not be read, so the only honest sentence is that we cannot say. The pane
 * renders a rejection from `apply` as `interrupted` with `committed: "unknown"`, which is the
 * same fact in the outcome vocabulary.
 */
const UNREADABLE_APPLY_ANSWER =
  "The apply was sent and the host answered with more text than LibreDB can read, so LibreDB cannot say whether this change landed. Re-read this definition before trying again.";

/** OURS: the host answered a request that is not of the request form, so nothing is opened and nothing quoted. */
const UNREADABLE_REQUEST_ANSWER = "This host answered no request this workspace can open for this object.";

/** OURS: the host's request writer rejected with no `Error` sentence of its own to draw. */
const REQUEST_WRITER_FAILED = "This host's request writer failed without a sentence.";

/** OURS: the host answered SQL of neither form a `SqlWritingAnswer` takes, so nothing is written and nothing quoted. */
const UNREADABLE_SQL_ANSWER = "This host answered no SQL this workspace can read.";

/** OURS: the host's SQL writer rejected with no `Error` sentence of its own to draw. */
const SQL_WRITER_FAILED = "This host's SQL writer failed without a sentence.";

/** OURS: the host answered no data profile of the profile's shape, so nothing is drawn and nothing quoted. */
const UNREADABLE_PROFILE_ANSWER = "This host answered no profile this workspace can draw for this object.";

/** OURS: the host's profile reader rejected with no `Error` sentence of its own to draw. */
const PROFILE_READER_FAILED = "This host's profile reader failed without a sentence.";

/**
 * Asks the host for the data profile of one object: what its `readObjectProfile` answered for the connection
 * `connectionId` names and `input`, the id the profiler is handed with its connection. Always rejects with an `Error`
 * whose message is a sentence the user reads.
 */
type ObjectProfileReader = (connectionId: string, input: ObjectProfileInput) => Promise<ProfileData>;

/** `value` as a record whose members can be read, or null. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Whether `value` is a finite number. */
const isFigure = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Whether `value` is a list of texts. */
const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * `answer` copied as one column's profile, each member read once, or null where it is not one: a text `name` and a
 * finite `totalRows`, then each optional member, absent or undefined alike, and otherwise a finite number for a figure,
 * a text for `type`, `minValue`, `maxValue` and `error`, and a list of texts for `sampleValues` and `warnings`.
 */
function columnProfileOf(answer: unknown): ColumnProfile | null {
  const record = recordOf(answer);
  if (record === null) return null;
  const { name, totalRows, type, nullCount, nullPercent, distinctCount, minValue, maxValue, sampleValues } = record;
  const { error, warnings } = record;
  if (typeof name !== "string" || !isFigure(totalRows)) return null;
  const column: ColumnProfile = { name, totalRows };
  for (const [key, value] of Object.entries({ nullCount, nullPercent, distinctCount })) {
    if (value === undefined) continue;
    if (!isFigure(value)) return null;
    column[key as "nullCount" | "nullPercent" | "distinctCount"] = value;
  }
  for (const [key, value] of Object.entries({ type, minValue, maxValue, error })) {
    if (value === undefined) continue;
    if (typeof value !== "string") return null;
    column[key as "type" | "minValue" | "maxValue" | "error"] = value;
  }
  for (const [key, value] of Object.entries({ sampleValues, warnings })) {
    if (value === undefined) continue;
    if (!isTexts(value)) return null;
    column[key as "sampleValues" | "warnings"] = [...value];
  }
  return column;
}

/**
 * `answer` copied as a data profile, each member read once, or null where it is not one: a text `tableName`, a finite
 * `totalRows`, a list of column profiles (`columnProfileOf`), and `omittedColumns`, absent or undefined, or a list of
 * texts.
 */
function profileOf(answer: unknown): ProfileData | null {
  const record = recordOf(answer);
  if (record === null) return null;
  const { tableName, totalRows, columns, omittedColumns } = record;
  if (typeof tableName !== "string" || !isFigure(totalRows) || !Array.isArray(columns)) return null;
  const copied: ColumnProfile[] = [];
  for (const column of columns) {
    const read = columnProfileOf(column);
    if (read === null) return null;
    copied.push(read);
  }
  if (omittedColumns !== undefined && !isTexts(omittedColumns)) return null;
  return {
    tableName,
    totalRows,
    columns: copied,
    ...(omittedColumns === undefined ? {} : { omittedColumns: [...omittedColumns] }),
  };
}

/**
 * Asks the host for the SQL Studio's server writes with a provider package engine's own functions: what its
 * `writeEngineSql` answered for `connection` and `input`. Always rejects with an `Error` whose message is a sentence the
 * user reads.
 */
type EngineSqlWriter = <I extends SqlWritingInput>(
  connection: DatabaseConnection,
  input: I,
) => Promise<SqlWritingAnswerOf<I["form"]>>;

/**
 * Asks the host for the request of a provider package engine's object: the text its `writeObjectRequest` answered for
 * `connection` and `input`. Always rejects with an `Error` whose message is a sentence the user reads.
 */
type ObjectRequestWriter = (connection: DatabaseConnection, input: ObjectRequestInput) => Promise<string>;

/**
 * The host's answer, COPIED as it is counted, and the copy is what everything downstream reads.
 *
 * A copy rather than a measurement of the host's own object, and that is the whole repair of fix
 * round 1. The round-1 form counted the answer and then handed the ORIGINAL on, which made the
 * bound a claim about how many times a value is read and by whom. Two host answers broke it,
 * both MEASURED inside `tests/components/studio/embedded-source.test.tsx` before this form
 * existed:
 * - REUSE. The walk carried one `seen` set across the whole answer, so every occurrence after the
 *   first cost nothing, while `ApplyPreviewDialog` draws `consequences.map` occurrence by
 *   occurrence. Six consequences that were ONE object holding a one-million-character `observed`
 *   were accepted and all six were drawn: 6,000,456 characters in the DOM against a 4,400,000
 *   bound.
 * - A GETTER. The walk read a property, the shape predicate read it again and the renderer a third
 *   time. An `observed` answering "small" once and two million characters afterwards measured as
 *   five characters and drew 2,000,076. The same trick makes the bytes a reader approves differ
 *   from the bytes a host is later handed, which is this shell's only tie to the sealed-plan rule:
 *   there is no plan token on this path, so the snapshot IS the seal.
 *
 * So each property is read EXACTLY ONCE, into a copy, and the copy is what is returned. The
 * measured characters are the drawn characters by construction.
 *
 * OVER THE SAME KEYS THE SHAPE CHECK READS, which is `Object.getOwnPropertyNames` and not
 * `Object.entries`. `hasExactKeys` in `src/lib/api/object-edit-wire.ts` reads own property NAMES,
 * enumerable or not, so a non-enumerable `observed` is judged, narrowed and rendered while an
 * `Object.entries` walk never sees it at all. That was the third defeat, found while repairing the
 * first two and tested beside them.
 *
 * `seen` holds each source object's copy AND what that copy cost, so a repeated reference is
 * charged again without being walked again, and a CYCLE terminates: a back edge meets an
 * in-progress entry whose recorded cost is still zero, is charged nothing, and takes the copy that
 * is being built, so the copy carries the cycle rather than refusing it.
 *
 * Not `JSON.stringify(value).length`, for three reasons and only the third is about the copy.
 * `stringify` answers `undefined` rather than a string for an undefined input, so the length read
 * would throw, and a host that returns nothing is a shape this seam must survive. It honours
 * `toJSON`, so a host object could answer a short string for itself and pass a bound its real
 * strings do not. And its copy is unbounded: it is complete before its length can be looked at,
 * where this one stops the moment the budget is gone. That last reason is a difference of degree
 * and not of kind, and the round-1 docblock overstated it: this walk allocates a key-name array
 * per object level before the budget can abort inside that level, so a host answer with five
 * million one-character keys allocates a five-million-entry array first. Smaller than a copy of
 * the strings themselves, and bounded by nothing here either.
 *
 * A pathologically DEEP host answer overflows the stack here rather than being counted. That is a
 * RangeError inside the `async` wrapper below, so it becomes a rejected promise and a visible
 * failed build or failed apply, which is the same outcome as an overrun and never a page-level
 * throw.
 */
interface AnswerCopy {
  /** How much budget is LEFT; the walk throws the seam's sentence as soon as it goes negative. */
  left: number;
  readonly sentence: string;
  readonly seen: Map<object, { readonly copy: unknown; cost: number }>;
}

function spend(walk: AnswerCopy, characters: number): void {
  walk.left -= characters;
  if (walk.left < 0) throw new Error(walk.sentence);
}

function copyWithin(value: unknown, walk: AnswerCopy): unknown {
  if (typeof value === "string") {
    spend(walk, value.length);
    return value;
  }
  // Numbers, booleans, null, undefined and a function all cost nothing and are carried through as
  // they are. Nothing renders them by length, and the shape predicates refuse the ones that are
  // not what a field declares.
  if (typeof value !== "object" || value === null) return value;

  const already = walk.seen.get(value);
  if (already !== undefined) {
    spend(walk, already.cost);
    return already.copy;
  }

  const before = walk.left;
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    const entry = { copy, cost: 0 };
    walk.seen.set(value, entry);
    for (const item of value) copy.push(copyWithin(item, walk));
    entry.cost = before - walk.left;
    return copy;
  }

  const copy: Record<string, unknown> = {};
  const entry = { copy, cost: 0 };
  walk.seen.set(value, entry);
  for (const key of Object.getOwnPropertyNames(value)) {
    spend(walk, key.length);
    // ONE read of the property, which is what makes a getter's second answer unreachable.
    const held = copyWithin((value as Record<string, unknown>)[key], walk);
    // `defineProperty` and not an assignment, because `copy["__proto__"] = x` sets the prototype
    // instead of adding a key, and a host answer names its own keys.
    Object.defineProperty(copy, key, { value: held, enumerable: true, writable: true, configurable: true });
  }
  entry.cost = before - walk.left;
  return copy;
}

/**
 * The snapshot of the host's answer, or a THROW carrying `sentence`, which both seams turn into a
 * visible failure.
 *
 * WHAT THE HOST GETS BACK, said out loud because it is a constraint on an adopter: the plan handed
 * to `objectEditor.apply` is this snapshot of the plan the reader approved, not the object the
 * host built. A host must therefore bind its own preview to its own apply through a VALUE the plan
 * carries, `planId`, rather than through object identity: a `WeakMap` keyed on the plan it
 * returned will not find this one. That is the cost of the bytes drawn being the bytes sent.
 */
function withinAnswerBound(answer: unknown, sentence: string): unknown {
  return copyWithin(answer, { left: EMBEDDED_ANSWER_CHARACTER_LIMIT, sentence, seen: new Map() });
}

/**
 * What the last catalog read that ended wrote: the objects, and the id of the connection the read was for, whether it
 * answered or ended with nothing read, or null for none (#3762).
 */
interface SchemaRead {
  readonly owner: string | null;
  readonly objects: readonly DetailedObject[];
}

/** No objects. One value, so every render that hands out none hands out the same empty list. */
const NO_OBJECTS: readonly DetailedObject[] = Object.freeze([]);

/** No read has ended. */
const NO_SCHEMA_READ: SchemaRead = Object.freeze({ owner: null, objects: NO_OBJECTS });

/** A read of `owner` that ended with no objects: it failed, or nothing of it is read. */
const nothingRead = (owner: string | null): SchemaRead => Object.freeze({ owner, objects: NO_OBJECTS });

interface UseConnectionAdapterParams {
  connections: WorkspaceConnection[];
  onSchemaFetch: (connectionId: string) => Promise<readonly DetailedObject[]>;
  onObjectsFetch: WorkspaceObjectReader;
}

export function useConnectionAdapter({
  connections: externalConnections,
  onSchemaFetch,
  onObjectsFetch,
}: UseConnectionAdapterParams) {
  const engineCatalog = useEngineCatalog();
  // Stamped once, at mount: a clock read is impure, so it stays out of the render-time mapping.
  const [mountedAt] = useState(() => new Date());
  const connections: DatabaseConnection[] = useMemo(
    () =>
      externalConnections.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        createdAt: new Date(mountedAt),
        managed: true,
        // A hand-written field list, so a host field this forgets is dropped in silence.
        // Forgetting this one reads the catalog the host asked it not to (#765).
        skipObjectScan: c.skipObjectScan,
      })),
    [externalConnections, mountedAt],
  );

  // The selection is held by ID, not by object, so it resolves against the host's
  // CURRENT list during render instead of being repaired by an effect one render
  // later. Holding the object also meant a host that renamed a connection in place
  // kept being served the captured one — the "still in the list?" test matched on
  // id, so nothing re-synced.
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null);
  /**
   * The objects the last catalog read that ended wrote, with the id of the connection that read was for, written together,
   * or none (#3762). `schema` below hands them out only while that connection is the open one, and `isLoadingSchema`
   * reads from it whether the open connection's read has ended yet. The owner of the objects is the connection id, and
   * by decision not the database a read would reach, as it is in standalone Studio (`readOwner` in
   * src/lib/connection-read-target.ts, #3811): the host's `onSchemaFetch` is addressed by the id alone, and a
   * `WorkspaceConnection` carries no host or database this hook could tell a move by. So a connection the host re-points
   * in place keeps its objects until its next read ends, and a host that re-points one gives it a new id, as
   * docs/EMBEDDING.md says.
   */
  const [schemaRead, setSchemaRead] = useState<SchemaRead>(NO_SCHEMA_READ);
  /** The id of the connection whose catalog read is in flight, or null while none is. */
  const [readingFor, setReadingFor] = useState<string | null>(null);
  /**
   * Why the current connection's last catalog read was rejected, in the rejection's own words, and which connection that
   * read was for, or null (#3749). An empty `schema` alone reads the same as a database with no objects, so the
   * shell's schema-error line and the surfaces that draw the schema are handed the message too, as standalone Studio
   * hands them its `schemaError`.
   */
  const [failedRead, setFailedRead] = useState<{ connectionId: string; message: string } | null>(null);
  /** The connection whose deferred catalog read the user has explicitly asked for, by id. */
  const [scanRequested, setScanRequested] = useState<string | null>(null);

  // The two facts the shell's refusal line can state (FND-1), each held as the id of the connection it names and read
  // against the host's current list on every render, so the line never outlives what it says.
  /**
   * The connection whose pick was last refused, by id, until a pick is accepted, the line is dismissed, or the host
   * retypes the open connection.
   */
  const [refusedPickId, setRefusedPickId] = useState<string | null>(null);
  /** The text of a line about the host's list that the reader dismissed, so the same list does not draw it again. */
  const [dismissedListLine, setDismissedListLine] = useState<string | null>(null);
  /** The id of the held connection the host retyped, as of the last render, so a new retype is told from a repeat. */
  const [lastRetypedHeldId, setLastRetypedHeldId] = useState<string | null>(null);

  // Resolution is by id ONLY — no positional tail. An embedded shell still shows
  // a connection by itself when nothing has been chosen yet, but that fallback
  // is resolved once and then HELD as the id below, because re-resolving it
  // positionally on every render let the host move the selection: prepend or
  // reorder the list and the editor silently points at a database nobody picked,
  // with a schema re-fetch behind it (StudioWorkspace keys that fetch on
  // `activeConnection?.id`).
  //
  // The held id resolves only to a listed connection whose type names an engine the library's catalog serves (FND-1,
  // `engineRefusal`). A host is ordinary JavaScript, so a `WorkspaceConnection` may carry a type this package serves no
  // engine of, no type, or a type that is not text; such a connection is listed, and the sidebar marks it unavailable,
  // but it is never the active one.
  const activeConnection = useMemo(
    () => connections.find((c) => c.id === activeConnectionId && engineRefusal(engineCatalog, c.type) === null) ?? null,
    [engineCatalog, connections, activeConnectionId],
  );

  /** The held connection while the host lists it under a type no provider can open: the host retyped it (FND-1). */
  const retypedHeld =
    activeConnection === null && activeConnectionId !== null
      ? connections.find((c) => c.id === activeConnectionId)
      : undefined;

  // React's documented adjust-state-while-rendering guard (react.dev, "You Might
  // Not Need an Effect" — adjusting some state when a prop changes). It commits
  // the fallback for every way the id can fail to resolve to a listed connection:
  // nothing chosen yet, the choice cleared, and the chosen connection dropped by
  // the host. The fallback is the first listed connection a provider can open, or
  // none, as the standalone hook chooses (`defaultConnection`). It terminates: the
  // id is set only when it differs from the fallback's, and the fallback comes from
  // the very list it just failed against, so the next pass resolves it, or holds
  // null and changes nothing.
  //
  // A connection still listed under the held id but no longer openable is a host list
  // that retyped the open connection, and the id is HELD, not replaced: the shell
  // opens nothing in its place, as the monitoring and Operations pickers keep such a
  // connection shown (`shownConnection`), so a statement is never sent to a database
  // the reader did not pick, and the same connection opens again when the host gives
  // its type back. The refusal line below says why nothing is open.
  if (activeConnection === null && retypedHeld === undefined) {
    const fallbackId = defaultConnection(engineCatalog, connections, null)?.id ?? null;
    if (fallbackId !== activeConnectionId) setActiveConnectionId(fallbackId);
  }

  // The same guard, for a retype of the held connection: it is newer than any pick refused before it, so the refused
  // pick is forgotten and the line says why the open connection closed. A pick refused after the retype is kept.
  const retypedHeldId = retypedHeld?.id ?? null;
  if (retypedHeldId !== lastRetypedHeldId) {
    setLastRetypedHeldId(retypedHeldId);
    if (retypedHeldId !== null) setRefusedPickId(null);
  }

  /** The refused pick's connection as the host lists it now, while it is still listed and still refused. */
  const refusedPick = refusedPickId === null ? undefined : connections.find((c) => c.id === refusedPickId);
  const pickRefusal = refusedPick === undefined ? null : engineRefusal(engineCatalog, refusedPick.type);
  // The same guard, for the refused pick: once the host makes that connection openable or drops it, the fact is gone,
  // so it is forgotten rather than drawn again should the host later list it under such a type once more.
  if (refusedPickId !== null && pickRefusal === null) setRefusedPickId(null);

  /**
   * What the host's list leaves unopened while no connection is open: the held connection the host retyped, otherwise
   * the first listed connection whose type names no provider. Null while a connection is open, and for an empty list.
   */
  const listSubject =
    activeConnection === null
      ? (retypedHeld ?? connections.find((c) => engineRefusal(engineCatalog, c.type) !== null))
      : undefined;
  const listRefusal = listSubject === undefined ? null : engineRefusal(engineCatalog, listSubject.type);
  const listNotice =
    listSubject === undefined || listRefusal === null
      ? null
      : unavailableConnectionNotice(listSubject, listRefusal.sentence);
  // A dismissed line about the list stays dismissed while the host passes the same list again, even as a fresh array on
  // every render, and is forgotten as soon as the list says something else, so the next such change is drawn.
  if (dismissedListLine !== null && listNotice?.description !== dismissedListLine) setDismissedListLine(null);

  /**
   * The refusal the shell draws on a line of its own, since it mounts no toaster (FND-1). A refused pick is stated while
   * that connection is still listed and still refused, until a pick is accepted, the line is dismissed, or the host
   * retypes the open connection, which is the newer fact. Otherwise,
   * while no connection is open, the line says which listed connection the host left unopenable, until the reader
   * dismisses it or the host's list changes what it says. Null when there is nothing to say.
   */
  const connectionRefusal: UnavailableNotice | null =
    refusedPick !== undefined && pickRefusal !== null
      ? unavailableConnectionNotice(refusedPick, pickRefusal.sentence)
      : listNotice !== null && listNotice.description !== dismissedListLine
        ? listNotice
        : null;

  /**
   * The setter every picker of this shell gets (the sidebar). Answers whether it selected: a connection whose type
   * names no provider is refused by name on the shell's refusal line and changes nothing (FND-1). Null clears the
   * choice, and the shell then shows the first listed connection a provider can open, or none.
   */
  const setActiveConnection = useCallback(
    (conn: DatabaseConnection | null): boolean => {
      if (conn !== null && engineRefusal(engineCatalog, conn.type) !== null) {
        setRefusedPickId(conn.id);
        return false;
      }
      setActiveConnectionId(conn?.id ?? null);
      setRefusedPickId(null);
      return true;
    },
    [engineCatalog],
  );

  /**
   * Clears the refusal line; the selection is unchanged. A refused pick's line goes first, then the list's. When the
   * refused pick is the connection the list's line names, the two lines say the same thing, so both go at once.
   */
  const dismissConnectionRefusal = useCallback(() => {
    if (refusedPickId !== null) setRefusedPickId(null);
    if (refusedPickId === null || refusedPickId === listSubject?.id) {
      setDismissedListLine(listNotice?.description ?? null);
    }
  }, [refusedPickId, listSubject, listNotice]);

  /**
   * Which catalog read is the CURRENT one (#789).
   *
   * `onSchemaFetch` is the HOST's callback, so its latency is not this hook's to bound: a read
   * for connection A can settle after the reader has moved to B, and every write below asks
   * first. The rule is stated once in `useReadGeneration` and used by both shells rather than
   * written twice, which is how the standalone hook came to have it and this one not.
   */
  const reads = useReadGeneration();

  const readSchema = useCallback(
    async (conn: DatabaseConnection) => {
      const isCurrent = reads.begin();
      setReadingFor(conn.id);
      // This read is now the current one, so an earlier read's failure no longer describes what is on screen. Standalone
      // Studio keeps its message until the read ends (`schemaError` in src/hooks/use-connection-manager.ts), and the
      // difference is intended (#3832): this shell mounts no toaster, so its line above the tabs going away is all that
      // says Try again was taken, and its coming back all that says a second read failed with the same message. Until that
      // read ends the Docs tab and the dialogs draw an empty schema.
      setFailedRead(null);
      try {
        const result = await onSchemaFetch(conn.id);
        if (isCurrent()) setSchemaRead({ owner: conn.id, objects: result });
      } catch (error) {
        // A read the reader has moved on from reports nothing at all: clearing the list here
        // would blame the CURRENT connection for a read that was never issued against it.
        if (isCurrent()) {
          setSchemaRead(nothingRead(conn.id));
          // A non-Error rejection carries no sentence to quote; standalone's `readSchema` says the same for one.
          setFailedRead({ connectionId: conn.id, message: error instanceof Error ? error.message : "Unknown error" });
        }
      } finally {
        // Only the current read owns the flag; a superseded one clearing it would report the
        // newer read as finished while it is still in flight.
        if (isCurrent()) setReadingFor(null);
      }
    },
    [onSchemaFetch, reads],
  );

  /**
   * Whether THIS connection's catalog reads are deferred right now (#765).
   *
   * The same rule as `src/hooks/use-connection-manager.ts`, written again rather than
   * shared, because these two hooks share no state and no request layer: one reads the
   * studio's own routes and the other calls back into the host. What is shared is the
   * FIELD, and the reader's request is held here too as the connection's id rather than as
   * a boolean, so the next deferred connection is not already loaded.
   */
  const scanDeferred = useCallback(
    (conn: DatabaseConnection) => conn.skipObjectScan === true && scanRequested !== conn.id,
    [scanRequested],
  );

  const fetchSchema = useCallback(
    async (conn: DatabaseConnection) => {
      if (scanDeferred(conn)) {
        // This supersedes any read in flight, exactly as a read does: the reader has moved to a
        // connection that reads NOTHING, so an answer still on its way for the previous one must
        // not land under this connection's name.
        reads.supersede();
        // Nothing was read for THIS connection, so the previous one's tables may not stay
        // on screen under its name (D31). `readSchema` is the only other writer.
        setSchemaRead(nothingRead(conn.id));
        setFailedRead(null);
        // The superseded read will not clear this: its own `finally` asks whether it is still
        // current and it is not. Nothing is being read here, so a spinner would report a read
        // that is never going to answer.
        setReadingFor(null);
        return;
      }
      await readSchema(conn);
    },
    [readSchema, reads, scanDeferred],
  );

  /**
   * Empties the object list when no connection is open, and supersedes any read in flight exactly as `fetchSchema` does
   * for a deferred connection, so the previous connection's late answer cannot land while nothing is open.
   */
  const clearSchema = useCallback(() => {
    reads.supersede();
    setSchemaRead(nothingRead(null));
    setFailedRead(null);
    setReadingFor(null);
  }, [reads]);

  /** Read what opening this connection would have read, because the user asked. */
  const loadObjects = useCallback(() => {
    if (activeConnection === null) return;
    setScanRequested(activeConnection.id);
    void readSchema(activeConnection);
  }, [activeConnection, readSchema]);

  /**
   * What the object tree reads through, in this shell (#789, B76).
   *
   * The tree's own default posts to `/api/db/objects/*`, and this package ships no such route:
   * that path belongs to whatever server the host mounted the workspace in, and the connection
   * built above carries no host, port or file path for it to open anyway. So each read is
   * translated into the host's own call, one lazy read at a time.
   *
   * The connection arrives as an ARGUMENT rather than through the closure, which is what keeps
   * this value stable across renders: the tree re-issues its reads whenever its source changes
   * identity, so a source rebuilt per render would read for ever.
   */
  const objectSource = useMemo<ObjectSource>(
    () => (conn, request) => {
      switch (request.route) {
        case "containers":
          return onObjectsFetch.listContainers(conn.id, request.parent);
        case "counts":
          return onObjectsFetch.countObjects(conn.id, request.container);
        case "list":
          return onObjectsFetch.listObjects(conn.id, request.container, request.kind);
        case "describe":
          // UNREACHABLE while `readsColumns` below is honoured, and a rejected promise rather
          // than a `throw` or a silent `undefined`. `undefined` would fail the tree's shape check
          // and report "answered with a body this tree cannot render", which blames the host's
          // answer for a method the host never declared. A bare `throw` is caught in production,
          // because this arrow is called inside `readThrough`, which is `async`, but it makes the
          // function's declared `Promise<unknown>` a lie for any direct caller: the hook test for
          // this arm could not be written as `await expect(...).rejects.toThrow(...)`. CALLED
          // BOUND, like the three arms above it.
          return onObjectsFetch.describeObject === undefined
            ? Promise.reject(new Error("This host reads no object detail"))
            : onObjectsFetch.describeObject(conn.id, request.path, request.kind);
      }
    },
    [onObjectsFetch],
  );

  /**
   * Whether the host can answer the tree's describe read, which is what draws a twisty on a table.
   *
   * Beside the source rather than inside it: the tree has to know BEFORE it renders a row, and an
   * affordance withheld is the whole of the degradation. A plain boolean, so it is stable without
   * a memo.
   */
  const readsColumns = onObjectsFetch.describeObject !== undefined;

  /**
   * The source read's own seam, which is not a tree read (#789 Phase 2).
   *
   * Beside `objectSource` and deliberately not a fourth arm inside it. That switch is
   * exhaustive with no `default`, so a fourth arm would have to produce a value for a host that
   * declared no `readObjectSource`, which is a state the seam does not reach at all: this value
   * is `undefined` in exactly that case, and an absent reader is what removes the affordance.
   * The tree's request union is also the tree CACHE's vocabulary, and a definition is not a
   * cached listing.
   *
   * `undefined` when the host declared nothing, which is the B76 answer rather than an errored
   * read: no reader, so no `onViewSource`, so no menu item, so no tab, so nothing to fail.
   *
   * `useMemo` for the same reason `objectSource` is one: the viewer's read effect lists its
   * reader among its dependencies, so a value rebuilt on every render would re-run it, and the
   * connection arrives as an ARGUMENT rather than through this closure so the identity does not
   * move when the selection does.
   *
   * `async` IS LOAD-BEARING and it is the whole host-trust guard on this seam. A host is
   * ordinary JavaScript, so the declared `Promise<ObjectSourceDocument>` is not a runtime
   * guarantee, and the viewer's read effect does `reader(...).then(...)` with no `try`. Measured
   * on the plain-arrow form: a host that threw before returning gave an uncaught `Error` out of
   * `commitHookEffectListMount`, and a host that returned `undefined` gave
   * `TypeError: undefined is not an object (evaluating '...then')` at the same place. Both are
   * render-phase throws, so they take the adopter's whole page down rather than one tab. The
   * `async` wrapper turns the first into a rejection the viewer's error arm already renders with
   * the host's own sentence, and the second into a resolved non-document the viewer's shape
   * check already refuses. Two tests in
   * `tests/components/studio/embedded-source.test.tsx` drive exactly these two shapes.
   */
  const sourceReader = useMemo<ObjectSourceReader | undefined>(() => {
    const read = onObjectsFetch.readObjectSource;
    if (read === undefined) return undefined;
    return async (conn, path, kind) => read(conn.id, path, kind);
  }, [onObjectsFetch]);

  /**
   * The REQUEST seam, built beside `sourceReader` and for its reasons: what the shell asks for the text of a tree
   * click, of Generate Query, of Generate Test Data or of a row action on an engine whose provider package writes its own requests
   * (`WorkspaceObjectReader`'s `writeObjectRequest`).
   *
   * `undefined` when the host declared no `writeObjectRequest`, which is B76's answer: the shell then offers no such
   * request and says why, rather than asking a method that is not there.
   *
   * BOUND: the method is called with `.call(onObjectsFetch, ...)`, so a host class whose method reaches `this` is
   * answered as it would be called on the object. `async` IS LOAD-BEARING, as it is on `sourceReader`: a method that
   * throws before returning becomes a rejection, and one that returns no promise answers a value the check below
   * refuses. The host is handed a frozen input whose path is a frozen copy and whose columns are frozen records of each
   * column's name and type alone, so it cannot write into the shell's own and reads no other member of a column row,
   * with `namesKey: true` where the path names one key and no such member otherwise, and the object's readable pieces as
   * a frozen list of frozen copies where the input states them and no such member otherwise. A row action's input is
   * handed as a frozen record of its form, a frozen copy of its path, its action and its kind alone, and Generate Test
   * Data's as a frozen record of its form, a frozen copy of its path, its columns as above, its row count and a frozen
   * copy of its unique columns alone.
   *
   * The answer is held to the request form with the SDK's own check, the one the server holds a package's answer to
   * (`checkFunctionAnswer` at a request slot), whatever backend the host has; a decline (null) is not a text either.
   * Anything else rejects with `UNREADABLE_REQUEST_ANSWER`, quoting nothing. A rejection is the host's own `Error`
   * where it carries a sentence, else `REQUEST_WRITER_FAILED`, so the shell always has a sentence to draw.
   */
  const requestWriter = useMemo<ObjectRequestWriter | undefined>(() => {
    const write = onObjectsFetch.writeObjectRequest;
    if (write === undefined) return undefined;
    return async (connection, input) => {
      const handed: ObjectRequestInput =
        input.form === "rowAction"
          ? Object.freeze({
              form: input.form,
              path: Object.freeze([...input.path]),
              action: input.action,
              kind: input.kind,
            })
          : input.form === "insert"
            ? Object.freeze({
                form: input.form,
                path: Object.freeze([...input.path]),
                columns: Object.freeze(input.columns.map(({ name, type }) => Object.freeze({ name, type }))),
                rows: input.rows,
                unique: Object.freeze([...input.unique]),
              })
            : Object.freeze({
                form: input.form,
                path: Object.freeze([...input.path]),
                columns: Object.freeze(input.columns.map(({ name, type }) => Object.freeze({ name, type }))),
                ...(input.namesKey === true ? { namesKey: true as const } : {}),
                ...(input.readRanges === undefined
                  ? {}
                  : { readRanges: Object.freeze(input.readRanges.map((piece) => Object.freeze({ ...piece }))) }),
              });
      let answer: unknown;
      try {
        answer = await write.call(onObjectsFetch, connection.id, handed);
      } catch (error) {
        throw error instanceof Error && error.message !== "" ? error : new Error(REQUEST_WRITER_FAILED);
      }
      const check = checkFunctionAnswer("/editor/dialect/requestFunctions/table", answer, []);
      if (check.kind === "refused" || check.answer === null) throw new Error(UNREADABLE_REQUEST_ANSWER);
      return check.answer;
    };
  }, [onObjectsFetch]);

  /**
   * The PROFILE seam, built beside `requestWriter` and for its reasons: what the shell's profiler asks for the data
   * profile of one object (`WorkspaceObjectReader`'s `readObjectProfile`).
   *
   * `undefined` when the host declared no `readObjectProfile`, which is B76's answer: the shell then offers no Profile
   * item, rather than asking a method that is not there.
   *
   * BOUND, and `async`, for `requestWriter`'s reasons. The host is handed a frozen input whose path and columns are
   * frozen copies, so it cannot write into the shell's own. The answer is copied as a data profile (`profileOf`), so the
   * profiler draws only figures of the profile's shape and never the host's own objects; anything else rejects with
   * `UNREADABLE_PROFILE_ANSWER`, quoting nothing. A rejection is the host's own `Error` where it carries a sentence, else
   * `PROFILE_READER_FAILED`, so the profiler always has a sentence to draw.
   */
  const profileReader = useMemo<ObjectProfileReader | undefined>(() => {
    const read = onObjectsFetch.readObjectProfile;
    if (read === undefined) return undefined;
    return async (connectionId, input) => {
      const handed: ObjectProfileInput = Object.freeze({
        path: Object.freeze([...input.path]),
        columns: Object.freeze([...input.columns]),
      });
      let answer: unknown;
      try {
        answer = await read.call(onObjectsFetch, connectionId, handed);
      } catch (error) {
        throw error instanceof Error && error.message !== "" ? error : new Error(PROFILE_READER_FAILED);
      }
      const profile = profileOf(answer);
      if (profile === null) throw new Error(UNREADABLE_PROFILE_ANSWER);
      return profile;
    };
  }, [onObjectsFetch]);

  /**
   * The SQL WRITING seam, built beside `requestWriter` and for its reasons: what the shell asks for the SQL Studio's
   * server writes with a provider package engine's own SQL writing functions (`WorkspaceObjectReader`'s
   * `writeEngineSql`), an export's chunks among them.
   *
   * `undefined` when the host declared no `writeEngineSql`, which is B76's answer: the shell then refuses those forms
   * with its own sentence and writes nothing (src/lib/export/sql-export-chunks.ts).
   *
   * BOUND, and `async`, for `requestWriter`'s reasons. The answer is copied as its form: a text, or values and binds,
   * each a list of texts; anything else rejects with `UNREADABLE_SQL_ANSWER`, quoting nothing, and the arm the input's
   * form does not ask for with that form's sentence (`answerOfForm`). A rejection is the host's
   * own `Error` where it carries a sentence, else `SQL_WRITER_FAILED`.
   */
  const sqlWriter = useMemo<EngineSqlWriter | undefined>(() => {
    const write = onObjectsFetch.writeEngineSql;
    if (write === undefined) return undefined;
    return async <I extends SqlWritingInput>(connection: DatabaseConnection, input: I) => {
      const read = (written: SqlWritingAnswer) => answerOfForm(input.form as I["form"], written);
      let answer: unknown;
      try {
        answer = await write.call(onObjectsFetch, connection.id, input);
      } catch (error) {
        throw error instanceof Error && error.message !== "" ? error : new Error(SQL_WRITER_FAILED);
      }
      const record = typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>) : {};
      if (typeof record.text === "string") return read(Object.freeze({ text: record.text }));
      const texts = (value: unknown): value is string[] =>
        Array.isArray(value) && value.every((item) => typeof item === "string");
      if (texts(record.values) && texts(record.binds)) {
        return read(
          Object.freeze({ values: Object.freeze([...record.values]), binds: Object.freeze([...record.binds]) }),
        );
      }
      throw new Error(UNREADABLE_SQL_ANSWER);
    };
  }, [onObjectsFetch]);

  /**
   * The APPLY seam, built beside `sourceReader` and for all of its reasons (#789 Phase 3).
   *
   * `undefined` when the host declared no `objectEditor`, which is what withholds `onApply` from
   * the pane, which is what leaves an existing adopter's Source tab exactly as Phase 2 shipped it:
   * no bar, no sentence, no draft. The absent-affordance rule the read seam states, applied to a
   * seam that WRITES, where it matters more.
   *
   * BOUND, on both methods, and that is not a style choice. `const { build } = host.objectEditor`
   * followed by `build(...)` calls with no receiver, so an adopter whose `build` reaches
   * `this.clients[id]` gets a TypeError instead of a plan. The read seam's docblock above records
   * the same fault for a provider, and this is the same fault on the other direction of travel.
   *
   * `async` IS LOAD-BEARING, exactly as it is on `sourceReader`, and the measurement behind it is
   * the read seam's: a host that threw before returning gave an uncaught `Error` and a host that
   * returned `undefined` gave `TypeError: undefined is not an object (evaluating '...then')`.
   * `ObjectSourceView` calls both of these methods with `.then(onValue, onError)` and no `try`, so
   * without the wrapper the first is a throw inside a click handler and the second is a TypeError
   * at the same place. With it, the first is a rejection the pane reports as a failed build or a
   * failed apply, and the second is a resolved non-answer the pane's own shape narrowing refuses.
   *
   * WHAT THIS SEAM DOES NOT DO is narrow the host's answer to `ObjectEditBuild` or
   * `ObjectEditOutcome`. `ObjectSourceApplier` returns `unknown` on both methods and
   * `ObjectSourceView` narrows with `isObjectEditBuildResponseShape` and
   * `isObjectEditOutcomeShape` before it draws anything, so a second copy of those predicates here
   * would be a second implementation of one boundary, on one of the two shells. The size bound
   * above is here because this is the file that could carry it, and NOT because the standalone
   * path is covered: measured, its two routes bound only what they receive. That measurement and
   * the filing that follows from it are in the bound's own docblock.
   */
  const sourceApplier = useMemo<ObjectSourceApplier | undefined>(() => {
    const editor = onObjectsFetch.objectEditor;
    if (editor === undefined) return undefined;
    return {
      async build(connection, request) {
        return withinAnswerBound(await editor.build(connection.id, request), UNREADABLE_BUILD_ANSWER);
      },
      async apply(connection, plan, _planToken, acknowledged) {
        return withinAnswerBound(await editor.apply(connection.id, plan, acknowledged), UNREADABLE_APPLY_ANSWER);
      },
    };
  }, [onObjectsFetch]);

  /**
   * The open connection's objects: the last read's only while it was a read of the connection open now, none otherwise
   * (#3762). Derived during render, so the render that opens another connection, before the shell's effect has issued
   * its read, already hands no surface the previous connection's objects under the new one's name.
   */
  const schema =
    activeConnection !== null && schemaRead.owner === activeConnection.id ? schemaRead.objects : NO_OBJECTS;

  /**
   * Whether the open connection's objects are being read: its read is in flight, or no read of it has ended yet and one is
   * coming, because the shell reads every connection it opens unless its scan is deferred (#3762). Derived during render
   * like `schema`, so the render that opens another connection, before the shell's effect has issued its read, already
   * shows the loading state rather than an empty database. False with no connection open.
   */
  const isLoadingSchema =
    activeConnection !== null &&
    (readingFor === activeConnection.id ||
      (schemaRead.owner !== activeConnection.id && !scanDeferred(activeConnection)));

  // The same derivation as the standalone shell's, so a host's `readRanges` reaches the
  // generators and never the AI panels (spec E13).
  const schemaContext = useMemo(() => schemaContextOf(schema), [schema]);

  // The embedded shell's stand-in for `useProviderMetadata`: it has no
  // `/api/db/provider-meta` of its own and holds no credentials to describe, so
  // the host declares each connection's capabilities and wording alongside it
  // (#427). Absent stays `null` — the same value this hook returned before the
  // fields existed, which every consumer already reads as "provider unknown".
  const metadata = useMemo<ProviderMetadata | null>(() => {
    // Nothing is declared for no connection, and comparing ids with none open would match a host record with no id.
    if (activeConnection === null) return null;
    const declared = externalConnections.find((c) => c.id === activeConnection.id);
    if (!declared?.capabilities) return null;
    // `labels` is optional for the host on purpose: every consumer reads it
    // through `?.` and falls back to its own base wording, so a host that only
    // knows the capabilities does not have to restate fifteen strings. It is
    // optional on `ProviderMetadata` too, so this passes it through as-is rather
    // than casting `undefined` into a field declared required.
    return { capabilities: declared.capabilities, labels: declared.labels };
  }, [externalConnections, activeConnection]);

  return {
    metadata,
    connections,
    setConnections: (() => {}) as React.Dispatch<React.SetStateAction<DatabaseConnection[]>>,
    activeConnection,
    setActiveConnection,
    schema,
    isLoadingSchema,
    /**
     * Why the open connection's last catalog read was rejected, or null. Read against the open connection, so the render
     * that opens another one, before its own read starts, draws nothing about the connection it left.
     */
    schemaError: failedRead !== null && failedRead.connectionId === activeConnection?.id ? failedRead.message : null,
    connectionPulse: null as "healthy" | "degraded" | "error" | null,
    fetchSchema,
    /** Whether the active connection is holding its catalog reads back. */
    objectScanDeferred: activeConnection !== null && scanDeferred(activeConnection),
    loadObjects,
    objectSource,
    /** Whether the host declared a describe read, which is what gives an object row a twisty. */
    readsColumns,
    /** The host's own source read, or `undefined` where it declared none. */
    sourceReader,
    /** The host's own object editor, or `undefined` where it declared none. */
    sourceApplier,
    /** The host's own request writer, held to the request form, or `undefined` where it declared none. */
    requestWriter,
    /** The host's own SQL writer, its answer held to its form, or `undefined` where it declared none. */
    sqlWriter,
    /** The host's own profile reader, its answer held to the profile's shape, or `undefined` where it declared none. */
    profileReader,
    schemaContext,
    clearSchema,
    /**
     * Why a connection is not open: a refused pick while that connection is still listed and refused, otherwise, while
     * nothing is open, the listed connection the host left unopenable. Null when there is nothing to say.
     */
    connectionRefusal,
    dismissConnectionRefusal,
  };
}
