/**
 * The walk of an engine's object surface that builds a run's inventory (`readObjectInventoryForGrounding` in tools.ts,
 * which grants, charges and audits it): which containers and kinds are read, in which order and how much of them, and
 * what the inventory records of the rest.
 */
import type { TreeContainersAnswer } from "@libredb/provider-sdk/calls";
import type { AgentEngineCapabilities } from "@/lib/agent/engine-view";
import type { GrantedObjectTree } from "@/lib/api/object-tree";
import type { ContainerEnumeration } from "@/lib/db/container-walk";
import {
  enumerationOf,
  kindsByContainer,
  scopeGroundingContainers,
  scopeReadsUnder,
  sessionDefaultContainer,
} from "@/lib/db/container-walk";
import { machineColumns } from "@/lib/db/detailed-object";
// The inventory route's bounds, and now nobody's second copy of them: one owner, so the
// agent's grounding walk and `POST /api/db/objects/inventory` cannot come to disagree about
// how much of a database an inventory is. They used to be declared again here, because
// `object-route.ts` imports `next/server` at its top level and the agent tree must not
// (#789). Both are stated again in `docs/AGENT.md`.
import {
  INVENTORY_LIMIT,
  INVENTORY_PAIR_LIMIT,
  INVENTORY_TRUNCATION_REASON,
  PAIR_TRUNCATION_REASON,
} from "@/lib/db/inventory-bounds";
import {
  type ObjectKindView,
  applicableKinds,
  containerDepth,
  isCountSampled,
  isCountUnavailable,
  isIndexesUnavailable,
  kindCountIsListing,
  kindNamesWithheld,
} from "@/lib/db/object-kinds";
import { pathKey } from "@/lib/db/object-path";
import { type ProviderWords, providerSentence } from "@/lib/db/operations/provider-text";
import type { Container, DatabaseObject, ObjectDetail } from "@/lib/db/types";
import type {
  AgentInventory,
  AgentInventoryKind,
  AgentInventoryObject,
  AgentUnlistedParent,
  AgentUnlistedParentsNotNamed,
  AgentUnreadPart,
  AgentUnreadPartAddress,
  AgentUnreadPartRead,
} from "./types";

/**
 * The provider object read overran the time this call was granted.
 *
 * A sentinel rather than a refusal code, for the same reason `AgentCuratedReadError`
 * is one: `executeAuditedOperation` owns the invoke callback's result type and there
 * is no seam for a second outcome. It is raised INSIDE the callback, propagates
 * through the audited pipeline untouched — it is not a `DatabaseError`, so the phase
 * gate rethrows it rather than offering the model a repair — and is caught by the one
 * function below.
 */
export class AgentSchemaReadTimeout extends Error {
  constructor(readonly grantedMs: number) {
    super(`the provider object read did not answer within ${grantedMs}ms`);
    this.name = "AgentSchemaReadTimeout";
  }
}

/**
 * The walk itself: every container, every kind the object surface enumerates, under both bounds.
 *
 * `declared` is `enumerableKinds()` and never `declaredKinds()`: a kind only the Keys panel
 * enumerates is declared so its Source tab and edit resolve, and walking it would put one entry per
 * key in the capture and in plan mode's prompt (#1089 3.4, E13).
 *
 * Written as one flat pair loop for the reason the route states: two nested loops need a
 * label to leave both, and a check in the outer one re-enters for every later container.
 * The counts are taken first because they decide which pairs are worth listing at all.
 *
 * A kind whose COUNT was refused is still listed. A refusal to count is not a refusal to
 * list, because on more than one engine the count is an aggregate over a catalog the listing
 * does not need, and skipping it would drop objects the engine would have named, which is the
 * absence this epic exists to prevent. A kind the engine counted as zero is skipped,
 * because that IS the engine's answer and listing it would cost a round trip to be told
 * the same thing.
 *
 * THE ONE EXCEPTION is a kind that declares `countIsListing` (`kindCountIsListing()`, #1089 4.7):
 * its count and its listing are one read, so a refused count IS a refused listing, and listing it
 * anyway would only meet the same refusal. For such a kind the walk
 * sends no listing and carries the provider's sentence as the kind's `unavailable`, which
 * `inventoryNotes` in `context-snapshot.ts` tells the run; a kind that declares nothing is listed
 * exactly as before.
 *
 * A read below the top-level listing that the package raised a failure of one part for (`part`, the rule
 * `unreadPartRule` states) costs that part, recorded in `unreadParts`: a failed count costs its container, which is
 * not listed, since the count is the package's one answer about it; a failed listing costs that kind in that
 * container; a failed bulk description costs the folder's columns and indexes, and its objects are kept by the names
 * the listing answered. Where no read answered what the inventory holds (a listing, or a count the walk keeps without a
 * listing: a kind counted as none, or one whose names are withheld), the walk throws Studio's answer of the first
 * failure, so a reading of nothing fails as it always did. Any other failure ends the walk.
 */
