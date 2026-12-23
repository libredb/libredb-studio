/**
 * The run's context snapshot, and the packing that puts part of it in a prompt
 * (#329 T8, epic #325).
 *
 * A run reasons about a schema it has to be told about, and the two obvious ways to
 * tell it are both wrong: reaching a provider BESIDE the M1 enforcement layer, and
 * serialising the whole inventory into every prompt, which spends the context window
 * on tables the task is not about. This module does neither.
 *
 *  - **Every read goes through the audited pipeline, and there are now TWO of them**
 *    (#414). On a dialect with a `catalogCapture`, `captureContextSnapshot` calls
 *    `readCatalogForGrounding`, which composes the statement server-side and drives
 *    it through `executeAuditedOperation` under the read-only profile. On every other
 *    dialect it calls `readObjectInventoryForGrounding`, which asks the provider for
 *    its own object inventory, the reading the sidebar already performs, under the
 *    operations profile, or under the read-only profile for an agent run whose statements
 *    are not SQL (that function decides), so such a run's grounding opens the boundary
 *    its statements will run under and can be refused by it.
 *
 *    The second path is not the objection above returning under a new name, and the
 *    difference is mechanical rather than a matter of degree. What "asking the
 *    provider directly" meant was a call with no operation descriptor naming it, no
 *    policy able to deny it, no budget charged for it and no audit line recording it.
 *    This one has all four: `db.schema.read` is a canonical R0 descriptor, the call
 *    is admitted by the run deadline, costs a statement out of `maxStatementsPerRun`,
 *    is denied or allowed by the same policy as every other reach, and lands on the
 *    audit stream under its own operation id — which an operator can deny on its own
 *    without denying any other agent read. So a snapshot still costs the run
 *    something, is still refusable, and there is still no seam for a faster path.
 *
 *    The two paths are a real asymmetry rather than a transitional state, and the
 *    engines with a `catalogCapture` deliberately do NOT converge on the provider one.
 *    Three reasons, all of them properties the composed path has and this one cannot:
 *    the composed reads are audited STATEMENT BY STATEMENT rather than as one opaque
 *    call; they carry foreign keys, which the provider path cannot on any engine that
 *    does not declare them; and one such engine's inventory is parsed out of the DDL
 *    text the engine stored, which its provider does not expose in the same shape.
 *  - **The catalog path's rows come back out of the run's artifact store**, keyed by
 *    the correlation id the tool returned, and are released once they are read. A
 *    result that has been released or has expired yields no snapshot rather than a
 *    reconstruction from the model-facing text. The provider path does not round-trip
 *    through the store, because it never turned its inventory into text: it returns
 *    the tables themselves and puts a projection of them in the artifact so the call
 *    is still citable. See `readObjectInventoryForGrounding`.
 *  - **No inventory claims to be whole when it is not.** On the provider inventory
 *    path a read of one part that the package refused or failed costs that part, which
 *    the snapshot records as not read (`AgentInventory.unreadParts`), and the rest is
 *    kept. On the composed catalog path a refused foreign key or index read costs that part
 *    the same way (`AgentInventory.unreadCatalogParts`). A refused read of the tables loses
 *    the whole snapshot, because keys and indexes of tables nobody read describe nothing. The
 *    run then continues WITHOUT a snapshot and is told to use `inspect_schema` itself, narrowed.
 *
 * The fingerprint is a function of the inventory and nothing else — not of the
 * reading time, not of the connection — so two identical builds agree and a changed
 * schema does not.
 *
 * A captured inventory is also HELD for its connection, in this process, and that is
 * one of the three places a planning run's grounding can come from (#384). It was the
 * ONLY one until 2026-08-15, which is what made plan mode blind after a restart and
 * on a second replica; a plan run now captures its own inventory when neither its
 * ledger nor this hold has one, and fills the hold in turn. The model stays toolless
 * on every one of those paths. See `holdSnapshotForConnection`.
 *
 * That is what makes the REFRESH free. A capture is recorded in the run's ledger
 * with the inventory attached, so a later drive — including one that resumed after
 * the process died — calls `reusableSnapshot` and re-derives its whole schema
 * context from the record it has already read, performing no database operation at
 * all. The fingerprint is the key: the recorded entry is trusted only when the
 * identity it advertises is the one its own inventory produces.
 *
 * The engines with a `catalogCapture` answer differently and the asymmetry is
 * structural, not cosmetic: one aggregates its columns into one projection per table
 * and keeps its relation and index projections flat, while another has no structured
 * catalog on this path at all (the read-only guard refuses its catalog functions) and
 * its columns, keys and relations are read out of the DDL text the engine stored, by
 * its provider package's DDL reader.
 */

import { createHash } from "node:crypto";
import type { AgentCatalogCapture, CapturedTable, ComposedKindResolver } from "./catalog-rows";
import type { AgentCatalogKind } from "./composed-sql-primitives";
import { namedList } from "./engine-support";
import { type AgentInventoryNoun, TABLE_INVENTORY_NOUN } from "./inventory-noun";
import { UNREAD_CATALOG_PART_NAMES, unlistedInventoryReason, unreadPartSubject } from "./inventory-objects";
import { engineServerDialect } from "./package-dialect";
import {
  type AgentObjectInventoryRead,
  type AgentToolContext,
  type AgentToolOutcome,
  readCatalogForGrounding,
  readObjectInventoryForGrounding,
  refusedErrorKind,
  unlistedReason,
} from "./tools";
import type {
  AgentContextSnapshot,
  AgentInventory,
  AgentInventoryKind,
  AgentInventoryObject,
  AgentRunEvent,
  AgentUnreadCatalogPart,
  AgentUnreadPart,
} from "./types";
import { fenceUntrustedContent, quoteIdentifierForPrompt } from "@/lib/ai/untrusted-content";
import { DatabaseError, ExecutionProfileError, type ExecutionProfileDenyCode } from "@/lib/db/errors";
import { spelledName } from "@libredb/provider-sdk/completion";
import type { ErrorKind } from "@libredb/provider-sdk/errors";
import { declaredKinds, isIndexesUnavailable } from "@/lib/db/object-kinds";
import { type ProviderTextScrub, scrubProviderText } from "@/lib/db/operations/provider-text";
import type { EngineConnection } from "@/lib/db/server-catalog";
import type { ColumnSchema } from "@/lib/types";
import type { AgentEngineCapabilities } from "./engine-view";

/**
 * How much of a catalog a refused capture asked for, against how much it may have.
 *
 * Its own named shape rather than two loose numbers, because it travels: the capture
 * carries it, the `context-unavailable` ledger entry records it, and a reader that had
 * to guess which of two bare integers was the bound is a reader that will guess wrong.
 */
export interface AgentContextRowBudget {
  /** Rows the read produced, or would have. */
  readonly projected: number;
  /** Rows this run's policy allows one read to carry. */
  readonly allowed: number;
}

/**
 * Why a run has no snapshot. Each is a state the capture reports, not a failure of it; whether the run goes on
 * without a snapshot is the drive's decision, which a profile refusal informs (`profileRefusal`).
 */
export type AgentContextUnavailableCode =
  /**
   * A schema read did not complete: refused, denied, out of budget, rejected by the
   * engine — or, on the provider path, never reached, because the connection could not
   * be opened or the execution profile could not be granted.
   *
   * It kept the `CATALOG_` name when the second path arrived, because the code is
   * written into ledgers this server still reads and renaming it would silently
   * reclassify every run recorded before #414. The name is narrower than the set, and
   * the DETAIL is what a reader is shown: each of those causes carries its own sentence.
   */
  | "CATALOG_READ_REFUSED"
  /** The read completed but its rows are no longer in the run's artifact store. */
  | "CATALOG_RESULT_UNAVAILABLE"
  /**
   * The provider's own schema inspection did not answer within the time this call
   * was granted (#414). Its own code and not `CATALOG_READ_REFUSED`, because the two
   * ask an operator for different things: a refusal is a decision somebody made about
   * this run, while this one says the engine is slower to describe itself than a run
   * of this workflow has to spend — which is a fact about the database, and on a large
   * schema an ordinary one.
   */
  | "PROVIDER_INVENTORY_TIMED_OUT";

/**
 * What a capture SPENT, taken from the tracker's own accounting (B13).
 *
 * The capture's reads reach `executeAuditedOperation` through
 * `readCatalogForGrounding` and `readObjectInventoryForGrounding` rather than through
 * the run loop's `runStep`, and `runStep` is the only writer of `tool-completed`. So
 * two or three catalog statements were charged against exactly the ceilings the rail
 * displays and left no entry the rail could fold: an agent-mode drive with no
 * reusable snapshot read "0 of 20 statements" with three already spent, before the
 * model's first turn.
 *
 * MEASURED rather than counted here, and the difference is the whole reason this is a
 * delta of `tracker.usage` around the reading instead of `plan.kinds.length`: what the
 * budget enforces is what the tracker holds, and a read the pipeline denied before
 * `beginExecution` charges nothing while an acquisition failure charges a statement
 * for a call that never ran. A figure composed from the plan would state the reads
 * this module INTENDED; this one states the reads the run paid for.
 *
 * `elapsedMs` is the span the tracker charged the whole capture, which is what
 * `maxTotalRunMs` is measured against — not the engine's own elapsed time, which is
 * the narrower figure a `tool-completed` entry carries.
 */
export interface AgentContextCharge {
  /** Statements the tracker charged this run while the capture was reading. */
  readonly statements: number;
  /** The span it charged them, in milliseconds. */
  readonly elapsedMs: number;
}

/**
 * The execution profile's own refusal of a grounding read, carried on the capture it cost (#1614).
 *
 * The capture never decides whether a run ends on it. Plan mode and the operations workflow continue ungrounded
 * (B48); a run that sends statements is the drive's to end, and the drive needs two things to do it: the code, to
 * record on the run's `context-unavailable` entry, and the error itself, to rethrow so the run's failure is classified
 * on its own type and code. The error stays in memory: the entry records the code, never the error's message, which
 * may carry text a driver wrote.
 */
export interface AgentContextProfileRefusal {
  readonly reasonCode: ExecutionProfileDenyCode;
  readonly error: ExecutionProfileError;
}

