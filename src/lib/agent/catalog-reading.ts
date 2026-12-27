/**
 * The rows a composed inventory is built from: one statement per catalog kind, or one per kind of each schema a
 * question was limited to.
 *
 * All statements of one kind share the limits of one, so several schemas hold no more in memory than a whole database.
 */
import type { ErrorKind } from "@libredb/provider-sdk/errors";
import { containerDepth, declaredKinds } from "@/lib/db/object-kinds";
import { isWithin, pathKey } from "@/lib/db/object-path";
import { measureRowBytes } from "@/lib/db/read-only-budget";
import type { AgentCatalogKind } from "./composed-sql-primitives";
import type { AgentContextUnavailableCode } from "./context-snapshot";
import { AGENT_WORKFLOW_BUDGETS, type AgentResultLimits, CATALOG_READ_LIMITS } from "./execution-policy";
import { unlistedReason } from "./inventory-walk";
import { type AgentToolContext, type AgentToolOutcome, readCatalogForGrounding, refusedErrorKind } from "./tools";
import type {
  AgentChosenContainers,
  AgentInventory,
  AgentInventoryObject,
  AgentUnreadCatalogPart,
  AgentUnreadPart,
} from "./types";

type CatalogRow = Readonly<Record<string, unknown>>;
type ContainerPath = readonly string[];

/** A read without which there is no inventory, as the run is told of it. */
export interface RefusedCatalogReading {
  readonly kind: "refused";
  readonly reasonCode: AgentContextUnavailableCode;
  readonly detail: string;
  readonly errorKind?: ErrorKind;
  /** Present where what was read was past a limit on its size, so that a smaller part of it can be read. */
  readonly tooLarge?: true;
}

export interface CatalogReading {
  readonly kind: "read";
  readonly rows: ReadonlyMap<AgentCatalogKind, readonly CatalogRow[]>;
  /** Whether an object built from the rows is one the question is about. */
  readonly holds: (object: AgentInventoryObject) => boolean;
  /** What the reading says of itself in the inventory: what it was limited to and what it did not read. */
  readonly gaps: Pick<AgentInventory, "onlyIn" | "leftOut" | "unreadParts" | "unreadCatalogParts">;
}

/**
 * The catalog kinds a composed inventory stands without, each by the part it reads. A kind that is not here reads the
 * tables themselves, and with them missing there is nothing to stand.
 */
const CATALOG_PART_OF_KIND: Partial<Record<AgentCatalogKind, AgentUnreadCatalogPart["part"]>> = {
  relations: "foreign-keys",
  indexes: "indexes",
};

/** The kinds a read past its rows or its bytes is refused with, by a provider or by Studio. */
const TOO_LARGE: ReadonlySet<ErrorKind | undefined> = new Set([
  "row-budget-refusal",
  "studio-row-budget-refusal",
  "byte-budget-refusal",
  "studio-byte-budget-refusal",
]);

/** One statement that brought no rows. */
interface FailedRead extends RefusedCatalogReading {
  /** Why, on one line, as a note of an unread part says it. */
  readonly reason: string;
}

/**
 * Why a read did not complete: the failure's own sentence, already scrubbed, for a read the database or a limit
 * refused, and the code of the rule that stopped it for one that was never sent. On one line and cut, since the note of
 * it is read in every packing, and without its last full stop, since a sentence is written around it.
 */
function unreadReason(outcome: Exclude<AgentToolOutcome, { kind: "completed" }>): string {
  if (outcome.kind === "refused" && outcome.refusal.class === "database-error") {
    return unlistedReason(outcome.refusal.message).replace(/(?<!\.)\.$/, "");
  }
  const stopped = outcome.kind === "refused" ? outcome.refusal : outcome;
  return `the read was not sent (${"reasonCode" in stopped ? stopped.reasonCode : stopped.class})`;
}