export async function walkObjectInventory(
  tree: GrantedObjectTree,
  capabilities: AgentEngineCapabilities,
  declared: readonly ObjectKindView[],
  words: ProviderWords,
  part: PartFailure,
): Promise<{ readonly inventory: AgentInventory; readonly defaultContainer?: readonly string[] }> {
  // The walk's first read, where the engine declares a container level (U189): a provider whose inventory is
  // configuration the connection lacks lists no container and says why on that top-level listing, and that empty
  // answer is no answer about what the engine holds. Every kind then carries the provider's sentence as
  // `unavailable`, the note a refused kind already has, and `context-snapshot.ts` says nothing was listed.
  const top = await topLevelListing(tree, capabilities);
  const needs = top.needsConfiguration;
  if (needs !== undefined) {
    return {
      inventory: {
        objects: [],
        kinds: declared.map((spec) =>
          inventoryKind(spec, capabilities, { unavailable: providerSentence(words, needs) }),
        ),
      },
    };
  }

  // A provider that declares a session-default walk scope is read in its session-default container and the ones it
  // names; the rest are counted, and a parent the scope reads nothing below whose listing failed is named, so the
  // inventory can say what it did not read.
  const unread: UnreadParts = { part, named: [], notNamed: 0 };
  const grounding = await enumerateGroundingContainers(tree, capabilities, unread, top.containers);
  const { unlistedParents, unlistedParentsNotNamed } = grounding;
  const scoped = scopeGroundingContainers(grounding.enumeration, capabilities.agentWalkScope, grounding.parentDefault);
  const enumeration = scoped.enumeration;
  const { containers, defaultContainer } = enumeration;
  // A container that names its kinds is walked for those alone: asking it for another would meet the
  // provider's refusal of a request the model does not state.
  const kindsOf = kindsByContainer(enumeration);
  const sampledFrom = new Map<string, string>();
  /** The provider's sentence for each `countIsListing` kind whose count was refused, never listed. */
  const unavailable = new Map<string, string>();
  /** What each kind whose names are withheld counted, summed over the containers read; none of it is listed. */
  const withheld = new Map<string, number>();
  /** The kinds whose names are withheld that some container read answered no count for. */
  const withheldUncounted = new Set<string>();
  const objects: AgentInventoryObject[] = [];
  let truncated: AgentInventory["truncated"];
  // The deepest level's words, because the scope keeps or skips containers at that level, and an unread part of a
  // container is named by them.
  const level = capabilities.containerLevels?.[containerDepth(capabilities) - 1];
  const at = (container: readonly string[]): AgentUnreadPartAddress =>
    level === undefined ? {} : { container: container.join("."), containerLabel: level.label };
  /**
   * Whether some read answered what the inventory holds: a listing, or a count the walk takes as the answer without
   * listing, a kind counted as none or one whose names are withheld. A count of a kind that is then listed holds
   * nothing of its own where that listing fails.
   */
  let answered = false;

  let pairs = 0;
  for (const container of containers) {
    let counts: Awaited<ReturnType<GrantedObjectTree["countObjects"]>>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
      counts = await tree.countObjects(container);
    } catch (error) {
      recordUnreadPart(unread, error, { read: "count", ...at(container) });
      continue;
    }
    for (const spec of applicableKinds(declared, kindsOf.get(JSON.stringify(container)))) {
      const count = Object.hasOwn(counts, spec.id) ? counts[spec.id] : undefined;
      if (count !== undefined && !isCountUnavailable(count) && count.count === 0) {
        answered = true;
        continue;
      }
      // A kind whose names are withheld is counted and never listed, so no name of it reaches a model.
      if (kindNamesWithheld(spec)) {
        if (count === undefined) withheldUncounted.add(spec.id);
        else if (isCountUnavailable(count)) unavailable.set(spec.id, providerSentence(words, count.unavailable));
        else {
          answered = true;
          withheld.set(spec.id, (withheld.get(spec.id) ?? 0) + count.count);
          if (isCountSampled(count)) sampledFrom.set(spec.id, providerSentence(words, count.sampledFrom));
        }
        continue;
      }
      // The exception the docblock names: the refusal this count met is the refusal the listing
      // would meet, so no listing is sent and the sentence travels on the kind (#1089 4.7).
      if (count !== undefined && isCountUnavailable(count) && kindCountIsListing(capabilities, spec.id)) {
        unavailable.set(spec.id, providerSentence(words, count.unavailable));
        continue;
      }
      if (count !== undefined && isCountSampled(count)) {
        sampledFrom.set(spec.id, providerSentence(words, count.sampledFrom));
      }
      if (pairs >= INVENTORY_PAIR_LIMIT) {
        truncated = { limit: INVENTORY_PAIR_LIMIT, reason: PAIR_TRUNCATION_REASON };
        break;
      }
      pairs += 1;
      let answer: readonly DatabaseObject[];
      try {
        // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
        answer = await tree.listObjects(container, spec.id);
      } catch (error) {
        recordUnreadPart(unread, error, { read: "list", ...at(container), kind: spec.id });
        continue;
      }
      answered = true;
      const listed: DatabaseObject[] = [];
      for (const object of answer) {
        if (objects.length + listed.length >= INVENTORY_LIMIT) {
          // Overwrites a pair-limit reason where both bit, the same way the route resolves
          // it: the object limit is the one a reader can see reflected in what they hold.
          truncated = { limit: INVENTORY_LIMIT, reason: INVENTORY_TRUNCATION_REASON };
          break;
        }
        listed.push(object);
      }

      // One bulk read for the whole folder, bounded by what is left of the object budget, and
      // only where the folder held something: describing a pair that named nothing would buy a
      // round trip for an empty answer.
      let details: readonly ObjectDetail[] = [];
      if (listed.length > 0) {
        let batch: Awaited<ReturnType<GrantedObjectTree["describeObjects"]>> | undefined;
        try {
          // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
          batch = await tree.describeObjects(container, spec.id, listed.length);
        } catch (error) {
          // The names the listing answered are kept, with no detail, as a folder the provider bounded before it
          // reached them is: the part records that their columns and indexes were not read.
          recordUnreadPart(unread, error, { read: "describeMany", ...at(container), kind: spec.id });
        }
        if (batch !== undefined) {
          details = batch.details;
          // The provider's own bound in the provider's own words. Reported even when the listing
          // fitted, because a complete list of objects whose columns were cut is still an
          // incomplete reading, and a model told otherwise reads a missing column as an absent one.
          if (batch.truncated !== undefined) {
            truncated = { limit: batch.truncated.limit, reason: providerSentence(words, batch.truncated.reason) };
          }
        }
      }
      const byPath = new Map(details.map((detail) => [pathKey(detail.path), detail]));
      for (const object of listed) {
        const detail = byPath.get(pathKey(object.path));
        objects.push({
          path: object.path,
          name: object.name,
          kind: object.kind,
          // Empty rather than absent where the folder answered no detail for this object, which
          // is a true reading on both of its arms: a kind that has no columns at all, and a
          // bulk read the provider bounded before it reached this object. Neither may be shown
          // to a model as a column list that was read and found empty, which is why `truncated`
          // above travels with the inventory.
          // A column the engine only inferred from sampled data is named by the data, so it never enters the
          // inventory a model is grounded on.
          columns: machineColumns(detail?.columns ?? []),
          // A refused index read carries the provider's sentence, read under the record's grant of its words like every
          // other provider sentence here (`providerSentence`).
          indexes: isIndexesUnavailable(detail?.indexes)
            ? { unavailable: providerSentence(words, detail.indexes.unavailable) }
            : (detail?.indexes ?? []),
          foreignKeys: detail?.foreignKeys ?? [],
          // `rowCount` and `sizeBytes` are deliberately NOT carried, and the reason is the
          // fingerprint: a snapshot's identity is over the schema, so a row estimate on it
          // would change identity every time somebody inserted a row, and a resumed run
          // could no longer tell whether it was looking at the schema its earlier claims
          // were made about. Each engine means something different by the number anyway.
          // The ranges a grant reads are NOT carried either, since a piece may name a key (E13): only
          // the mark that they do not cover the object, so plan mode does not draft a read of all of it.
          ...(object.readRanges === undefined ? {} : { partlyReadable: true }),
        });
      }
      if (truncated !== undefined) break;
    }
    if (truncated !== undefined) break;
  }
  // A walk whose every read failed read nothing: it fails as the reading it was, in the first failure's sentence.
  if (unread.first !== undefined && !answered) throw unread.first.answer;

  const kinds = declared.map((spec) =>
    inventoryKind(spec, capabilities, {
      ...(sampledFrom.has(spec.id) ? { sampledFrom: sampledFrom.get(spec.id) } : {}),
      ...(unavailable.has(spec.id) ? { unavailable: unavailable.get(spec.id) } : {}),
      ...(withheld.has(spec.id) ? { withheldCount: withheld.get(spec.id) } : {}),
      ...(withheldUncounted.has(spec.id) ? { withheldUncounted: true as const } : {}),
    }),
  );

  const inventory: AgentInventory = {
    objects,
    kinds,
    ...(truncated === undefined ? {} : { truncated }),
    ...((scoped.unread > 0 || unlistedParents.length > 0) && level !== undefined
      ? {
          unreadContainers: {
            count: scoped.unread,
            label: level.label,
            labelPlural: level.labelPlural,
            read: containers.map((path) => path.join(".")),
            ...(unlistedParents.length === 0 ? {} : { unlistedParents }),
            ...(unlistedParentsNotNamed === undefined ? {} : { unlistedParentsNotNamed }),
          },
        }
      : {}),
    ...(unread.named.length === 0 ? {} : { unreadParts: unread.named }),
    ...(unread.notNamed === 0 ? {} : { unreadPartsNotNamed: unread.notNamed }),
  };
  return defaultContainer === undefined ? { inventory } : { inventory, defaultContainer };
}