export type AgentContextCapture =
  | {
      readonly kind: "captured";
      readonly snapshot: AgentContextSnapshot;
      /**
       * What the reading cost, so the caller can record it (B13). Absent only where
       * a capture was composed by something other than `captureContextSnapshot` —
       * a fixture, or a test driving one of the two inner paths — and an absent
       * charge is recorded as no charge at all rather than as a zero spend.
       */
      readonly charged?: AgentContextCharge;
    }
  | {
      readonly kind: "unavailable";
      readonly reasonCode: AgentContextUnavailableCode;
      /**
       * The two numbers a row-budget refusal named, when that is what refused this
       * capture: how many rows the catalog read projected, and how many the run's
       * policy allows. Present only when the refusal's class is a row budget's, read
       * from that refusal's own sentence (`rowBudgetIn`).
       */
      readonly rowBudget?: AgentContextRowBudget;
      /**
       * What the refused reading cost anyway (B13). A read the engine rejected was
       * admitted, charged and only then answered, so the spend is real even where the
       * inventory is not.
       */
      readonly charged?: AgentContextCharge;
      /**
       * The execution profile's refusal, when the profile is what refused this capture.
       * Present only for an `ExecutionProfileError`: a database that could not be reached,
       * and a read that was refused, carry none. `reasonCode` stays `CATALOG_READ_REFUSED`
       * and `detail` carries the code's advice either way, so the entry a ledger records is
       * the one it always was.
       */
      readonly profileRefusal?: AgentContextProfileRefusal;
      /**
       * WHY this run has no inventory, in one sentence and with no advice in it.
       *
       * Separate from `modelText` because the diagnosis and the way out belong to
       * different owners: the diagnosis is this module's — it is the only thing that
       * knows whether the dialect was unserved, the read refused or the rows already
       * released — while what to DO about it depends on which tools the caller handed
       * the run. `operations` holds no `inspect_schema`, so a caller for it composes
       * this half with advice of its own instead of forwarding `modelText`, and #411
       * found the alternative: substituting a whole sentence of the caller's own threw
       * the diagnosis away and told an operator that no inventory could be read on the
       * connection when the real cause was a denied catalog read.
       */
      readonly detail: string;
      /** What the model is told, so it inspects the schema itself instead. */
      readonly modelText: string;
    };

const FALLBACK_ADVICE =
  "No schema inventory was captured for this run, so nothing about the schema has been established for you. Use inspect_schema — with a schema or table selector on a large database — before drafting a statement.";

function composedKindResolver(
  context: AgentToolContext,
  words: AgentCatalogCapture["kindWords"],
): ComposedKindResolver {
  const declared = new Set(declaredKinds(context.capabilities).map((spec) => spec.id));
  // ONE gate, and it is the declaration. A prototype-chain hit (`toString`) resolves to
  // a function rather than an id and is refused by the same line, so a second
  // `Object.hasOwn` test would be a guard no mutation can distinguish - measured, by
  // deleting it and watching nothing go red.
  return (word) => {
    const id = typeof word === "string" ? words[word] : undefined;
    return id !== undefined && declared.has(id) ? id : undefined;
  };
}

/**
 * What the composed reading may HONESTLY say the kinds of its inventory are.
 *
 * Not the same answer the provider path gives, and the difference is knowledge rather
 * than taste. There the walk asks the provider for every ENUMERABLE kind (`enumerableKinds()`),
 * one count and one listing at a time, so every such kind is a kind the reading covered and the
 * sampled and refused states are facts it measured. Here there is no per-kind reading at all: one
 * catalog statement answers whatever it answers, and an engine's column catalog may list only
 * some relation kinds, with others absent from it entirely; its package states which.
 *
 * So this reports the kinds its own objects were identified as, in the provider's
 * declaration order, with the role and the labels taken from the declaration so a run and
 * the tree say the same words. It reports NO COUNT, because `AgentInventoryKind` carries
 * none and this reading took none, and no `sampledFrom`, because nothing here sampled: the
 * composed reads REFUSE over the row budget rather than truncating, so an inventory that
 * came back at all lists every object, and says which of its other parts were not read
 * (`unreadCatalogParts`). A declared kind that this reading cannot see is simply
 * absent, which is the one thing that must not be mistaken for "the database holds none":
 * `inventoryNotes` and `kindLabel` both speak only about what is in front of them, and
 * `docs/AGENT.md` states the loss.
 *
 * `derivedGroupings` IS carried, and it is carried for the opposite reason `sampledFrom` is
 * not. `sampledFrom` is a measurement, and this path took none. `derivedGroupings` is a
 * DECLARATION, `tablesAreDerivedGroupings` on the provider's own capabilities, and a
 * declaration is as true on this path as on the other: it says the relation rows are
 * prefix groupings the server derived rather than objects anybody named, which is the
 * refusal the old flat row menu carried (standing ruling 4). It used to be omitted, and
 * what made the omission safe was a precondition nothing pinned, that no engine setting
 * the flag has a `catalogCapture`. Carrying it deletes the precondition instead
 * of documenting it, and the two paths now say the same thing about the same declaration.
 */
function composedKinds(
  objects: readonly AgentInventoryObject[],
  context: AgentToolContext,
): readonly AgentInventoryKind[] {
  const present = new Set(objects.map((object) => object.kind));
  const derived = context.capabilities.tablesAreDerivedGroupings === true;
  return declaredKinds(context.capabilities)
    .filter((spec) => present.has(spec.id))
    .map((spec) => ({
      id: spec.id,
      role: spec.role,
      label: spec.label,
      labelPlural: spec.labelPlural,
      // The relation kinds only, which is where `walkObjectInventory` attaches it too: a
      // function library is a named object and a key pattern is not.
      //
      // The role test cannot be mutated ON THIS PATH and that is said rather than hidden:
      // no composed reading produces a non-relation kind today. One engine's statement
      // reads a column catalog, which holds no sequence, and another's index
      // statement feeds each table's index list rather than the inventory, so `present`
      // only ever holds relation ids and the condition is behaviour-identical here. It is
      // written anyway, because it is the same declaration the other path reads and an
      // engine whose catalog answers a config kind would otherwise be marked wrongly.
      ...(derived && spec.role === "relation" ? { derivedGroupings: true } : {}),
    }));
}

// ============================================================================
// Reading rows
// ============================================================================

/** Ordered so two identical inventories serialise identically. */
function finalize(tables: ReadonlyMap<string, CapturedTable>): AgentInventoryObject[] {
  return [...tables.values()]
    .sort((left, right) => (left.name === right.name ? 0 : left.name < right.name ? -1 : 1))
    .map((table) => ({
      name: table.name,
      // Absent rather than present-and-undefined: the snapshot is serialised into a
      // ledger and compared to what a later drive builds, so an entry with no kind must
      // be the same object it was before this path composed any.
      ...(table.kind === undefined ? {} : { kind: table.kind }),
      columns: table.columns,
      indexes: [...table.indexes].sort((left, right) =>
        left.name === right.name ? 0 : left.name < right.name ? -1 : 1,
      ),
      foreignKeys: table.foreignKeys,
    }));
}

/**
 * The inventory's identity.
 *
 * Everything a reader would call "the schema" is in it and nothing else is: not the
 * time it was read, not the connection it was read from, not the order the rows
 * arrived in. So the same database fingerprints the same twice, and a resumed run
 * can tell whether it is looking at the schema its earlier claims were made about.
 *
 * `kind` is in it and `truncated` is NOT, and the two absences are different decisions.
 * A kind is a property of the object, so a view where a table was is a changed schema.
 * Truncation is a property of the READING, and two readings that stopped at different
 * points hold different object lists and therefore already fingerprint differently; the
 * marker travels on the snapshot beside the fingerprint, where every reader of the
 * inventory sees it.
 *
 * `kinds` is not in it either, for truncation's reason: it is the provider's declaration
 * plus what the counts said, a property of the READING. Most of it follows the objects,
 * but a withheld kind's count (`withheldCount`, `withheldUncounted`) does not, since no
 * object of that kind is listed: a withheld object added or removed leaves the fingerprint
 * as it was, and a snapshot reused under that fingerprint says the count as of its capture.
 * The same holds for `unreadContainers`, which says what a scoped walk read, for `unreadParts`, which says what
 * the walk could not read, and for `unreadCatalogParts`, which says what a composed reading could not.
 *
 * Nor is an object's `partlyReadable`, for truncation's reason: it says what this
 * connection's grants let it read (#1089 4.7), a property of the READING and not of the
 * object.
 */
export function fingerprintInventory(inventory: AgentInventory): string {
  const canonical = JSON.stringify(
    inventory.objects.map((table) => [
      table.name,
      // The field this epic added, and the reason it is here rather than beside the
      // rendering: a table REPLACED by a view of the same name and the same columns is a
      // different schema, and until this line it fingerprinted identically, so a resumed
      // run reused a snapshot describing an object that no longer accepts a write. An
      // entry with no kind hashes `null`, which is a different value from every kind id
      // and from every other absence, so an inventory that gained kinds does not read as
      // unchanged (#789).
      table.kind ?? null,
      table.columns.map((column) => [column.name, column.type, column.nullable, column.isPrimary]),
      isIndexesUnavailable(table.indexes)
        ? { unavailable: table.indexes.unavailable }
        : table.indexes.map((index) => [index.name, index.unique, index.columns]),
      (table.foreignKeys ?? []).map((key) => [key.columnName, key.referencedTable, key.referencedColumn]),
    ]),
  );
  return `ctx_${createHash("sha256").update(canonical).digest("hex").slice(0, 32)}`;
}

// ============================================================================
// Capture
// ============================================================================

/**
 * The row budget a refusal named: the two numbers, read out of the refusal's own sentence once its class says a row
 * budget refused.
 *
 * The CLASS decides, never the words: `kind` is the refusal's error kind, from its ledger record, and only a row budget
 * refusal (`row-budget-refusal`, the provider's, or `studio-row-budget-refusal`, Studio's own) answers a pair. Any other
 * kind, and `undefined` (a refusal with no record, one recorded before records existed, or a capture that was not a
 * refusal at all), answers none, whatever the detail says. The numbers themselves are still text: neither class
 * carries them as fields (backlog B73), so they are read from the sentence `rowBudgetSentence` formats, the one the
 * provider or Studio wrote when it refused, anchored on the whole phrase so the `200` in the advice the tool layer
 * appends ("add LIMIT 200") cannot be mistaken for a measurement.
 *
 * Absent when the refusal was about anything else, and absent is the honest answer:
 * this run met no budget, so a pair of zeros would be a measurement nobody took (#477).
 * The REASON CODE never depends on this function, so a message this cannot read still
 * produces a diagnosable entry — one that says "refused" without inventing a bound.
 *
 * EXPORTED so the loop can be closed by a test rather than by a comment. The hazard is
 * silent: reword the provider's sentence and this returns `undefined` for ever, the
 * ledger quietly loses the pair, and B54 re-opens with nothing going red. So
 * `tests/unit/db/operations/budget-sentences.test.ts` holds every provider to the one
 * shared sentence and reads it the way this does.
 */
export function rowBudgetIn(kind: ErrorKind | undefined, detail: string): AgentContextRowBudget | undefined {
  if (kind !== "row-budget-refusal" && kind !== "studio-row-budget-refusal") return undefined;
  const matched = /row budget: (\d+) rows > (\d+) allowed/.exec(detail);
  if (matched === null) return undefined;
  return { projected: Number(matched[1]), allowed: Number(matched[2]) };
}

/** The detail of a capture on an engine whose read-only sessions withhold its inventory from agent mode. */
function withheldInventorySentence(type: string): string {
  return `This server reads no inventory for a ${type} connection: the engine withholds its object names from agent mode, so nothing is listed.`;
}