/** One statement's rows, released from the run at once: nothing cites them, and they may be 16 MiB. */
async function readRows(
  context: AgentToolContext,
  kind: AgentCatalogKind,
  schema: string | undefined,
  limits: AgentResultLimits,
  nowMs: number,
): Promise<readonly CatalogRow[] | FailedRead> {
  const outcome = await readCatalogForGrounding(context, { kind, ...(schema === undefined ? {} : { schema }) }, limits);
  if (outcome.kind !== "completed") {
    return {
      kind: "refused",
      reasonCode: "CATALOG_READ_REFUSED",
      detail: outcome.modelText,
      errorKind: refusedErrorKind(outcome),
      reason: unreadReason(outcome),
    };
  }
  const { correlationId } = outcome.artifact;
  const artifact = context.artifacts.get(correlationId, nowMs);
  if (artifact === undefined) {
    return {
      kind: "refused",
      reasonCode: "CATALOG_RESULT_UNAVAILABLE",
      detail: `The ${kind} inventory was read but its rows are no longer held by this run.`,
      reason: "the rows were read but are no longer held by this run",
    };
  }
  context.artifacts.release(correlationId);
  return artifact.value.rows;
}

const isFailed = (read: readonly CatalogRow[] | FailedRead): read is FailedRead => "kind" in read;

/**
 * What `limits` leaves after `rows`, measured as the limit measures an answer. Where nothing is left it is one byte,
 * which every row is longer than and a schema without a row is not.
 */
function leftAfter(limits: AgentResultLimits, rows: readonly CatalogRow[]): AgentResultLimits {
  const maxRows = limits.maxRows - rows.length;
  const maxBytes = limits.maxBytes - rows.reduce((sum, row) => sum + measureRowBytes(row), 0);
  return maxRows > 0 && maxBytes > 0 ? { maxRows, maxBytes } : { maxRows: 1, maxBytes: 1 };
}

/**
 * The refusal of a whole reading, and whether it was too large. What helps then is said only where the engine has a
 * level a question can be limited by, in that level's word.
 */
function refusedWhole({ reason: _reason, ...refused }: FailedRead, context: AgentToolContext): RefusedCatalogReading {
  if (!TOO_LARGE.has(refused.errorKind)) return refused;
  const level = context.capabilities.containerLevels?.[containerDepth(context.capabilities) - 1];
  if (level === undefined) return { ...refused, tooLarge: true };
  return {
    ...refused,
    tooLarge: true,
    detail: `${refused.detail}\nA question limited to fewer or smaller ${level.labelPlural} can be read.`,
  };
}

/** The chosen containers, the session's own first. */
function inReadingOrder({ containers, session }: AgentChosenContainers): readonly ContainerPath[] {
  const own = session === undefined ? undefined : pathKey(session);
  const isOwn = (path: ContainerPath): boolean => pathKey(path) === own;
  return [...containers.filter(isOwn), ...containers.filter((path) => !isOwn(path))];
}

/**
 * Whether an object stands in a chosen container. A package that states no address answers one dotted name, and a
 * schema's name and a table's name can both hold a dot: such a name belongs to the longest container that starts it,
 * chosen or listed beside the chosen ones.
 */
function standsIn({ containers, others = [] }: AgentChosenContainers): (object: AgentInventoryObject) => boolean {
  const isChosen = new Map([
    ...others.map((container) => [container.join("."), false] as const),
    ...containers.map((container) => [container.join("."), true] as const),
  ]);
  const holdsDotted = (name: string): boolean => {
    for (let dot = name.lastIndexOf("."); dot > 0; dot = name.lastIndexOf(".", dot - 1)) {
      const chosen = isChosen.get(name.slice(0, dot));
      if (chosen !== undefined) return chosen;
    }
    return false;
  };
  return ({ path, name }) =>
    path === undefined ? holdsDotted(name) : containers.some((container) => isWithin(path, container));
}