/** What the inventory records of a declared kind: its declaration, what the walk read of it, and the derived mark. */
function inventoryKind(
  spec: ObjectKindView,
  capabilities: AgentEngineCapabilities,
  read: Omit<AgentInventoryKind, "id" | "role" | "label" | "labelPlural" | "derivedGroupings">,
): AgentInventoryKind {
  return {
    id: spec.id,
    role: spec.role,
    label: spec.label,
    labelPlural: spec.labelPlural,
    ...read,
    // The refusal `tablesAreDerivedGroupings` carries is about the rows of the inventory,
    // which are the relation kinds: a function library is a named object and a key pattern
    // is not, and both are declared by the one provider that sets the flag.
    ...(capabilities.tablesAreDerivedGroupings === true && spec.role === "relation" ? { derivedGroupings: true } : {}),
  };
}

/**
 * Every container the inventory covers, derived from the declared depth, and the SESSION
 * DEFAULT among them.
 *
 * `containerDepth()` decides, never `containerLevels.length`, and a zero-level engine has
 * exactly one container: the empty path, which is trivially the session's as well.
 *
 * The default is read off this walk and carried out of it because the join downstream ties
 * without it (#789). A bare `orders` in the flat reading answers two databases on any
 * server holding `app` beside `app_test` (measured on one shipped engine), and the object side of the join walks both
 * while the flat side is a reading of ONE. `sessionDefaultContainer` is the shared rule for
 * which container that is, taken at the DEEPEST level only under ruling 5a2, and `enumerationOf`
 * reads it, with each container's kinds, off that level. This walk calls it rather than
 * `enumerateContainers` for one reason: the depth here comes from the capabilities the RUN
 * CONTEXT holds, not from `provider.getCapabilities()`.
 *
 * `parentDefault` is the default the level above the deepest marks, read by the same rule, for a walk scope that
 * declares `whenNoDefault`; it is absent on an engine of one level.
 *
 * A parent whose listing the package failed by the rule `unreadPartRule` states costs the containers below it, and
 * the walk goes on with the other parents, because a configured catalog the engine cannot load, or one too large for
 * the provider to walk, would otherwise leave every run on the connection with no inventory. Under a walk scope, a
 * parent the scope reads nothing below (`scopeReadsUnder`) is carried in `unlistedParents` with Studio's answer of the
 * failure, since the walk would never have read it; any other is an unread part (`unread`). Past the first
 * `UNLISTED_PARENTS_NAMED_MAX` unlisted parents, in walk order, the rest are counted in `unlistedParentsNotNamed` and
 * not named, and every parent is still asked. Any other failure ends the walk, and a walk whose listings all answer is
 * unchanged.
 */