/**
 * An unavailable capture. `refusal` carries a profile refusal for the drive to act on, and the error kind of the
 * failure that refused the read, which alone decides whether `rowBudgetIn` reads a pair from `detail`.
 */
function unavailable(
  reasonCode: AgentContextUnavailableCode,
  detail: string,
  refusal: { readonly profileRefusal?: AgentContextProfileRefusal; readonly errorKind?: ErrorKind } = {},
): AgentContextCapture {
  const rowBudget = rowBudgetIn(refusal.errorKind, detail);
  const { profileRefusal } = refusal;
  return {
    kind: "unavailable",
    reasonCode,
    detail,
    ...(rowBudget === undefined ? {} : { rowBudget }),
    ...(profileRefusal === undefined ? {} : { profileRefusal }),
    modelText: `${detail}\n${FALLBACK_ADVICE}`,
  };
}

/**
 * The inventory this run already recorded, or `null` when it has to be read.
 *
 * This is the refresh, and it performs NO database operation: a run that has
 * captured its context once carries the whole inventory in its own ledger, so every
 * later drive — including one that resumed after the process died — re-derives its
 * schema context by reading the ledger it was going to read anyway.
 *
 * Keyed on the fingerprint in both directions, which is what makes the reuse safe
 * rather than merely cheap:
 *
 *  - the recorded entry is refused unless the fingerprint and table count it
 *    ADVERTISES are the ones its own inventory produces, so a ledger written by a
 *    different version, or by a writer that summarised something else, is re-read
 *    instead of trusted;
 *  - the snapshot is refused unless it describes THIS run's connection, so an
 *    inventory can never travel between databases.
 *
 * The last recorded capture wins, because a run that noticed its schema move
 * recorded the newer one. What this deliberately does NOT do is notice a schema
 * that moves while the run is live: the run reasons over the inventory its earlier
 * claims cite, and a mid-run re-read would leave those claims describing a schema
 * the report no longer shows. That is the same choice `types.ts` records for the
 * fingerprint itself.
 */
export function reusableSnapshot(events: readonly AgentRunEvent[], connectionId: string): AgentContextSnapshot | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.kind !== "context-captured") continue;
    const { snapshot } = event;
    // Every refusal below is a RE-READ, not a fall back to an older capture: an
    // entry the checks reject says the ledger is not one this code wrote, and
    // reaching past it would hand the run an inventory two captures out of date.
    if (snapshot === undefined || snapshot.connectionId !== connectionId) return null;
    if (snapshot.fingerprint !== event.fingerprint || snapshot.objects.length !== event.tableCount) return null;
    if (fingerprintInventory(snapshot) !== snapshot.fingerprint) return null;
    return snapshot;
  }
  return null;
}

/**
 * A snapshot as a prompt carries it: every provider sentence on it (a kind's refused or sampled count, a parent the
 * walk could not list, a read it could not make, an unread catalog part, a refused index read, a bounded description's
 * reason) passed through core's scrub once more,
 * because a ledger recorded before the walk scrubbed them holds them raw, and a reused or held snapshot reaches a
 * prompt from that ledger. Packing only: the snapshot itself, which the ledger and the hold keep, is not changed, so
 * its fingerprint stays the identity of the reading it records. A capture taken since already carries scrubbed
 * sentences, which this answers unchanged.
 */
export function scrubSnapshotSentences(snapshot: AgentContextSnapshot, scrub: ProviderTextScrub): AgentContextSnapshot {
  const { kinds, truncated, unreadContainers, unreadParts, unreadCatalogParts } = snapshot;
  return {
    ...snapshot,
    objects: snapshot.objects.map((object) =>
      isIndexesUnavailable(object.indexes)
        ? { ...object, indexes: { unavailable: scrubProviderText(scrub, object.indexes.unavailable) } }
        : object,
    ),
    ...(kinds === undefined
      ? {}
      : {
          kinds: kinds.map((kind) => ({
            ...kind,
            ...(kind.sampledFrom === undefined ? {} : { sampledFrom: scrubProviderText(scrub, kind.sampledFrom) }),
            ...(kind.unavailable === undefined ? {} : { unavailable: scrubProviderText(scrub, kind.unavailable) }),
          })),
        }),
    ...(truncated === undefined
      ? {}
      : { truncated: { ...truncated, reason: scrubProviderText(scrub, truncated.reason) } }),
    ...(unreadContainers?.unlistedParents === undefined
      ? {}
      : {
          unreadContainers: {
            ...unreadContainers,
            unlistedParents: unreadContainers.unlistedParents.map((parent) => ({
              ...parent,
              reason: scrubProviderText(scrub, parent.reason),
            })),
          },
        }),
    ...(unreadParts === undefined
      ? {}
      : { unreadParts: unreadParts.map((part) => ({ ...part, reason: scrubProviderText(scrub, part.reason) })) }),
    ...(unreadCatalogParts === undefined
      ? {}
      : {
          unreadCatalogParts: unreadCatalogParts.map((part) => ({
            ...part,
            reason: scrubProviderText(scrub, part.reason),
          })),
        }),
  };
}

/**
 * Reads the run's schema inventory, through whichever of the two readings this
 * dialect has.
 *
 * Runs before the first model turn of a drive that has no recorded inventory to
 * reuse. It costs one statement per catalog kind out of the run's budget on the
 * composed path and exactly one on the provider path, which is why the result is
 * persisted rather than re-read — and what it actually cost is returned with the
 * snapshot, measured off the tracker, so the caller can record it (see
 * `AgentContextCharge`).
 *
 * PLANNING RUNS REACH THIS TOO, since the plan-mode grounding design of 2026-08-15.
 * Until then a planning run was refused here by the mode gate in `tools.ts` and was
 * left scavenging whatever inventory this process happened to hold, which made the
 * safe mode's usefulness conditional on having already used the unsafe one. What has
 * NOT changed is the property the mode actually sells: this is a schema read, no
 * statement of the user's is run, nothing is written, and the model is still handed
 * no tools: both `readCatalogForGrounding` and `readObjectInventoryForGrounding` are
 * the server's own calls, and `selectAgentTools` still yields an empty set for the
 * mode.
 */
export async function captureContextSnapshot(context: AgentToolContext): Promise<AgentContextCapture> {
  // Around the reading and not inside either path, because the two paths spend
  // differently — one statement per catalog kind against exactly one — and the
  // question the meter asks is what the capture cost, not which route it took.
  const before = context.tracker.usage(context.runId);
  const capture = await readInventory(context);
  const after = context.tracker.usage(context.runId);
  // A REFUSED capture is charged too, and that is the half of B13 the ledger's own
  // `context-unavailable` docblock deferred: a read the engine rejected, and a read
  // whose rows overran the budget, both spent a statement before saying no.
  return {
    ...capture,
    charged: {
      statements: after.executedStatements - before.executedStatements,
      elapsedMs: after.totalElapsedMs - before.totalElapsedMs,
    },
  };
}

/**
 * The catalog kinds a composed inventory stands without, each by the part it reads. A kind that is not here reads the
 * tables themselves, and with them missing there is nothing to stand.
 */
const CATALOG_PART_OF_KIND: Partial<Record<AgentCatalogKind, AgentUnreadCatalogPart["part"]>> = {
  relations: "foreign-keys",
  indexes: "indexes",
};

/** What each object's `indexes` says where the index read is an unread part, whose reason the part states once. */
const INDEXES_NOT_READ = { unavailable: "not read" } as const;

/**
 * Why a part's read did not complete: the failure's own sentence, already scrubbed, for a read the database or a limit
 * refused, and the code of the rule that stopped it for one that was never sent. On one line and cut, since the note of
 * it is read in every packing, and without its last full stop, since a sentence is written around it.
 */
function unreadPartReason(outcome: Exclude<AgentToolOutcome, { kind: "completed" }>): string {
  if (outcome.kind === "refused" && outcome.refusal.class === "database-error") {
    return unlistedReason(outcome.refusal.message).replace(/(?<!\.)\.$/, "");
  }
  const stopped = outcome.kind === "refused" ? outcome.refusal : outcome;
  return `the read was not sent (${"reasonCode" in stopped ? stopped.reasonCode : stopped.class})`;
}

/**
 * The reading itself, through whichever of the two paths this dialect has.
 *
 * Separate from the measurement above so the delta cannot be taken around part of a
 * capture: every `return` in here and in `captureFromProvider` is inside the span.
 */
