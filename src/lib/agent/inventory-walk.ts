/**
 * The walk of an engine's object surface that builds a run's inventory (`readObjectInventoryForGrounding` in tools.ts,
 * which grants, charges and audits it): which containers and kinds are read, in which order and how much of them, and
 * what the inventory records of the rest.
 */
import type { TreeContainersAnswer } from "@libredb/provider-sdk/calls";
import type { AgentEngineCapabilities } from "@/lib/agent/engine-view";
import type { GrantedObjectTree } from "@/lib/api/object-tree";
import {
  enumerationOf,
  scopeGroundingContainers,
  scopeReadsUnder,
  sessionDefaultContainer,
} from "@/lib/db/container-walk";
import { machineColumns } from "@/lib/db/detailed-object";
import { waitedSeconds } from "@/lib/db/errors";
import {
  AGENT_INVENTORY_COLUMN_LIMIT,
  AGENT_INVENTORY_LIMIT,
  AGENT_INVENTORY_SAMPLE,
  AGENT_LEFT_OUT_NAMED_MAX,
  INVENTORY_PAIR_LIMIT,
} from "@/lib/db/inventory-bounds";
import {
  type ObjectKindView,
  applicableKinds,
  containerDepth,
  isCountSampled,
  isCountUnavailable,
  isIndexesUnavailable,
  kindCountIsListing,
  kindHasColumns,
  kindNamesWithheld,
} from "@/lib/db/object-kinds";
import { pathKey } from "@/lib/db/object-path";
import { type ProviderWords, providerSentence } from "@/lib/db/operations/provider-text";
import type { Container, DatabaseObject, ObjectDetail } from "@/lib/db/types";
import type {
  AgentInventory,
  AgentInventoryKind,
  AgentInventoryLeftOut,
  AgentInventoryObject,
  AgentLeftOutCount,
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
 * through the audited pipeline untouched, since it is not a `DatabaseError` and the phase
 * gate rethrows it rather than offering the model a repair, and is caught by the one
 * function below.
 */
export class AgentSchemaReadTimeout extends Error {
  constructor(readonly grantedMs: number) {
    super(`the provider object read did not answer within ${grantedMs}ms`);
    this.name = "AgentSchemaReadTimeout";
  }
}

/** The objects of one kind in one container, as far as the walk knows them. */
interface Folder {
  readonly spec: ObjectKindView;
  /** How many there are: what the container's count said, then the length of the listing. */
  count?: number;
  /** The provider counted from a bounded read, so the number is a floor and decides nothing before the listing. */
  readonly atLeast: boolean;
  held: number;
  /** Its listing failed, which is an unread part and nothing the walk left out. */
  failed?: true;
}

/** A container whose objects were counted, with a folder for each kind it holds or may hold, relations first. */
interface ReachedContainer {
  readonly path: readonly string[];
  readonly folders: readonly Folder[];
}

/** A container still to be read. One above the deepest level is replaced by its children when its turn comes. */
type PendingContainer = Pick<Container, "path" | "kinds">;

const isRelation = ({ spec }: Folder): boolean => spec.role === "relation";

/** Whether a folder of `spec` can cost columns. A relation without the declaration is taken to have them. */
const mayHaveColumns = (spec: ObjectKindView): boolean => spec.role === "relation" || kindHasColumns(spec);

/** Whether the walk holds less of a container than it has. */
const isLeftOut = ({ folders }: ReachedContainer): boolean =>
  folders.some(({ count, held, failed }) => failed !== true && (count === undefined || held < count));

/** What the walk has read, and the reads that add to it, each under the bounds of `src/lib/db/inventory-bounds.ts`. */
class InventoryReading {
  readonly objects: AgentInventoryObject[] = [];
  readonly reached: ReachedContainer[] = [];
  /** The dotted path of every container that was asked for its counts, one whose count failed included. */
  readonly read: string[] = [];
  /** The first bound a package reported on a description. */
  truncated: AgentInventory["truncated"];
  /**
   * Whether some read answered what the inventory holds: a listing, or a count the walk takes as the answer without
   * listing, a kind counted as none or one whose names are withheld. A count of a kind that is then listed holds
   * nothing of its own where that listing fails.
   */
  answered = false;
  private columns = 0;
  private listings = 0;
  /** The provider's sentence for what it counted each floor from. */
  private readonly floors = new Map<string, string>();
  /** The provider's sentence for each `countIsListing` kind whose count was refused, never listed. */
  private readonly refusedCounts = new Map<string, string>();
  /** What each kind whose names are withheld counted, summed over the containers read; none of it is listed. */
  private readonly withheld = new Map<string, number>();
  /** The kinds whose names are withheld that some container read answered no count for. */
  private readonly withheldUncounted = new Set<string>();

  constructor(
    private readonly tree: GrantedObjectTree,
    private readonly capabilities: AgentEngineCapabilities,
    private readonly declared: readonly ObjectKindView[],
    private readonly words: ProviderWords,
    private readonly unread: UnreadParts,
  ) {}

  /** The declared kinds with what this reading learned of each. */
  get kinds(): readonly AgentInventoryKind[] {
    const { floors, refusedCounts, withheld, withheldUncounted } = this;
    return this.declared.map((spec) =>
      inventoryKind(spec, this.capabilities, {
        ...(floors.has(spec.id) ? { sampledFrom: floors.get(spec.id) } : {}),
        ...(refusedCounts.has(spec.id) ? { unavailable: refusedCounts.get(spec.id) } : {}),
        ...(withheld.has(spec.id) ? { withheldCount: withheld.get(spec.id) } : {}),
        ...(withheldUncounted.has(spec.id) ? { withheldUncounted: true as const } : {}),
      }),
    );
  }

  /**
   * Counts a container, which decides what of it is worth listing.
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
   * `inventoryNotes` in `context-snapshot.ts` tells the run.
   */
  async count({ path, kinds }: PendingContainer): Promise<ReachedContainer | undefined> {
    let counts: Awaited<ReturnType<GrantedObjectTree["countObjects"]>>;
    try {
      counts = await this.tree.countObjects(path);
    } catch (error) {
      recordFailedRead(this.unread, error, { read: "count", ...this.addressOf(path) });
      this.read.push(path.join("."));
      return undefined;
    }
    this.read.push(path.join("."));
    const folders: Folder[] = [];
    // A container that names its kinds is walked for those alone: asking it for another would meet the
    // provider's refusal of a request the model does not state.
    for (const spec of applicableKinds(this.declared, kinds)) {
      const count = Object.hasOwn(counts, spec.id) ? counts[spec.id] : undefined;
      if (count !== undefined && !isCountUnavailable(count) && count.count === 0) {
        this.answered = true;
        continue;
      }
      // A kind whose names are withheld is counted and never listed, so no name of it reaches a model.
      if (kindNamesWithheld(spec)) {
        if (count === undefined) this.withheldUncounted.add(spec.id);
        else if (isCountUnavailable(count)) {
          this.refusedCounts.set(spec.id, providerSentence(this.words, count.unavailable));
        } else {
          this.answered = true;
          this.withheld.set(spec.id, (this.withheld.get(spec.id) ?? 0) + count.count);
          if (isCountSampled(count)) this.floors.set(spec.id, providerSentence(this.words, count.sampledFrom));
        }
        continue;
      }
      if (count === undefined || isCountUnavailable(count)) {
        if (count !== undefined && kindCountIsListing(this.capabilities, spec.id)) {
          this.refusedCounts.set(spec.id, providerSentence(this.words, count.unavailable));
          continue;
        }
        folders.push({ spec, atLeast: false, held: 0 });
        continue;
      }
      const atLeast = isCountSampled(count);
      if (atLeast) this.floors.set(spec.id, providerSentence(this.words, count.sampledFrom));
      folders.push({ spec, count: count.count, atLeast, held: 0 });
    }
    const container = {
      path,
      folders: [...folders.filter(isRelation), ...folders.filter((folder) => !isRelation(folder))],
    };
    this.reached.push(container);
    return container;
  }

  /**
   * Reads a folder, or leaves it out: whole where it fits what is left of the bounds, not at all where it does not and
   * an empty inventory would hold it, since a later one may fit, and as far as the bounds go where no inventory would.
   */
  async readFolder(path: readonly string[], folder: Folder): Promise<void> {
    const { spec } = folder;
    const counted = folder.atLeast ? undefined : folder.count;
    if (counted !== undefined && this.wanted(spec, counted) === 0) return;
    if (this.listings >= INVENTORY_PAIR_LIMIT) return;
    this.listings += 1;
    let listed: readonly DatabaseObject[];
    try {
      listed = await this.tree.listObjects(path, spec.id);
    } catch (error) {
      recordFailedRead(this.unread, error, { read: "list", ...this.addressOf(path), kind: spec.id });
      folder.failed = true;
      return;
    }
    this.answered = true;
    folder.count = listed.length;
    const wanted = this.wanted(spec, listed.length);
    // A folder that named nothing is not described: that would buy a round trip for an empty answer.
    if (wanted > 0) await this.describeFolder(path, folder, listed, wanted);
  }

  /** How many of the `count` objects of a folder the inventory takes, before their columns are known. */
  private wanted(spec: ObjectKindView, count: number): number {
    if (this.columns >= AGENT_INVENTORY_COLUMN_LIMIT && mayHaveColumns(spec)) return 0;
    const room = AGENT_INVENTORY_LIMIT - this.objects.length;
    return count <= room || count > AGENT_INVENTORY_LIMIT ? Math.min(count, room) : 0;
  }

  /**
   * Describes `wanted` of the `listed` objects of a folder and keeps them.
   *
   * How wide a folder is shows only in its description, so one of more than `AGENT_INVENTORY_SAMPLE` objects is
   * described for that many first, and the rest is taken to be as wide. The first N a package describes need not be
   * the first N it listed, so of a folder read in part the described ones are kept.
   *
   * A description that fails keeps the names the listing answered, with the detail of the sample where that was read.
   * So does one the time of the walk ended in, which then ends the walk.
   */
  private async describeFolder(
    path: readonly string[],
    folder: Folder,
    listed: readonly DatabaseObject[],
    wanted: number,
  ): Promise<void> {
    const { spec } = folder;
    let details: ReadonlyMap<string, ObjectDetail> = new Map();
    let limit = wanted;
    const sampled = wanted > AGENT_INVENTORY_SAMPLE && mayHaveColumns(spec);
    try {
      if (sampled) {
        details = await this.describe(path, spec, AGENT_INVENTORY_SAMPLE, listed.length);
        limit = this.columnsAllow(details, listed.length, wanted);
        if (limit === 0) return;
      }
      if (!sampled || limit > details.size) details = await this.describe(path, spec, limit, listed.length);
    } catch (error) {
      const where = {
        read: "describeMany",
        ...this.addressOf(path),
        kind: spec.id,
        ...(details.size === 0 ? {} : { described: details.size }),
      } as const;
      if (!(error instanceof AgentSchemaReadTimeout)) recordFailedRead(this.unread, error, where);
      else recordUnreadPart(this.unread, where, `the reading ended after ${waitedSeconds(error.grantedMs)}`);
      this.keep(folder, chosenOf(listed, details, limit), details);
      if (error instanceof AgentSchemaReadTimeout) throw error;
      return;
    }
    const chosen = chosenOf(listed, details, limit);
    this.keep(folder, sampled ? this.withinColumns(chosen, details) : chosen, details);
  }

  /** The described objects of a folder by path, at most `limit` of the `count` it has. */
  private async describe(
    path: readonly string[],
    { id }: ObjectKindView,
    limit: number,
    count: number,
  ): Promise<ReadonlyMap<string, ObjectDetail>> {
    const { details, truncated } = await this.tree.describeObjects(path, id, limit);
    // A package reports the limit it was asked for as a bound, and that one is this walk's own, said as `leftOut`. Its
    // own bound is reported even when the listing fitted, because a complete list of objects whose columns were cut is
    // still an incomplete reading, and a model told otherwise reads a missing column as an absent one.
    if (truncated !== undefined && !(limit < count && truncated.limit >= limit)) {
      this.truncated ??= { limit: truncated.limit, reason: providerSentence(this.words, truncated.reason) };
    }
    return new Map(
      details.map((detail) => [
        pathKey(detail.path),
        // A column the engine only inferred from sampled data is named by the data, so it never enters the
        // inventory a model is grounded on.
        { ...detail, columns: machineColumns(detail.columns) },
      ]),
    );
  }

  /** How many of the `wanted` objects of a folder to describe, where all of them are as wide as the `sample`. */
  private columnsAllow(sample: ReadonlyMap<string, ObjectDetail>, count: number, wanted: number): number {
    const columns = [...sample.values()].reduce((sum, detail) => sum + detail.columns.length, 0);
    const width = sample.size === 0 ? 0 : columns / sample.size;
    const room = AGENT_INVENTORY_COLUMN_LIMIT - this.columns;
    if (width * wanted <= room) return wanted;
    const fitsAnEmptyInventory = count <= AGENT_INVENTORY_LIMIT && width * count <= AGENT_INVENTORY_COLUMN_LIMIT;
    return fitsAnEmptyInventory ? 0 : Math.floor(room / width);
  }

  /** The objects up to the first whose columns do not fit any more: a sample can be narrower than what follows it. */
  private withinColumns(
    chosen: readonly DatabaseObject[],
    details: ReadonlyMap<string, ObjectDetail>,
  ): readonly DatabaseObject[] {
    let room = AGENT_INVENTORY_COLUMN_LIMIT - this.columns;
    const end = chosen.findIndex((object) => {
      room -= details.get(pathKey(object.path))?.columns.length ?? 0;
      return room < 0;
    });
    return end === -1 ? chosen : chosen.slice(0, end);
  }

  private keep(folder: Folder, chosen: readonly DatabaseObject[], details: ReadonlyMap<string, ObjectDetail>): void {
    folder.held = chosen.length;
    for (const object of chosen) {
      const detail = details.get(pathKey(object.path));
      // Empty rather than absent where the folder answered no detail for this object, which
      // is a true reading on both of its arms: a kind that has no columns at all, and a
      // bulk read that ended before it reached this object. Neither may be shown
      // to a model as a column list that was read and found empty, which is why `truncated`
      // and `unreadParts` travel with the inventory.
      const columns = detail?.columns ?? [];
      this.columns += columns.length;
      this.objects.push({
        path: object.path,
        name: object.name,
        kind: object.kind,
        columns,
        // A refused index read carries the provider's sentence, read under the record's grant of its words like every
        // other provider sentence here (`providerSentence`).
        indexes: isIndexesUnavailable(detail?.indexes)
          ? { unavailable: providerSentence(this.words, detail.indexes.unavailable) }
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
  }

  /** A container of the deepest level by that level's word, as an unread part is named. */
  private addressOf(path: readonly string[]): AgentUnreadPartAddress {
    const level = this.capabilities.containerLevels?.[containerDepth(this.capabilities) - 1];
    return level === undefined ? {} : { container: path.join("."), containerLabel: level.label };
  }

  /** What was left out, where anything was: `pending` was never reached, and `ended` is the end of the walk's time. */
  leftOut(
    pending: readonly PendingContainer[],
    ended: AgentSchemaReadTimeout | undefined,
  ): AgentInventoryLeftOut | undefined {
    const partly = this.reached.filter(isLeftOut);
    if (partly.length === 0 && pending.length === 0 && ended === undefined) return undefined;
    const levels = this.capabilities.containerLevels ?? [];
    const level = levels[containerDepth(this.capabilities) - 1];
    const notNamed = partly.length - AGENT_LEFT_OUT_NAMED_MAX;
    // The deepest level first, which is the order the containers would have been read in.
    const notReached = levels
      .map(({ label, labelPlural }, at): AgentLeftOutCount => {
        const count = pending.filter(({ path }) => path.length === at + 1).length;
        return { count, label, labelPlural };
      })
      .filter(({ count }) => count > 0)
      .toReversed();
    return {
      ...(ended === undefined ? {} : { endedAfterMs: ended.grantedMs }),
      ...(level === undefined ? {} : { level: { label: level.label, labelPlural: level.labelPlural } }),
      containers: partly.slice(0, AGENT_LEFT_OUT_NAMED_MAX).map(({ path, folders }) => ({
        ...(level === undefined ? {} : { container: path.join(".") }),
        kinds: folders
          .filter(({ count, failed }) => failed !== true && count !== 0)
          .map(({ spec, count, atLeast, held }) => ({
            label: spec.label,
            labelPlural: spec.labelPlural,
            ...(count === undefined ? {} : { count }),
            ...(atLeast ? { atLeast } : {}),
            held,
          })),
      })),
      ...(notNamed <= 0 ? {} : { notNamed }),
      ...(notReached.length === 0 ? {} : { notReached }),
    };
  }
}

/** At most `limit` of the listed objects: those a description answered, and the first of the others where it fell short. */
function chosenOf(
  listed: readonly DatabaseObject[],
  details: ReadonlyMap<string, ObjectDetail>,
  limit: number,
): readonly DatabaseObject[] {
  if (limit >= listed.length) return listed;
  const described = listed.filter((object) => details.has(pathKey(object.path))).slice(0, limit);
  if (described.length === limit) return described;
  const others = listed.filter((object) => !details.has(pathKey(object.path)));
  return [...described, ...others.slice(0, limit - described.length)];
}

/** `level` with the container the session is in first. The others keep the order they were listed in. */
function sessionFirst(level: readonly Container[]): readonly Container[] {
  const path = sessionDefaultContainer(level);
  const own = level.find((container) => container.path === path);
  return own === undefined ? level : [own, ...level.filter((container) => container !== own)];
}

/**
 * The walk itself: every container of the engine's walk scope and every kind the object surface enumerates, in the
 * order a person who works in the open database needs them, as far as the bounds and the time go.
 *
 * `declared` is `enumerableKinds()` and never `declaredKinds()`: a kind only the Keys panel
 * enumerates is declared so its Source tab and edit resolve, and walking it would put one entry per
 * key in the capture and in plan mode's prompt (#1089 3.4, E13).
 *
 * THE ORDER. At each level the container the session is in comes first, and what a container holds is listed when its
 * turn comes, so another database that is slow or broken is asked for nothing before the open one's tables are read.
 * The relations of every container come before its other kinds, so procedures cost no table its place. An engine that
 * states a walk scope is listed first, because the containers outside its scope are counted, and then read in this
 * order.
 *
 * WHAT IS LEFT OUT is recorded, never dropped in silence (`AgentInventoryLeftOut`): a folder the bounds have no room
 * for, and what the walk had not read when its time ended, which costs nothing that was read before. Past
 * `AGENT_LEFT_OUT_NAMED_MAX` such containers no further one is counted, so a server of thousands of them does not spend
 * the time on numbers nobody reads.
 *
 * A read below the top-level listing that the package raised a failure of one part for (`part`, the rule
 * `unreadPartRule` in tools.ts states) costs that part, recorded in `unreadParts`: a failed listing of a parent costs
 * what is below it; a failed count costs its container, which is not listed, since the count is the package's one
 * answer about it; a failed listing costs that kind in that container; a failed bulk description costs the folder's
 * columns and indexes, and its objects are kept by the names the listing answered. Where no read answered what the
 * inventory holds, the walk throws Studio's answer of the first failure, and where its time ended before the first
 * object, that end, so a reading of nothing fails as it always did. Any other failure ends the walk.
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

  const unread: UnreadParts = { part, named: [], notNamed: 0 };
  const reading = new InventoryReading(tree, capabilities, declared, words, unread);
  const depth = containerDepth(capabilities);
  const levels = capabilities.containerLevels ?? [];
  const scoped =
    capabilities.agentWalkScope === undefined
      ? undefined
      : await scopedContainers(tree, capabilities, unread, top.containers);
  /** The containers still to be read, the next one last. */
  const pending: PendingContainer[] = (
    scoped?.containers ?? (depth === 0 ? [{ path: [] }] : sessionFirst(top.containers))
  ).toReversed();
  /** The containers of the deepest level that were listed, which say where the session is. */
  const deepest: Container[] = depth === 1 ? [...top.containers] : [];
  let ended: AgentSchemaReadTimeout | undefined;
  try {
    let named = 0;
    while (named < AGENT_LEFT_OUT_NAMED_MAX) {
      // Taken off only once it was read, so the one the time ended in is still among those that were not reached.
      const next = pending.at(-1);
      if (next === undefined) break;
      if (next.path.length < depth) {
        let children: readonly Container[] = [];
        try {
          // oxlint-disable-next-line no-await-in-loop -- the walk reads in order and stops reading when its grant ends, so the loop's order is the behaviour.
          children = (await tree.containers(next.path)).containers;
        } catch (error) {
          recordFailedRead(unread, error, {
            read: "containers",
            container: next.path.join("."),
            containerLabel: levels[next.path.length - 1].label,
          });
        }
        if (next.path.length === depth - 1) deepest.push(...children);
        pending.pop();
        for (const child of sessionFirst(children).toReversed()) pending.push(child);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const container = await reading.count(next);
      pending.pop();
      if (container === undefined) continue;
      const relations = container.folders.filter(isRelation);
      for (const folder of relations) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await reading.readFolder(container.path, folder);
      }
      if (isLeftOut({ path: container.path, folders: relations })) named += 1;
    }
    for (const { path, folders } of reading.reached) {
      for (const folder of folders) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        if (!isRelation(folder)) await reading.readFolder(path, folder);
      }
    }
  } catch (error) {
    if (!(error instanceof AgentSchemaReadTimeout) || reading.objects.length === 0) throw error;
    ended = error;
  }
  // A walk whose every read failed read nothing: it fails as the reading it was, in the first failure's sentence.
  if (unread.first !== undefined && !reading.answered) throw unread.first.answer;

  const { truncated } = reading;
  const leftOut = reading.leftOut(pending, ended);
  const inventory: AgentInventory = {
    objects: reading.objects,
    kinds: reading.kinds,
    ...(truncated === undefined ? {} : { truncated }),
    ...(leftOut === undefined ? {} : { leftOut }),
    ...(scoped === undefined || (scoped.unread === 0 && scoped.unlistedParents.length === 0)
      ? {}
      : {
          unreadContainers: {
            count: scoped.unread,
            label: levels[depth - 1].label,
            labelPlural: levels[depth - 1].labelPlural,
            read: reading.read,
            ...(scoped.unlistedParents.length === 0 ? {} : { unlistedParents: scoped.unlistedParents }),
            ...(scoped.unlistedParentsNotNamed === undefined
              ? {}
              : { unlistedParentsNotNamed: scoped.unlistedParentsNotNamed }),
          },
        }),
    ...(unread.named.length === 0 ? {} : { unreadParts: unread.named }),
    ...(unread.notNamed === 0 ? {} : { unreadPartsNotNamed: unread.notNamed }),
  };
  const defaultContainer =
    scoped === undefined ? (depth === 0 ? [] : sessionDefaultContainer(deepest)) : scoped.defaultContainer;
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
 * The containers a walk under the engine's scope reads, the session's own first, and how many the scope leaves out.
 *
 * Every level is listed before anything is read, because the containers out of the scope are counted, and the scope
 * keeps or skips them at the deepest level (`scopeGroundingContainers`). `containerDepth()` decides that level, never
 * `containerLevels.length`. The depth comes from the capabilities the RUN CONTEXT holds, which is why this is not
 * `enumerateContainers`; the rules for the session default and each container's kinds are shared (`enumerationOf`).
 *
 * The default the level above the deepest marks is read by the same rule, for a scope that declares `whenNoDefault`.
 *
 * A parent whose listing the package failed by the rule `unreadPartRule` (tools.ts) states costs the containers below
 * it, and the walk goes on with the other parents, because a configured catalog the engine cannot load, or one too
 * large for the provider to walk, would otherwise leave every run on the connection with no inventory. A parent the
 * scope reads nothing below (`scopeReadsUnder`) is carried in `unlistedParents` with Studio's answer of the failure,
 * since the walk would never have read it; any other is an unread part (`unread`). Past the first
 * `UNLISTED_PARENTS_NAMED_MAX` unlisted parents, in the order they were listed, the rest are counted in
 * `unlistedParentsNotNamed` and not named, and every parent is still asked. Any other failure ends the walk.
 */
async function scopedContainers(
  tree: GrantedObjectTree,
  capabilities: AgentEngineCapabilities,
  unread: UnreadParts,
  topLevel: readonly Container[],
): Promise<{
  readonly containers: readonly PendingContainer[];
  readonly unread: number;
  readonly defaultContainer?: readonly string[];
  readonly unlistedParents: readonly AgentUnlistedParent[];
  readonly unlistedParentsNotNamed?: AgentUnlistedParentsNotNamed;
}> {
  const depth = containerDepth(capabilities);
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
          recordFailedRead(unread, error, {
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

  const { enumeration, unread: outOfScope } = scopeGroundingContainers(
    enumerationOf(level),
    capabilities.agentWalkScope,
    parentDefault,
  );
  const { defaultContainer, containers, containerKinds } = enumeration;
  const pending = containers.map((path, at): PendingContainer => ({ path, kinds: containerKinds?.[at] }));
  const isOwn = ({ path }: PendingContainer): boolean =>
    defaultContainer !== undefined && pathKey(path) === pathKey(defaultContainer);
  return {
    containers: [...pending.filter(isOwn), ...pending.filter((container) => !isOwn(container))],
    unread: outOfScope,
    ...(defaultContainer === undefined ? {} : { defaultContainer }),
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

type UnreadPartWhere = Omit<AgentUnreadPartRead, "reason"> & AgentUnreadPartAddress;

/** Records in `unread` the read `where` names as one the package failed, or throws `error` on (`PartFailure`). */
function recordFailedRead(unread: UnreadParts, error: unknown, where: UnreadPartWhere): void {
  const failed = unread.part(error);
  unread.first ??= failed;
  recordUnreadPart(unread, where, failed.reason);
}

function recordUnreadPart(unread: UnreadParts, where: UnreadPartWhere, reason: string): void {
  if (unread.named.length < UNREAD_PARTS_NAMED_MAX) unread.named.push({ ...where, reason });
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