async function enumerateGroundingContainers(
  tree: GrantedObjectTree,
  capabilities: AgentEngineCapabilities,
  unread: UnreadParts,
  topLevel: readonly Container[],
): Promise<{
  readonly enumeration: ContainerEnumeration;
  readonly parentDefault?: readonly string[];
  readonly unlistedParents: readonly AgentUnlistedParent[];
  readonly unlistedParentsNotNamed?: AgentUnlistedParentsNotNamed;
}> {
  const depth = containerDepth(capabilities);
  if (depth === 0) return { enumeration: { containers: [[]], defaultContainer: [] }, unlistedParents: [] };
  const levels = capabilities.containerLevels ?? [];

  let level = topLevel;
  let parentDefault: readonly string[] | undefined;
  const unlistedParents: AgentUnlistedParent[] = [];
  let unlistedParentsNotNamed: AgentUnlistedParentsNotNamed | undefined;
  for (let below = 1; below < depth; below += 1) {
    parentDefault = sessionDefaultContainer(level);
    const { label, labelPlural } = levels[below - 1];
    const next: Container[] = [];
    for (const parent of level) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
        next.push(...(await tree.containers(parent.path)).containers);
      } catch (error) {
        if (scopeReadsUnder(capabilities.agentWalkScope, parent)) {
          recordUnreadPart(unread, error, {
            read: "containers",
            container: parent.path.join("."),
            containerLabel: label,
          });
          continue;
        }
        const { reason } = unread.part(error);
        if (unlistedParents.length < UNLISTED_PARENTS_NAMED_MAX) {
          unlistedParents.push({ path: parent.path.join("."), label, reason });
        } else {
          unlistedParentsNotNamed = { count: (unlistedParentsNotNamed?.count ?? 0) + 1, label, labelPlural };
        }
      }
    }
    level = next;
  }

  const enumeration = enumerationOf(level);
  return {
    enumeration,
    ...(parentDefault === undefined ? {} : { parentDefault }),
    unlistedParents,
    ...(unlistedParentsNotNamed === undefined ? {} : { unlistedParentsNotNamed }),
  };
}