async function readInventory(context: AgentToolContext): Promise<AgentContextCapture> {
  // The engine states that every open whose policy is read-only answers no container and no object (its object
  // model's agent walk scope), so neither path is read: nothing is acquired,
  // sent, charged or audited, and the run is told so in Studio's words, which its language's ungrounded text follows.
  if (context.capabilities.agentWalkScope?.mode === "none") {
    return unavailable("CATALOG_READ_REFUSED", withheldInventorySentence(context.connection.type));
  }
  const plan = engineServerDialect(context.connection.type).catalogCapture;
  const nowMs = context.clock?.() ?? Date.now();
  // No composed catalog for this dialect, which used to end the capture here with
  // "no schema inventory can be read" for the connection's type. One can: the product
  // reads it every time the sidebar lists a table. See `captureFromProvider`.
  if (plan === "unsupported") return captureFromProvider(context, nowMs);

  const rows = new Map<AgentCatalogKind, readonly Record<string, unknown>[]>();
  // A foreign key or index read that did not complete costs that part and not the tables (#3878). A failure raised
  // before the statement left is about the connection and not about a part, so it still ends the reading below.
  const unreadCatalogParts: AgentUnreadCatalogPart[] = [];

  // The same catch the provider path has, and B48 is the record of it having been
  // absent here: a failure raised BEFORE the statement left — an unreachable host, a
  // wrong password, a refused execution profile — propagates out of
  // `readCatalogForGrounding` by design (`tools.ts`), so on the composed path it
  // ended the whole run `internal`, or `engine-unsupported` on the profile error,
  // where the same environment on the provider path lost only the grounding.
  // `environmentFailure` is shared with `captureFromProvider` so the two paths cannot
  // come to answer one environment in two voices.
  try {
    for (const kind of plan.kinds) {
      const part = CATALOG_PART_OF_KIND[kind];
      const outcome = await readCatalogForGrounding(context, { kind }, "catalog");
      if (outcome.kind !== "completed") {
        if (part !== undefined) {
          unreadCatalogParts.push({ part, reason: unreadPartReason(outcome) });
          continue;
        }
        return unavailable("CATALOG_READ_REFUSED", outcome.modelText, { errorKind: refusedErrorKind(outcome) });
      }
      const artifact = context.artifacts.get(outcome.artifact.correlationId, nowMs);
      if (artifact === undefined) {
        if (part !== undefined) {
          unreadCatalogParts.push({ part, reason: "the rows were read but are no longer held by this run" });
          continue;
        }
        return unavailable(
          "CATALOG_RESULT_UNAVAILABLE",
          `The ${kind} inventory was read but its rows are no longer held by this run.`,
        );
      }
      rows.set(kind, artifact.value.rows);
      // Nothing cites a catalog read, and up to 16 MiB of rows a read would stay in memory for as long as the run does.
      context.artifacts.release(outcome.artifact.correlationId);
    }
  } catch (error) {
    const failure = environmentFailure(error, context);
    if (failure === null) throw error;
    return failure;
  }

  /*
    THE KIND IS COMPOSED HERE, NOT READ OFF THE OBJECT SURFACE (#789).

    Two facts decide this and they pull the same way. The curated object surface reaches
    the four provider methods, and every provider sends their statements through
    `provider.query`: none routes them through `queryReadOnly`, so there is no read-only
    transaction for them to arrive inside. A dialect with a `catalogCapture` is precisely
    one whose provider HAS that path, and the run's posture on it is that every statement
    it sends arrives inside `BEGIN READ ONLY` - the provider's connect declines even a
    bare EXPLAIN-format probe to keep that true. Taking the object read here acquired a
    second provider under `agent-operations` and sent the walk's catalog SQL outside that
    envelope, which `tests/isolated/agent-investigation-e2e.test.ts` caught as two bare
    `listContainers` statements.

    But the run must still be told what each entry IS. The engines with a `catalogCapture`
    are engines agent mode executes on, and an inventory that hands a model a view under the
    word table, or under no word where every other engine has one, is the defect #414
    measured. So the kind is composed the way this path carries every other fact: the
    catalog statement the package's overlay declares selects the engine's own word for the
    relation (on one engine a column that statement already selected and this module used
    to discard), and `composedKindResolver` maps it onto the kind id the PROVIDER declares.
    No provider method is called, no second provider is acquired, and the envelope is
    untouched.

    What a composed reading cannot know, it does not say: see `composedKinds`.
  */
  const kindOf = composedKindResolver(context, plan.kindWords);
  const built = finalize(plan.build(rows, kindOf));
  // With no index read, an empty list would say that a table has no index, and a finding about an unindexed key would
  // follow from it.
  const objects = unreadCatalogParts.some(({ part }) => part === "indexes")
    ? built.map((object) => ({ ...object, indexes: INDEXES_NOT_READ }))
    : built;
  const inventory: AgentInventory = {
    objects,
    kinds: composedKinds(objects, context),
    ...(unreadCatalogParts.length === 0 ? {} : { unreadCatalogParts }),
  };
  return {
    kind: "captured",
    snapshot: {
      connectionId: context.connection.id,
      fingerprint: fingerprintInventory(inventory),
      capturedAtMs: nowMs,
      ...inventory,
      // Deliberately not stamped `"composed-catalog"`: absence already means that,
      // and every snapshot written before `readVia` existed came from here. Writing
      // it would change nothing a reader concludes and would make this path's output
      // differ, byte for byte, from what every ledger already holds.
    },
  };
}

/**
 * The same snapshot, read through the engine's own schema inspection (#414).
 *
 * The tables are NORMALISED before they become a snapshot: name, columns, indexes,
 * foreign keys, and nothing else. `rowCount` and `size` are what get dropped, and
 * dropping them is the point rather than tidiness. The fingerprint is over the
 * schema; a row estimate is not schema, so keeping it would make an inventory change
 * identity every time somebody inserted a row — and each provider means something
 * different by the number anyway (a driver's estimate, a scanned key sample, a
 * catalog's approximate row count). Worse, it would arrive unlabelled through
 * a path that never announced it had one, which is exactly the kind of silent claim
 * this run is not allowed to make. Statistics have their own read and their own
 * honest "this engine holds none" answer (`schema-stats.ts`).
 *
 * `finalize` is reused rather than reimplemented, so the ordering and therefore the
 * fingerprint are produced by the same code the composed path uses: two readings of
 * the same schema have to agree whichever route reached them, or `reusableSnapshot`
 * and `holdSnapshotForConnection` would reject a run's own recorded capture.
 *
 * A read of one part that the package refused or failed costs that part alone, recorded
 * on the inventory as not read (`readObjectInventoryForGrounding`), so the snapshot is
 * partial and says so: a partial inventory presented as complete is the failure this
 * module exists to avoid. A provider that could not be reached, a reading in which
 * nothing could be read, and a read that overran its time all lose the WHOLE snapshot,
 * exactly as the composed path does.
 *
 * A failure raised BEFORE the reading left becomes an unavailable capture, rather than
 * propagating and ending the run — `environmentFailure` is where that is read, and the
 * composed path asks it too now (B48). That is a decision, and the
 * reason is what plan mode promises: it opens and answers on every engine, and it did
 * on these nine before this change, because nothing was reached at all. Letting an
 * unreachable host, a wrong password, a refused `connect()` or an `ExecutionProfileError`
 * from a half-configured `agentUser` out of here would lose a plan run to an
 * IMPROVEMENT — and on the profile error it would lose it under
 * "the agent cannot run on this database engine: it offers no read-only execution
 * profile", said about an engine where plan mode demonstrably works. The user is still
 * told: the ungrounded note carries this capture's own diagnosis, so what reaches the
 * model is that the reading did not happen and why, which is the whole of what an
 * ungrounded run is owed. Anything that is NOT one of these two classes propagates —
 * a `TypeError` here is this server's bug and must not be reported to a user as a
 * property of their database.
 *
 * The COMPOSED path answers the same environment the same way, which it did not when
 * this was written: #414 left the composed path propagating such a failure on the
 * argument that it had never reached this line, and B48 is the record of a reader
 * tripping over the asymmetry. Both paths now read it through `environmentFailure`.
 *
 * Neither sentence carries the error's own message. `detail` is spliced into the note
 * a plan run reads as the server's own voice, and a driver message is text the database
 * wrote; the fenced diagnoses arrive that way from the tool layer, and these do not go
 * through it.
 */
async function captureFromProvider(context: AgentToolContext, nowMs: number): Promise<AgentContextCapture> {
  let read: AgentObjectInventoryRead;
  try {
    read = await readObjectInventoryForGrounding(context);
  } catch (error) {
    const failure = environmentFailure(error, context);
    if (failure === null) throw error;
    return failure;
  }
  if (read.kind === "timed-out") {
    return unavailable(
      "PROVIDER_INVENTORY_TIMED_OUT",
      `This ${context.connection.type} database did not describe its own schema within the ${read.grantedMs}ms this run granted the reading.`,
    );
  }
  if (read.kind === "unavailable") {
    return unavailable("CATALOG_READ_REFUSED", read.modelText, { errorKind: read.errorKind });
  }
  if (read.kind === "unsupported") {
    return unavailable(
      "CATALOG_READ_REFUSED",
      `This server has no inventory to read for a ${context.connection.type} connection: the provider declares no object kinds, so there is nothing to list.`,
    );
  }

  const inventory = addressInventory(read.inventory, read.defaultContainer, context.capabilities);
  return {
    kind: "captured",
    snapshot: {
      connectionId: context.connection.id,
      fingerprint: fingerprintInventory(inventory),
      capturedAtMs: nowMs,
      ...inventory,
      readVia: "provider-inventory",
    },
  };
}

/**
 * The walk's inventory as the RUN reads it: addressed, labelled and ordered (#789).
 *
 * Three things happen here and each one is a fact about what a model may do with an entry.
 *
 * `name` becomes the ADDRESS - the segments joined - because four consumers resolve a model's
 * spelling against it, and a run told `orders` in a database holding four schemas cannot write
 * a statement against it. The engine's own display label is carried BESIDE it and only where
 * the two differ, which ruling 2 of #789 requires: an overloaded routine's last path segment
 * can carry its overload form while its label is the bare name.
 *
 * The order is the name a reader sees, so two captures of one database serialise identically
 * whatever order the containers were walked in, which is what lets `reusableSnapshot` compare a
 * run's own recorded capture to a fresh one.
 *
 * `defaultContainer` is carried ONTO the inventory rather than used and dropped: it is the
 * tie-breaker for every consumer of the address rule, and a tool that runs later cannot read it
 * back off the walk. `profile_table` refused a spelling the object browser resolves in the same
 * run because this fact used to stop here.
 *
 * This used to be a JOIN, and the join is what is gone. Columns came from a second, FLAT reading
 * and were matched to these objects by every suffix of the path, round by round, with ties
 * refused: about a hundred lines whose whole job was to guess how the other reading had spelled
 * a name. The flat reading is deleted, `describeObjects` answers columns for the same folder the
 * listing walked, and the two are joined on the path inside the walk itself.
 */
function addressInventory(
  inventory: AgentInventory,
  defaultContainer: readonly string[] | undefined,
  capabilities: AgentEngineCapabilities,
): AgentInventory {
  const objects = inventory.objects.map((object) => {
    const name = qualifiedName(object, capabilities);
    return {
      ...object,
      name,
      ...(object.name === name ? {} : { label: object.name }),
    };
  });
  return {
    ...inventory,
    ...(defaultContainer === undefined ? {} : { defaultContainer }),
    objects: objects.sort((left, right) =>
      displayName(left) === displayName(right) ? 0 : displayName(left) < displayName(right) ? -1 : 1,
    ),
  };
}

/**
 * An object's segments as one qualified name: the dotted segments, except where the engine states how its addresses
 * are spelled. An object of a kind the run's address spelling reads (`capabilities.addressSpelling`, the name list a
 * package declaration names as its address name list) is written by that list as the editor's completion writes it
 * (`spelledName`). Any other path keeps the dotted spelling every engine shares, as does a provider package's engine
 * that states no address spelling.
 *
 * @throws {Error} Where the stated address spelling has no spelling of the object's path, naming the list and the kind
 * and never the name: a run is not grounded on an address its language would read otherwise.
 */
function qualifiedName(object: AgentInventoryObject, capabilities?: AgentEngineCapabilities): string {
  if (object.path === undefined) return object.name;
  const spelling = capabilities?.addressSpelling;
  if (spelling !== undefined && object.kind !== undefined && spelling.objectKinds.includes(object.kind)) {
    const address = spelledName(spelling, object.path);
    if (address === undefined) {
      throw new Error(
        `The address name list "${spelling.name}" has no spelling of the path of a ${object.kind} object: a segment holds a control character no escape of the list names, the list's close character with no escape of it, or a lone surrogate, so the run is not grounded on an address its language would read otherwise.`,
      );
    }
    return address;
  }
  return object.path.join(".");
}

/**
 * What a model is shown an entry as.
 *
 * The qualified path where there is one, because a run that is told `orders` in a database
 * holding four schemas cannot write a statement against it. `name` alone is the fallback,
 * and on an entry that never reached the object surface it is already qualified: that is
 * what the flat readings produce. An entry `addressInventory` qualified keeps its own name in
 * `label` and the qualified one in `name`, which is the spelling its engine writes (a stated
 * address spelling's included), so that one is shown as it was stored.
 */