/**
 * Reads `kinds`, narrowed to what the question is limited to. A statement of a package takes one schema, so few chosen
 * ones are read one by one, as many as cost at most a third of the run's statements; more of them are taken out of the
 * whole database's rows.
 *
 * A foreign key or index read that does not complete costs that part and not the tables (#3878). Half of such a part
 * would read as tables without an index, so one schema's failure costs the part of all of them. A schema whose tables
 * were not read is left out by name, and the others are read.
 *
 * A failure raised before a statement left is about the connection and is thrown.
 */
export async function readCatalogRows(
  context: AgentToolContext,
  kinds: readonly AgentCatalogKind[],
  nowMs: number,
): Promise<CatalogReading | RefusedCatalogReading> {
  const { chosen, capabilities } = context;
  const { maxStatementsPerRun } = AGENT_WORKFLOW_BUDGETS[context.workflowType].policy.budgets;
  const depth = containerDepth(capabilities);
  const isOneByOne =
    chosen !== undefined && depth === 1 && chosen.containers.length * kinds.length * 3 <= maxStatementsPerRun;
  /** What each statement reads: one chosen container, or everything. */
  let targets: readonly (ContainerPath | undefined)[] = isOneByOne ? inReadingOrder(chosen) : [undefined];

  const rows = new Map<AgentCatalogKind, readonly CatalogRow[]>();
  const tooLarge: ContainerPath[] = [];
  const unreadParts: AgentUnreadPart[] = [];
  const unreadCatalogParts: AgentUnreadCatalogPart[] = [];
  for (const kind of kinds) {
    const part = CATALOG_PART_OF_KIND[kind];
    const read: CatalogRow[] = [];
    const readOf: (ContainerPath | undefined)[] = [];
    let limits = CATALOG_READ_LIMITS;
    let failed: FailedRead | undefined;
    for (const target of targets) {
      const answered = await readRows(context, kind, target?.[0], limits, nowMs);
      if (!isFailed(answered)) {
        read.push(...answered);
        readOf.push(target);
        limits = leftAfter(limits, answered);
        continue;
      }
      failed ??= answered;
      if (part !== undefined) break;
      if (target === undefined) continue;
      if (TOO_LARGE.has(answered.errorKind)) tooLarge.push(target);
      else {
        const { label } = (capabilities.containerLevels ?? [])[depth - 1];
        unreadParts.push({
          read: "containers",
          container: target.join("."),
          containerLabel: label,
          reason: answered.reason,
        });
      }
    }
    if (part === undefined) {
      if (failed !== undefined && readOf.length === 0) return refusedWhole(failed, context);
      targets = readOf;
    }
    if (part !== undefined && failed !== undefined) unreadCatalogParts.push({ part, reason: failed.reason });
    else rows.set(kind, read);
  }
  return {
    kind: "read",
    rows,
    holds: chosen === undefined || isOneByOne ? () => true : standsIn(chosen),
    gaps: {
      ...(chosen === undefined ? {} : { onlyIn: chosen.containers }),
      ...(tooLarge.length === 0 ? {} : { leftOut: leftOutOf(tooLarge, context) }),
      ...(unreadParts.length === 0 ? {} : { unreadParts }),
      ...(unreadCatalogParts.length === 0 ? {} : { unreadCatalogParts }),
    },
  };
}

/** The containers that did not fit, as a walk says it of one it held nothing of. */
function leftOutOf(
  containers: readonly ContainerPath[],
  { capabilities }: AgentToolContext,
): NonNullable<AgentInventory["leftOut"]> {
  const { label, labelPlural } = (capabilities.containerLevels ?? [])[containerDepth(capabilities) - 1];
  const kinds = declaredKinds(capabilities)
    .filter(({ role }) => role === "relation")
    .map((spec) => ({ label: spec.label, labelPlural: spec.labelPlural, held: 0 }));
  return {
    level: { label, labelPlural },
    containers: containers.map((path) => ({ container: path.join("."), kinds })),
  };
}