/**
 * How much of a provider's sentence for a parent it could not list reaches the inventory, in code points: the 200
 * the capability probe allows untrusted text in a message, since this sentence is read inside every packing of the
 * inventory and recorded with the snapshot.
 */
const UNLISTED_REASON_MAX_CHARS = 200;

/**
 * How many of the parents it could not list the walk names, each with the provider's sentence; the rest are counted.
 * Each note is read inside every packing of the inventory, and beside the parent's own name it is at most about 470
 * characters, the sentence cut and its quoting bounded by `unlistedReason`, so this many of them stay well inside
 * `OPERATIONS_INVENTORY_MAX_CHARS` and leave the packing room for its rows however many configured catalogs cannot load.
 * The inventory route names as many unlisted containers in a refusal before it counts the rest (`UNLISTED_ECHO_LIMIT`).
 */
const UNLISTED_PARENTS_NAMED_MAX = 5;

/**
 * How many of the reads it could not make the walk names (`AgentInventory.unreadParts`), each with its reason; the rest
 * are counted. Each is read inside every packing of the inventory beside the unlisted parents, and a note of one is at
 * most about 470 characters, its reason cut and quoted as an unlisted parent's is, so this many beside the parents'
 * notes stay inside `OPERATIONS_INVENTORY_MAX_CHARS` and leave the packing room for its rows however many reads fail.
 */