function displayName(object: AgentInventoryObject): string {
  return object.label === undefined ? qualifiedName(object) : object.name;
}

/**
 * What an operator can DO about each way the execution profile refuses, in the server's
 * own words.
 *
 * The sentence above it deliberately carries no driver message, because a driver message
 * is text the DATABASE wrote and this note is read as the server's voice. An
 * `ExecutionProfileError` is not that: it is raised by this repository, and its
 * `reasonCode` is a closed vocabulary declared in `db/errors.ts`. So the CODE is safe to
 * speak in, and speaking in it is the difference between a refusal somebody can act on
 * and one they cannot.
 *
 * Measured, and the reason this exists: a connection saved as the server's built-in
 * administrator login, which is how most connections of that engine are saved, is refused
 * by the profile, correctly, because that principal can write from inside any envelope.
 * What the run reported was "could not open a connection ... under the execution profile",
 * which names no cause and suggests the server is down. The operator's actual next step is
 * one login created for the run.
 *
 * A total record, so a reason code added later is a compile error here rather than a
 * silently missing sentence.
 */
const PROFILE_REFUSAL_ADVICE: Readonly<Record<ExecutionProfileDenyCode, string>> = Object.freeze({
  // The way out is a narrower credential, a database user or a token depending on the engine. Named as the
  // connection's own, which every run has: a run signs in as its seed's agent credential where the seed sets one, and a
  // seed without one, the usual case, runs under the connection's own credential.
  PROFILE_PRIVILEGES_TOO_BROAD:
    "The connection's own credential, a database user or a token, holds privileges no read-only boundary can contain, so the profile refused it rather than run as that credential. Connect with a least-privilege credential, one that holds read privileges and nothing more.",
  PROFILE_PRIVILEGES_TOO_NARROW:
    "The credential this connection would run the agent as, a database user or a token, is missing a privilege the read-only boundary itself needs, or the connection authenticated no user at all, so the profile refused it rather than run without that layer. Grant that credential the missing privilege named in the server log, or connect with a credential that holds it; this is the opposite of the repair for a credential that holds too much, and the two are separate codes for that reason.",
  PROFILE_SERVER_UNENFORCED:
    "The server accepted a write it should have refused, from a user whose privileges allow none or from no user at all, so it does not enforce authorization and no user is held read-only there. Turn on the server's authorization and connect as a user holding only read privileges; changing the connection's user alone cannot help.",
  PROFILE_UNSUPPORTED_BY_PROVIDER:
    "This engine's provider implements no read-only statement path, so the profile cannot be granted on it at all.",
  // Its own sentence: the provider may implement the path, so "implements no read-only statement path" would be false.
  PROFILE_ENGINE_NOT_REVIEWED:
    "Studio has not reviewed this engine's read-only statement path, so the profile is not granted on it, whatever its provider implements. Plan mode drafts here, and the operations workflow still runs.",
  // One code for several targets on several engines, so it says what the target is and names none of them.
  PROFILE_UNSUPPORTED_TARGET:
    "This engine can grant the profile, but not against this target: a server on the engine's wire protocol that is not, or does not identify itself as, the server its read-only enforcement was measured on, or an in-memory database, where a read-only handle has nothing to read. Point the connection at the measured engine itself, or at a database file.",
  UNSUPPORTED_PROFILE: "The execution profile asked for is not one this server vends.",
  AGENT_CREDENTIAL_UNRESOLVABLE:
    "The connection configures an agent credential that could not be resolved: it must have the form the engine takes (a user and a password, unless the engine takes a token or key alone, a user other than the connection's own, or none), and a sealed password must be decryptable.",
  AGENT_CREDENTIAL_WITH_CONNECTION_STRING:
    "The connection configures an agent credential alongside a connection string, which would silently drop the credential, so acquisition was refused.",
  CONNECTION_SECRET_UNRESOLVABLE:
    "A secret reference in the connection's seed entry could not be read from Vault, so nothing was sent to the database. The server log names the cause; fix the reference or Vault's access and try again.",
  AGENT_CREDENTIAL_REQUIRED:
    "This engine is read only under an agent credential of the connection's own, and its seed entry sets none, so nothing was sent to the database. Set agentUser and agentPassword on the seed entry to a read credential.",
  READ_ROOTS_REQUIRED:
    "This connection declares no read roots, so agent mode cannot read it. An operator adds agentReadRoots to its seed entry; plan mode still drafts requests for the editor.",
});

/**
 * An environment failure read as an unavailable capture, or `null` when it is not one.
 *
 * BOTH grounding paths ask this, which is the whole of B48: the same unreachable host
 * lost only the grounding on the provider-path engines and lost the RUN on the
 * composed-path ones, and the difference was one catch block. One reading rather
 * than two also means the sentence a plan run is shown does not depend on which route
 * its dialect takes.
 *
 * Two classes and no others. Anything else is this server's bug (a `TypeError` here is
 * not a property of the user's database and must not be reported to them as one), so it
 * is handed back for the caller to rethrow rather than swallowed. A profile refusal also
 * travels as itself (`profileRefusal`), because whether the run goes on without its
 * grounding is the drive's decision, not this module's.
 *
 * Neither sentence carries the error's own message: `detail` is spliced into a note the
 * run reads as the server's own voice, and a driver message is text the database wrote.
 */
function environmentFailure(error: unknown, context: AgentToolContext): AgentContextCapture | null {
  if (error instanceof ExecutionProfileError) {
    return unavailable(
      "CATALOG_READ_REFUSED",
      `This server could not open a connection to this ${context.connection.type} database under the execution profile a grounding read takes, so its schema was not read for this run. ${PROFILE_REFUSAL_ADVICE[error.reasonCode]}`,
      { profileRefusal: { reasonCode: error.reasonCode, error } },
    );
  }
  if (error instanceof DatabaseError) {
    return unavailable(
      "CATALOG_READ_REFUSED",
      `This run could not reach this ${context.connection.type} database to ask it for its schema, so nothing was read for this run.`,
    );
  }
  return null;
}

// ============================================================================
// What this process has already read
// ============================================================================

/**
 * The inventories this PROCESS has already read, one per connection (#384).
 *
 * It exists to spare a second reading of a catalog this process has already read.
 * That was originally stated as existing FOR planning mode, which could read no
 * catalog of its own and was otherwise reduced to writing the plan it would write
 * about any database in the world — what live runs on 2026-08-15 actually produced.
 * Since the plan-mode grounding design of that date a plan run captures its own
 * inventory when this holds none, so the hold is a fast path rather than the only
 * path, and it is filled by both modes.
 *
 * Three properties are what make that safe rather than merely cheap:
 *
 *  - **Nothing here ever reads a database.** Entries arrive only from
 *    `captureContextSnapshot`, which goes through the T6 catalog tool; this module
 *    adds no second path to an engine.
 *  - **An entry is refused unless its identity is the one its own inventory
 *    produces**, exactly as `reusableSnapshot` refuses a ledger entry. A snapshot
 *    that fingerprints as something else is not held at all, so a reader never has
 *    to decide whether to trust one.
 *  - **It is keyed by connection IDENTITY**, which is a stricter boundary than the
 *    one the run loop enforces (`RUN_CONNECTION_MISMATCH`) and deliberately so.
 *    Everyone who can open a run on a connection can read its catalog through that
 *    run anyway, so the id would have been enough for access; what it is not enough
 *    for is TRUTH. The original key was the connection id alone, and a connection
 *    record re-pointed at another database while keeping its id was served the old
 *    one's inventory. The key is now a hash over the fields that decide which
 *    database a reading came from and whose view of it (`connectionIdentity` below,
 *    #509), and it matters more now that a plan run both fills this and reads it.
 *
 * What it deliberately is NOT: durable. This is process memory, like the run-scoped
 * artifact store and for the same reason. Losing it on a restart no longer costs a
 * plan run its grounding — it costs one catalog read, because the run captures its
 * own — so what a miss buys is a statement, not the difference between a grounded
 * plan and a blind one.
 */
const HELD_SNAPSHOT_LIMIT = 16;

const heldSnapshots = new Map<string, AgentContextSnapshot>();

/**
 * The fields that decide WHICH database a reading came from, and whose view of it.
 *
 * The hold used to be keyed on the connection id alone (#509). Neither
 * the key nor the snapshot carried any database identity — `AgentContextSnapshot` holds
 * an id, a fingerprint, a time and the tables — so a connection record re-pointed at
 * another database while keeping its id was served the old one's inventory until the
 * entry aged out or the process restarted. Editing a saved connection to aim at staging
 * instead of production is an ordinary thing to do, and the id does not change when you
 * do it.
 *
 * It mattered before the plan-mode grounding work and it matters more after it: what the
 * hold serves is now the ground a drafted statement is VALIDATED against, so a statement
 * checked against another database's tables comes back with no unknown names — the card
 * reports "checked" for a check performed against the wrong catalog. That is the exact
 * class of claim this whole design item exists to stop making.
 *
 * Over-keying is deliberately the safe direction. A miss costs ONE catalog read, because
 * a plan run captures its own inventory when the hold has nothing for it; a false hit
 * costs a confident answer about a database nobody looked at. So the user fields are in
 * here too, since a least-privilege user sees a different catalog, and so is the role,
 * while the password is not: rotating a credential does not change which database this is.
 *
 * Hashed rather than concatenated because `connectionString` can carry a password, and a
 * process-lifetime map should not hold one as a key.
 *
 * A field the connection's engine declares for itself is in here where its declaration says another value of it is
 * another catalog: `declaredFields` is the engine record's `connection.agentIdentityFields` (src/lib/db/server-catalog.ts),
 * which holds no field Studio stores as secret. Each that holds a truthy value is a tagged `<name>=<value>` part, in
 * declaration order, after the tunnel and before the role: the place core framed an engine's own port field in before
 * its engine declared it, so an identity a run stored keeps its bytes when that field moved into its engine's
 * declaration, a follow-up does not read its connection as re-pointed. The two fields core framed tagged after the role
 * until their engines declared them (#3309) are framed here too, so a connection holding a role beside one of them is
 * re-pointed once; so are the fields core framed at places of their own until their engines declared them (#3309),
 * whose places stay as the empty text, so a connection holding one is re-pointed once. A search engine's API key id,
 * framed at a place of its own until its engine declared it secret (#3309), is framed nowhere now, so an edit of the
 * key id alone keeps the identity; the provider cache key still frames it, so no provider opened with another key is
 * handed out.
 */
export function connectionIdentity(connection: EngineConnection, declaredFields: readonly string[]): string {
  const record = connection as unknown as Readonly<Record<string, unknown>>;
  // This builds a cache-key fingerprint, not credential storage, so a slow KDF is not the right tool.
  return createHash("sha256")
    .update(
      JSON.stringify([
        connection.id,
        connection.type,
        connection.host ?? "",
        connection.port ?? "",
        connection.database ?? "",
        connection.schema ?? "",
        connection.connectionString ?? "",
        // Two places core fields once held, kept as the empty text so the identity a run stored for any connection
        // without them keeps its bytes; an engine that frames a field of its own does so at the declared place below.
        "",
        "",
        connection.user ?? "",
        // Two places core fields once held, kept as the empty text for the same reason. The second held a search
        // engine's API key id until its engine declared the pair for itself, secret (#3309): Studio frames no field it
        // stores as secret here, since the identity is stored, so a connection holding one is re-pointed once.
        "",
        "",
        // A place a core field once held, kept as the empty text so the identity a run stored for any connection keeps
        // its bytes; an engine that frames a field of its own does so at the declared place below.
        "",
        // `warehouse` is deliberately absent: it picks compute, not the catalog. Every warehouse of a tenant reads
        // the same databases and tables, so a held inventory stays true across them; the provider cache key frames it
        // instead, where it decides which servers a request reaches.
        // The API path picks which server answers behind one host and port, so it names another catalog; an engine
        // that reads the API path as a path prefix picks its server the same way.
        connection.apiPath ?? "",
        // A place a core field once held, kept as the empty text so the identity a run stored for any connection
        // without it keeps its bytes; an engine that frames a field of its own does so at the declared place below.
        "",
        connection.agentUser ?? "",
        // The tunnel is part of the ROUTE and not part of the credentials: `host` and
        // `port` above are resolved at the FAR END of it, so the same `db:5432` reached
        // through two different bastions is two different databases, and a connection
        // whose only edit was its bastion is re-pointed exactly as squarely as one whose
        // host changed. Its secrets are excluded on the rule the database password
        // follows - rotating one changes who may reach the database, never which it is -
        // and so is `hostKeyFingerprint`, which records what this connection TRUSTS
        // rather than where it goes.
        connection.sshTunnel === undefined
          ? ""
          : [
              connection.sshTunnel.enabled,
              connection.sshTunnel.host,
              connection.sshTunnel.port,
              connection.sshTunnel.username,
            ],
        // Each field the engine declares for the agent identity, only when set and tagged, in the place core framed
        // an engine's own port field in before its engine declared it, so an identity a run stored keeps its bytes.
        ...declaredFields.flatMap((field) => (record[field] ? [`${field}=${record[field]}`] : [])),
        // The role, tagged and only when set, so no connection without one moves: a role sees another catalog. A
        // private key and its passphrase are excluded on the password rule.
        ...(connection.role ? [`role=${connection.role}`] : []),
      ]),
    )
    .digest("hex");
}

/**
 * Holds one connection's inventory for later reuse. Bounded, newest reading kept.
 *
 * Two things happen here and they are deliberately not the same thing, because the
 * callers differ in age. A fresh CAPTURE is always the newest reading of a
 * connection there is; a resumed run's LEDGER REUSE carries whatever that run read
 * when it started, which may be hours older than what another run has since held.
 *
 *  - **Which reading is kept is decided by `capturedAtMs`**, so a resumed run cannot
 *    walk the whole process back to its own older schema and ground every later plan
 *    run on it. Nothing would observe that regression: both inventories are
 *    internally valid, and neither is a lie about the database it came from.
 *  - **Where the connection sits in the bound is decided by USE**, so re-holding it
 *    moves it to the end of the insertion order whichever reading won. A connection a
 *    resumed run is actively working on must not age out under sixteen connections
 *    read once each.
 *
 * Found by review on #384, which had one `delete`/`set` doing both jobs at once.
 */
export function holdSnapshotForConnection(snapshot: AgentContextSnapshot, identity: string): void {
  if (fingerprintInventory(snapshot) !== snapshot.fingerprint) return;
  const held = heldSnapshots.get(identity);
  const newest = held !== undefined && held.capturedAtMs > snapshot.capturedAtMs ? held : snapshot;
  // Deleted before it is set, so the connection's place in the eviction order below
  // is refreshed even on the path where the reading it arrived with was the older one.
  heldSnapshots.delete(identity);
  heldSnapshots.set(identity, newest);
  for (const oldest of heldSnapshots.keys()) {
    if (heldSnapshots.size <= HELD_SNAPSHOT_LIMIT) break;
    heldSnapshots.delete(oldest);
  }
}

/**
 * The inventory this process holds for a connection, or `null` when it holds none.
 *
 * Keyed on `connectionIdentity` and not on the connection id: a record re-pointed at
 * another database keeps its id, and being served the previous database's tables is a
 * miss this layer cannot detect afterwards (B45).
 */
export function heldSnapshotForConnection(identity: string): AgentContextSnapshot | null {
  return heldSnapshots.get(identity) ?? null;
}

/**
 * Empties the hold. For tests, which must be able to express the cold process —
 * the one a plan run finds after a restart, and the case a grounded run must not
 * be mistaken for.
 */
export function forgetHeldSnapshots(): void {
  heldSnapshots.clear();
}

// ============================================================================
// Packing
// ============================================================================

/**
 * The bound on one packed context, in characters.
 *
 * A character bound rather than a token one: the token count depends on the model's
 * tokeniser, which this layer does not know and must not guess at. Roughly a
 * quarter of this in tokens for schema text, which is a small fraction of any model
 * the registry serves — the point is that a 500-table database cannot push the
 * objective, the rules and the run's own progress out of the window.
 */
export const AGENT_CONTEXT_PACK_MAX_CHARS = 6_000;

/** Per table, so one wide table cannot spend the whole budget on itself. */
const MAX_COLUMNS_PER_TABLE = 12;
const MAX_INDEXES_PER_TABLE = 4;

/**
 * Words that say nothing about which table a question is about. Short tokens are
 * dropped by length, so this list only has to carry the common longer ones.
 */
const STOPWORDS: ReadonlySet<string> = new Set([
  "and",
  "any",
  "are",
  "been",
  "but",
  "did",
  "does",
  "for",
  "from",
  "has",
  "have",
  "how",
  "into",
  "its",
  "not",
  "our",
  "over",
  "than",
  "that",
  "the",
  "their",
  "then",
  "this",
  "was",
  "what",
  "when",
  "where",
  "which",
  "why",
  "with",
]);