const UNREAD_PARTS_NAMED_MAX = 3;

/** A read of the walk below its top-level listing that failed one part: Studio's answer of it and the reason carried. */
interface FailedPart {
  readonly answer: unknown;
  readonly reason: string;
}

/** The failed part of a value one of the walk's reads raised (`unreadPartRule`), or a throw that ends the walk. */
export type PartFailure = (error: unknown) => FailedPart;

/** What the walk could not read: the parts it names, the count past them, and the first failure, which it ends with. */
interface UnreadParts {
  readonly part: PartFailure;
  readonly named: AgentUnreadPart[];
  notNamed: number;
  first?: FailedPart;
}

/** Records in `unread` the read `where` names as one the walk could not make, or throws `error` on (`PartFailure`). */
function recordUnreadPart(
  unread: UnreadParts,
  error: unknown,
  where: Omit<AgentUnreadPartRead, "reason"> & AgentUnreadPartAddress,
): void {
  const failed = unread.part(error);
  unread.first ??= failed;
  if (unread.named.length < UNREAD_PARTS_NAMED_MAX) unread.named.push({ ...where, reason: failed.reason });
  else unread.notNamed += 1;
}

/**
 * A provider's sentence as `AgentUnlistedParent.reason` carries it: on one line, so it cannot read as a line of the
 * inventory, and cut at `UNLISTED_REASON_MAX_CHARS` code points with the cut marked, so no surrogate pair is split.
 * A control character is read as a space and a lone surrogate as U+FFFD, because the note quotes the sentence as JSON,
 * which writes either as six characters: so quoted, a sentence at the cut stays near its own length.
 */
export function unlistedReason(message: string): string {
  const line = message
    .toWellFormed()
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  let end = 0;
  let count = 0;
  for (const point of line) {
    if (count === UNLISTED_REASON_MAX_CHARS) return `${line.slice(0, end)}...`;
    end += point.length;
    count += 1;
  }
  return line;
}

/**
 * An engine with no container level reads no top-level listing: its one container is the empty path, which
 * `enumerateGroundingContainers` answers without a read, so the walk has no listing to read the question on.
 */
const NO_TOP_LEVEL: TreeContainersAnswer = Object.freeze({ containers: Object.freeze([]) });

/**
 * The walk's first read: the top-level container listing, which carries the provider's reason where its inventory
 * needs configuration the session lacks, and whose containers are the walk's first level. None at depth 0.
 */
function topLevelListing(
  tree: GrantedObjectTree,
  capabilities: AgentEngineCapabilities,
): Promise<TreeContainersAnswer> {
  return containerDepth(capabilities) === 0 ? Promise.resolve(NO_TOP_LEVEL) : tree.containers();
}