function taskTerms(objective: string): string[] {
  return (objective.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter(
    (term) => term.length >= 3 && !STOPWORDS.has(term),
  );
}

/**
 * How much this table looks like what the task is about.
 *
 * A name match outweighs a column match, because a question naming `orders` is
 * about the orders table, not about every table carrying an `orders_id`. Ties are
 * broken by name so the packing is deterministic — two runs with the same objective
 * and the same schema produce the same prompt.
 */
function relevance(table: AgentInventoryObject, terms: readonly string[]): number {
  const name = table.name.toLowerCase();
  const columns = table.columns.map((column) => column.name.toLowerCase());
  let score = 0;
  for (const term of terms) {
    if (name.includes(term)) score += 3;
    else if (columns.some((column) => column.includes(term))) score += 1;
  }
  return score;
}

function renderColumn(table: AgentInventoryObject, column: ColumnSchema, sampledFields = false): string {
  const reference = (table.foreignKeys ?? []).find((key) => key.columnName === column.name);
  return [
    column.name,
    column.type === "" ? "" : ` ${column.type}`,
    column.nullable || sampledFields ? "" : " NOT NULL",
    column.isPrimary ? " PK" : "",
    reference === undefined ? "" : ` -> ${reference.referencedTable}.${reference.referencedColumn}`,
  ].join("");
}

/**
 * What the run is told ABOUT the inventory, as opposed to what is in it.
 *
 * The sentences below, none of them decoration, each closing one way a model reads a true
 * list as a true statement about the database:
 *
 *  - **Incompleteness.** The bulk read bounds both the listings it issues and the objects
 *    it returns, and an absence the model was not told about is read as an absence in the
 *    database. #414 is that sentence with a run attached to it. The note says where the
 *    reading STOPPED and never that the number was a limit, because on two of the three arms
 *    it is not one: the pair bound counts listings rather than objects, and a provider whose
 *    bound is a key walk answers `details.length`, the number the reading produced (B77,
 *    measured on a LibreDB store past its 10,000-key scan cap, where the note read "stopped
 *    at a limit of 1"). `reason` is the field that says WHICH bound bit - the contract beside
 *    `truncated.limit` in `src/lib/db/types.ts` says so in those words - so it carries the
 *    discrimination and the number is left as the count it actually is. The caller-bounded
 *    number is still load-bearing and stays in the sentence: a run told 5000 objects were read
 *    can narrow its selector, and a run told nothing cannot.
 *  - **A sampled kind.** `KindCount`'s fourth state says a number is REAL but BOUNDED:
 *    a key-value engine counts its key groupings from one bounded key walk. A floor
 *    reported as a total is the same defect one level down, so the kind is named with
 *    the provider's own sentence for what bounded it.
 *  - **A derived grouping.** `tablesAreDerivedGroupings` says these rows are prefix
 *    groupings this server derived, not objects anybody named, so no command can be given
 *    such a name. It is the refusal the old row menu carried, said in the one place the
 *    model actually reads. Without it, a kinded inventory would hand a run "user:* (Key
 *    Pattern)" and read as a licence to address it, which is exactly the run #414
 *    measured drafting `KEYS user:*`.
 *  - **A kind that could not be read.** A kind whose count and listing are one read
 *    (`countIsListing`) and whose count was refused reaches here with the provider's sentence
 *    and no object (#1089 4.7): a user without the engine's administrative role may not
 *    list its users or roles. It is the one note not gated on what was rendered, because nothing of that kind
 *    is ever below it, and an absence the model is not told about is read as an absence in the
 *    database, which is the incompleteness sentence one kind narrower.
 *  - **An object read in part.** An object marked `partlyReadable` is one this connection may
 *    read only part of (#1089 4.7), so a read of the whole of it is refused: a key group the
 *    user's grants do not cover. Each such line carries the mark and this note says what it
 *    means, and neither names what the grants read, which may be a key (E13).
 *  - **A kind whose names are withheld.** `ObjectKindSpec.machineNames` keeps a kind's object names off
 *    every machine surface, so the walk counted it and listed none of it. The note says how many were
 *    counted, as a floor where a count was sampled, refused or not given in some container, or that none
 *    was, and that none is below, and it is not gated on what was rendered, for the reason above.
 *  - **Containers a scoped walk did not read.** A session-default `ProviderCapabilities.agentWalkScope` reads the
 *    session-default container and the ones the provider names, and the note says how many others exist and
 *    names the ones read, since a read that lists no object names none of them through its entries. A parent
 *    the scope reads nothing below whose listing failed is named with the provider's sentence, since its
 *    children were never listed and so are in no count; past the first `UNLISTED_PARENTS_NAMED_MAX` (tools.ts)
 *    such parents the rest are only counted, so however many fail the note leaves the packing room for its rows.
 *  - **Reads the walk could not make.** A read below the walk's first that its provider package refused or failed
 *    (`AgentInventory.unreadParts`, #3377) cost the inventory that part alone: a container's listing or count, a kind's
 *    listing in one container, or a folder's bulk description, whose names are still below. Each is named by the read
 *    that failed, with the provider's sentence; past the first `UNREAD_PARTS_NAMED_MAX` (tools.ts) the rest are only
 *    counted; and the note closes once on what their absence is not, for the reason a kind that could not be read is.
 *
 *  - **Foreign keys or indexes a composed reading did not read** (`AgentInventory.unreadCatalogParts`, #3878). The
 *    tables stand without them, and a list with no reference and no index in it reads as a schema that declares none.
 *
 * Inside the fence with the inventory rather than in the preface, the same as the omission
 * notice already is: each one is about the lines beside it, and the bound belongs to the
 * packing that writes them.
 */
function inventoryNotes(inventory: AgentInventory, shown: readonly AgentInventoryObject[]): readonly string[] {
  const notes: string[] = [];
  const { truncated, unreadContainers } = inventory;
  if (truncated !== undefined) {
    notes.push(
      `This inventory is incomplete: the reading stopped at a count of ${truncated.limit} (${truncated.reason}), so an object that is not listed below may still exist. Do not read an absence from this list as an absence in the database.`,
    );
  }
  if (unreadContainers !== undefined) {
    const {
      count,
      label,
      labelPlural,
      read,
      unlistedParents = [],
      unlistedParentsNotNamed: notNamed,
    } = unreadContainers;
    // The containers read are named here, not left to the entries: a read that lists nothing names none. They are
    // not counted under the level's label, because a container the provider names (a whole cluster, say) may not
    // be one of what the label calls the others.
    const names = read.map((path) => JSON.stringify(path)).join(", ");
    notes.push(
      [
        ...(count === 0 ? [] : [`Not read: ${count} other ${count === 1 ? label : labelPlural}.`]),
        // A parent whose listing failed is named with the provider's sentence, quoted so it reads as the engine's
        // words and not as this server's. None of its children was listed, so none of them is in the count above.
        ...unlistedParents.map(
          (parent) =>
            `The ${parent.label} ${JSON.stringify(parent.path)} was not read: listing its ${labelPlural} failed with ${JSON.stringify(parent.reason)}.`,
        ),
        // The parents past the few named are only counted, so however many fail, these notes leave room for the rows.
        ...(notNamed === undefined
          ? []
          : [
              notNamed.count === 1
                ? `1 more ${notNamed.label} was not read: listing its ${labelPlural} failed as well, and it is not named here.`
                : `${notNamed.count} more ${notNamed.labelPlural} were not read: listing their ${labelPlural} failed as well, and they are not named here.`,
            ]),
        `This inventory covers only what it read in (${names}), so an object in any other ${label} is not listed below. Do not read its absence as an absence in the database.`,
      ].join(" "),
    );
  }
  const unreadParts = inventory.unreadParts ?? [];
  const unreadNotNamed = inventory.unreadPartsNotNamed ?? 0;
  if (unreadParts.length + unreadNotNamed > 0) {
    // Each part's name is the database's own and its reason the engine's sentence, quoted so it reads as the engine's
    // words and not as this server's; the reads past the few named are only counted, so the notes leave room for rows.
    notes.push(
      [
        ...unreadParts.map((part) => unreadPartNote(inventory, part)),
        ...(unreadNotNamed === 0
          ? []
          : [
              unreadNotNamed === 1
                ? "1 more read failed and is not named here."
                : `${unreadNotNamed} more reads failed and are not named here.`,
            ]),
        `Nothing ${unreadParts.length + unreadNotNamed === 1 ? "this read" : "these reads"} would have answered is below. Do not read its absence as an absence in the database.`,
      ].join(" "),
    );
  }
  for (const { part, reason } of inventory.unreadCatalogParts ?? []) {
    const name = UNREAD_CATALOG_PART_NAMES[part];
    notes.push(
      `${name.charAt(0).toUpperCase()}${name.slice(1)} of this database were not read: ${reason}${reason.endsWith("...") ? "" : "."}`,
    );
  }
  // Each kind note says "the X BELOW are", so it is gated on the kind being in what was
  // actually rendered rather than on what the engine declared. Ranking and the character
  // bound both decide that, so a declared kind can have nothing below it, and a sampled
  // kind named there would tell a run to discount numbers it was never shown.
  const rendered = new Set(shown.map((object) => object.kind));
  // An inventory its provider could not list without configuration the connection lacks (U189): every kind carries
  // the one sentence, so it is said once for all of them rather than once per kind.
  const unlisted = unlistedInventoryReason(inventory);
  if (unlisted !== undefined) {
    const plurals = (inventory.kinds ?? []).map((kind) => kind.labelPlural);
    notes.push(`None of the ${namedList(plurals)} could be listed: ${unlisted}.`);
  }
  for (const kind of inventory.kinds ?? []) {
    // The one kind note NOT gated on what was rendered: a kind the walk could not read has nothing
    // below it by construction, and that absence is exactly what the note is about (#1089 4.7).
    if (kind.unavailable !== undefined && unlisted === undefined) {
      notes.push(
        `The ${kind.labelPlural} could not be read: ${kind.unavailable}. Do not read their absence below as an absence in the database.`,
      );
    }
    // Not gated on what was rendered either: a withheld kind has nothing below it by design.
    if (kind.withheldCount !== undefined) {
      // A container that refused the count or gave none, or a sampled count, leaves the sum a floor.
      const floor = kind.sampledFrom !== undefined || kind.withheldUncounted === true || kind.unavailable !== undefined;
      notes.push(
        `The names of the ${kind.labelPlural} are withheld from this inventory: this server counted ${floor ? "at least " : ""}${kind.withheldCount} of them in what it read, and none is listed below. Do not read their absence below as an absence in the database.`,
      );
    } else if (kind.withheldUncounted === true) {
      notes.push(
        `The names of the ${kind.labelPlural} are withheld from this inventory and were not counted: none is listed below. Do not read their absence below as an absence in the database.`,
      );
    }
    if (!rendered.has(kind.id)) continue;
    if (kind.sampledFrom !== undefined) {
      notes.push(
        `The ${kind.labelPlural} below are at least what is shown and never a total: they were counted from ${kind.sampledFrom}.`,
      );
    }
    if (kind.derivedGroupings === true) {
      notes.push(
        `The ${kind.labelPlural} below are groupings derived by this server from a bounded scan, not object names anybody gave: no statement or command can be addressed to one of these names.`,
      );
    }
  }
  // What the mark on a line below means (#1089 4.7), gated on a marked object being rendered for the
  // kind notes' reason. Without it a reader granted one key of a group was handed the group like
  // any other, and plan mode drafted a read of all of it, which the server refuses.
  if (shown.some((object) => object.partlyReadable === true)) {
    notes.push(
      "Each object marked partly readable below may be read by this connection only in part: a read of the whole object is refused, so do not draft or run one, and say that the object is only partly readable for this connection.",
    );
  }
  return notes;
}

/** The note of one read the walk could not make (`AgentUnreadPart`), by the read that failed. */
function unreadPartNote(inventory: AgentInventory, part: AgentUnreadPart): string {
  const subject = unreadPartSubject(inventory, part);
  const said = `${subject.charAt(0).toUpperCase()}${subject.slice(1)}`;
  const reason = JSON.stringify(part.reason);
  switch (part.read) {
    case "containers":
      return `${said} was not read: listing what it holds failed with ${reason}.`;
    case "count":
      return `${said} was not read: counting its objects failed with ${reason}.`;
    case "list":
      return `${said} were not read: listing them failed with ${reason}.`;
    case "describeMany":
      return `The columns and indexes of ${subject} were not read: describing them failed with ${reason}. They are listed below by name only.`;
  }
}

/**
 * The last line of an inventory that holds no object. "Reported no" only where the engine was asked: an inventory its
 * provider could not list without configuration the connection lacks asked the engine nothing (U189), and a run told
 * "This database reported no tables" there answered that a device with no register map held nothing.
 */
function emptyInventorySentence(inventory: AgentInventory, noun: AgentInventoryNoun): string {
  return unlistedInventoryReason(inventory) === undefined
    ? `This database reported no ${noun.plural}.`
    : `Nothing was listed, so this inventory says nothing about which ${noun.plural} the database holds.`;
}

/** The label an object's kind was declared with, or nothing at all where none is known. */
function kindLabel(object: AgentInventoryObject, inventory: AgentInventory): string {
  // Absent kind renders as nothing rather than as the commonest kind. A missing fact
  // filled in with a likely value is how a view came to be handed over as a table.
  const declared = (inventory.kinds ?? []).find((kind) => kind.id === object.kind);
  return declared === undefined ? "" : ` (${declared.label})`;
}

/** The mark of an object this connection may read only in part, named by the object alone (E13). */
function readMark(object: AgentInventoryObject): string {
  return object.partlyReadable === true ? " (partly readable)" : "";
}

function renderTable(table: AgentInventoryObject, inventory: AgentInventory, sampledFields = false): string {
  const shown = table.columns
    .slice(0, MAX_COLUMNS_PER_TABLE)
    .map((column) => renderColumn(table, column, sampledFields));
  const hidden = table.columns.length - shown.length;
  if (hidden > 0) shown.push(`+${hidden} more column(s)`);

  const indexes = Array.isArray(table.indexes)
    ? table.indexes
        .slice(0, MAX_INDEXES_PER_TABLE)
        .map((index) => `${index.name}${index.unique ? " unique" : ""} (${index.columns.join(", ")})`)
    : [];
  const hiddenIndexes = Array.isArray(table.indexes) ? table.indexes.length - indexes.length : 0;
  if (hiddenIndexes > 0) indexes.push(`+${hiddenIndexes} more`);

  const head = `${displayName(table)}${kindLabel(table, inventory)}${readMark(table)}`;
  const indexText = !Array.isArray(table.indexes)
    ? "; indexes: unavailable"
    : indexes.length === 0
      ? ""
      : `; indexes: ${indexes.join(", ")}`;
  // The sentence about a stored definition is about a relation; an object of a kind that is not one, such as a
  // cluster resource or a key group, has no columns to derive, so its line says nothing about columns.
  const role = (inventory.kinds ?? []).find((kind) => kind.id === table.kind)?.role;
  if (shown.length === 0 && indexes.length === 0 && role !== undefined && role !== "relation") return head;
  const columnText = shown.length === 0 ? "no columns derivable from the stored definition" : shown.join(", ");
  return `${head}: ${columnText}${indexText}`;
}

/** What an inventory of sampled fields says about them, beside the lines that would otherwise read as declarations. */
const SAMPLED_FIELDS_NOTE =
  "These fields were inferred from sampled documents, not declared: none is NOT NULL, a field may be null or missing in documents the sample did not read, and a type such as mixed(null|string) is what the sample held.";

/**
 * The part of the inventory this task is about, fenced for a prompt.
 *
 * Bounded by construction rather than by trimming afterwards: lines are added while
 * the FENCED result still fits, so the envelope, the omission notice and the
 * marker-neutralising expansion are all inside the bound rather than added to it.
 * What does not fit is named as omitted — a model told that 34 tables exist and are
 * not shown asks for the one it needs; a model shown a silently truncated list
 * believes it has seen the schema.
 *
 * Table and column names are DATABASE CONTENT and are therefore fenced as untrusted
 * input, exactly like rows: a column comment or a table name is writable by whoever
 * can write to the database. The fence names `relayedBy`, the provider that relayed the
 * inventory (`engineAuthor` of the run's engine); the snapshot carries no type.
 *
 * A `preface` is the SERVER's own sentence, placed ahead of the fence — a caller that
 * needs to say something about the inventory (how to cite it, say) cannot say it
 * inside a region the model is told to treat as data. It is a parameter rather than
 * something a caller concatenates because the bound is this function's to keep:
 * anything prepended outside would overrun it silently, by exactly its own length.
 *
 * `omissionAdvice` is what to do about the omitted tables, and it is a parameter for
 * the same reason as the preface plus one that is a correctness matter rather than a
 * budgeting one. This notice used to end "call inspect_schema with a table selector to
 * read any of them" unconditionally, and that sentence was already false in plan mode:
 * a plan run holds no tools at all, so on a database large enough to trigger the
 * omission it was told to call something it does not have — the #350 failure, in the
 * one mode that cannot even be answered by a refusal. The tool set belongs to the
 * caller, so the caller says what can be done about the omission and a caller with no
 * tool to name says nothing. The omission ITSELF is never optional: a model shown a
 * silently truncated list believes it has seen the schema.
 *
 * `noun` is what the rows are CALLED on this engine, and it is a parameter for the
 * same reason the preface is: this function keeps the bound, so the header it counts
 * has to be the header it writes. Defaulting to `TABLE_INVENTORY_NOUN` keeps every
 * SQL engine's prompt exactly as it was — see the type's own docblock for what a
 * wrong noun cost on a key-value engine.
 */
export function packContextForTask(
  snapshot: AgentContextSnapshot,
  objective: string,
  relayedBy: string,
  options: {
    readonly maxChars?: number;
    readonly preface?: string;
    readonly omissionAdvice?: string;
    readonly noun?: AgentInventoryNoun;
    /**
     * The fields were inferred from sampled records, not declared, so none is rendered NOT NULL: on SQL that word is a
     * constraint, and written for a field the first sampled records all held it read as one. A live run on a
     * document engine on 2026-10-17 was shown `email string NOT NULL` for a field six of 1000 documents hold as null.
     */
    readonly sampledFields?: boolean;
  } = {},
): string {
  const lead = options.preface === undefined ? "" : `${options.preface}\n`;
  const maxChars = (options.maxChars ?? AGENT_CONTEXT_PACK_MAX_CHARS) - lead.length;
  const noun = options.noun ?? TABLE_INVENTORY_NOUN;
  const source = {
    label: "schema inventory",
    operationId: "agent/context-snapshot",
    reference: snapshot.fingerprint,
    relayedBy,
  };

  // The capture time is named because the inventory can be REUSED: a run resumed
  // hours later is shown the schema it started with, and a model told only "the
  // schema" would take it for the schema as it is now.
  const header = `Schema inventory for this run — fingerprint ${snapshot.fingerprint}, ${snapshot.objects.length} ${noun.singular}(s) read at epoch ${snapshot.capturedAtMs}ms and not re-read since, most task-relevant first.`;
  if (snapshot.objects.length === 0) {
    // The notes come BEFORE the empty sentence, because a reading that stopped at a limit
    // before it listed anything is the one case where "this database reported no tables"
    // is read as a fact about the database rather than about the reading (#789).
    return `${lead}${fenceUntrustedContent([header, ...inventoryNotes(snapshot, []), emptyInventorySentence(snapshot, noun)].join("\n"), source)}`;
  }

  const terms = taskTerms(objective);
  const ranked = [...snapshot.objects].sort((left, right) => {
    const difference = relevance(right, terms) - relevance(left, terms);
    return difference !== 0 ? difference : left.name < right.name ? -1 : 1;
  });

  const advice = options.omissionAdvice === undefined ? "" : ` ${options.omissionAdvice}`;
  const close = (body: string, omitted: number): string =>
    omitted === 0
      ? body
      : `${body}\n${omitted} further ${noun.singular}(s) omitted as less relevant to this task.${advice}`;

  // The notes are recomposed for each candidate rather than written once ahead of the
  // loop: they are gated on the kinds actually rendered, so what fits decides what is
  // said about it, and the bound still covers everything inside the fence.
  const sampled = options.sampledFields === true;
  const sampledNote = sampled ? [SAMPLED_FIELDS_NOTE] : [];
  const rendered: AgentInventoryObject[] = [];
  const lines: string[] = [];
  const compose = (shown: readonly AgentInventoryObject[], rows: readonly string[]): string =>
    [header, ...sampledNote, ...inventoryNotes(snapshot, shown), ...rows].join("\n");

  for (const table of ranked) {
    const candidate = compose([...rendered, table], [...lines, renderTable(table, snapshot, sampled)]);
    if (fenceUntrustedContent(close(candidate, ranked.length - rendered.length - 1), source).length > maxChars) break;
    lines.push(renderTable(table, snapshot, sampled));
    rendered.push(table);
  }

  return `${lead}${fenceUntrustedContent(close(compose(rendered, lines), ranked.length - rendered.length), source)}`;
}

/**
 * The same inventory, packed for an OPERATIONS run: names and indexes, nothing else
 * (#411).
 *
 * The capture is unchanged, with what it could not read recorded on it, held for the connection and
 * recorded in the ledger exactly as every other workflow's is, because a capture shared through
 * `holdSnapshotForConnection` and partial in a way it did not record would be handed to a later
 * investigation run as if it were complete. What varies by workflow is the
 * PRESENTATION, and this is the operations one.
 *
 * Why these two fields and not the others. An operations objective is about what the
 * engine reports about itself, and the engine's own reports are full of schema
 * identifiers: a lock is held on a relation, an index-stats row names an index, a slow
 * query names tables. Names and index names are therefore exactly what turns an opaque
 * string in a reading into a known object. Column types are not what such an objective
 * asks about, and the relations graph is the most expensive part of the packing and the
 * least useful one here — so `packRelations` is not called for this workflow at all,
 * and this renderer carries no columns.
 *
 * An index's own columns are left out for the same reason the table's are: they are the
 * table's columns, and a reading names an index by NAME. Including them would smuggle
 * the column list back in through the part of the inventory that was kept.
 *
 * Not ranked by task relevance, unlike `packContextForTask`. An operations objective
 * rarely names a table — what it will be about is whatever the engine happens to report
 * during the run — so scoring the inventory against the objective's words would order it
 * by a signal that is not there. The snapshot's own name order is what survives, which
 * is at least stable between drives of the same run.
 */
export function packOperationsInventory(
  snapshot: AgentContextSnapshot,
  relayedBy: string,
  options: { readonly maxChars?: number; readonly preface?: string; readonly noun?: AgentInventoryNoun } = {},
): string {
  const lead = options.preface === undefined ? "" : `${options.preface}\n`;
  const maxChars = (options.maxChars ?? AGENT_CONTEXT_PACK_MAX_CHARS) - lead.length;
  const noun = options.noun ?? TABLE_INVENTORY_NOUN;
  const source = {
    label: "schema inventory: names and indexes",
    operationId: "agent/context-snapshot",
    reference: snapshot.fingerprint,
    relayedBy,
  };

  const header = `Schema inventory for this run — fingerprint ${snapshot.fingerprint}, ${snapshot.objects.length} ${noun.singular}(s) read at epoch ${snapshot.capturedAtMs}ms and not re-read since. Names and the indexes on each; no columns and no relations are included.`;
  if (snapshot.objects.length === 0) {
    // The same reason as the task packing: an empty inventory that TRUNCATED says so.
    return `${lead}${fenceUntrustedContent([header, ...inventoryNotes(snapshot, []), emptyInventorySentence(snapshot, noun)].join("\n"), source)}`;
  }

  // Names no tool, in either mode: an operations agent run holds no `inspect_schema`
  // and a plan run holds nothing at all, so a way out named here would be a way out
  // neither reader has (#350).
  const close = (body: string, omitted: number): string =>
    omitted === 0
      ? body
      : `${body}\n${omitted} further ${noun.singular}(s) exist in this database and are not named here.`;

  const rendered: AgentInventoryObject[] = [];
  const lines: string[] = [];
  const compose = (shown: readonly AgentInventoryObject[], rows: readonly string[]): string =>
    [header, ...inventoryNotes(snapshot, shown), ...rows].join("\n");

  for (const table of snapshot.objects) {
    const candidate = compose([...rendered, table], [...lines, renderOperationsTable(table, snapshot)]);
    if (
      fenceUntrustedContent(close(candidate, snapshot.objects.length - rendered.length - 1), source).length > maxChars
    )
      break;
    lines.push(renderOperationsTable(table, snapshot));
    rendered.push(table);
  }

  return `${lead}${fenceUntrustedContent(close(compose(rendered, lines), snapshot.objects.length - rendered.length), source)}`;
}

/**
 * One table, as an operations run is shown it: its name, and what is indexed on it.
 *
 * Both quoted, and this is the one renderer where the quoting is load-bearing rather
 * than defensive. In `renderTable` the identifiers are context for SQL the model will
 * draft, and a name that arrived mangled fails at the engine; here the identifier list
 * IS the payload, and the run is told in the same breath to match what the engine names
 * back at it against this list and to invent nothing outside it. Unquoted, a table
 * named with an embedded newline produces a second line indistinguishable from a real
 * entry, and an index named `a, b_unique` reads as two indexes — so the run would
 * recommend action on an object nobody created, cited against a real snapshot
 * fingerprint. Found by review on #411; `untrusted-content.ts` holds the rule.
 */
function renderOperationsTable(table: AgentInventoryObject, inventory: AgentInventory): string {
  const name = `${quoteIdentifierForPrompt(displayName(table))}${kindLabel(table, inventory)}${readMark(table)}`;
  if (isIndexesUnavailable(table.indexes)) {
    return `${name}: indexes unavailable (${table.indexes.unavailable})`;
  }
  const shown = table.indexes
    .slice(0, MAX_INDEXES_PER_TABLE)
    .map((index) => `${quoteIdentifierForPrompt(index.name)}${index.unique ? " unique" : ""}`);
  const hidden = table.indexes.length - shown.length;
  if (hidden > 0) shown.push(`+${hidden} more`);
  // Absence is stated rather than left blank: a table listed with nothing after it
  // reads as a table whose indexes were not captured, and an operations run asked to
  // reason about an unused index would not know which of the two it was looking at.
  return shown.length === 0 ? `${name}: no indexes` : `${name}: indexes ${shown.join(", ")}`;
}
