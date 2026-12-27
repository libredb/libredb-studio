/** The steps of a turn, one from each recorded reading (#3891). Every entry changes the list by one rule below. */
import type { AgentInventoryNoun } from "@/lib/agent/inventory-noun";
import { inventoryGaps, leavesNamesOut, leftOutCounts, unlistedInventoryReason } from "@/lib/agent/inventory-objects";
import type {
  AgentArtifactReference,
  AgentInventory,
  AgentInventoryGaps,
  AgentInventoryLeftOut,
  AgentLeftOutKind,
  AgentRunEvent,
  AgentRunNote,
  AgentToolRefusal,
} from "@/lib/agent/types";
import type { ClientAgentContainers, ClientAgentReadingWords } from "@/lib/catalog/client-catalog";
import type { AgentTimelineItem } from "./timeline";
import type {
  AgentTurnFact,
  AgentTurnResult,
  AgentTurnResultKind,
  AgentTurnStep,
  AgentWorkingStep,
} from "./turn-types";

type EventOf<K extends AgentRunEvent["kind"]> = Extract<AgentRunEvent, { kind: K }>;
type ReadStep = Extract<AgentTurnStep, { kind: "read" }>;

/** What each of Studio's own tools reads. A tool that is not here is a reading an engine's package declares. */
const READ_BY: ReadonlyMap<string, AgentTurnResultKind> = new Map([
  ["run_read_query", "query"],
  ["inspect_plan", "plan"],
  ["profile_table", "values"],
  ["inspect_operations", "activity"],
  ["inspect_schema", "schema"],
]);

const DOING: Readonly<Record<AgentTurnResultKind, AgentWorkingStep>> = {
  query: { kind: "query" },
  plan: { kind: "plan" },
  values: { kind: "values", table: null },
  activity: { kind: "activity" },
  reading: { kind: "activity" },
  schema: { kind: "schema" },
};

/** A query that was sent, and that the database refused. */
export const isFailedQuery = (step: AgentTurnStep): boolean =>
  step.kind === "read" && step.of === "query" && step.outcome === "failed";

export function resultOf(
  { runId, correlationId, summary }: AgentArtifactReference,
  kind: AgentTurnResultKind,
  statement: string | null,
  resultId: string | null,
): AgentTurnResult {
  const { rowCount, columnNames, elapsedMs } = summary;
  return { runId, correlationId, resultId, kind, statement, rowCount, columns: columnNames, elapsedMs, chart: null };
}

/** How a refused reading ended, and what whoever refused it said. An internal code is nobody's words. */
function refusedAs(refusal: AgentToolRefusal, headline: string): Pick<ReadStep, "outcome" | "message" | "elapsedMs"> {
  switch (refusal.class) {
    case "policy-denied":
    case "approval-required":
      return { outcome: "refused", message: null, elapsedMs: null };
    case "reading-refused":
      return { outcome: "failed", message: headline, elapsedMs: refusal.elapsedMs ?? null };
    case "not-sent":
      return { outcome: "not-sent", message: refusal.detail, elapsedMs: null };
    case "database-error":
      return {
        outcome: refusal.sent === false ? "not-sent" : "failed",
        message: refusal.message,
        elapsedMs: refusal.elapsedMs ?? null,
      };
  }
}

/** How many of the containers that were left out have a line of their own. */
const LEFT_OUT_LINES = 5;

const isHeldInPart = (kind: AgentLeftOutKind): kind is AgentLeftOutKind & { readonly count: number } =>
  kind.held > 0 && kind.count !== undefined && kind.held < kind.count;

/**
 * What was left out. The first containers have a line for what was read of a kind and one for the kinds nothing was read
 * of, and the others are counted. Then the columns, and the end of the time.
 */
function leftOutSteps(leftOut: AgentInventoryLeftOut): readonly AgentTurnStep[] {
  const lines = leftOut.containers.slice(0, LEFT_OUT_LINES).flatMap(({ container = null, kinds }): AgentTurnStep[] => {
    const none = kinds.filter(({ held }) => held === 0);
    return [
      ...kinds.filter(isHeldInPart).map((held) => ({ kind: "schema-read-in-part", container, held }) as const),
      ...(none.length === 0 ? [] : [{ kind: "schema-left-out", container, kinds: none } as const]),
    ];
  });
  const { whole, inPart } = leftOutCounts(leftOut, LEFT_OUT_LINES);
  const { columnsOf, endedAfterMs } = leftOut;
  return [
    ...lines,
    ...(whole.length === 0 ? [] : [{ kind: "schema-left-out-more", counts: whole, named: lines.length > 0 } as const]),
    ...(inPart === undefined ? [] : [{ kind: "schema-more-in-part", count: inPart } as const]),
    ...(columnsOf === undefined ? [] : [{ kind: "schema-columns-left-out", objectCount: columnsOf } as const]),
    ...(endedAfterMs === undefined ? [] : [{ kind: "schema-reading-ended", afterMs: endedAfterMs } as const]),
  ];
}

export class TurnSteps {
  /** `levels` are those a question can be limited by, the outer one first. */
  constructor(
    private readonly noun: AgentInventoryNoun,
    private readonly levels: ClientAgentContainers["levels"],
  ) {}

  readonly list: AgentTurnStep[] = [];
  /** What the last entry says the agent does. */
  working: AgentWorkingStep = { kind: "window" };
  /** The rows of each result the model was shown, by the result, where the run recorded it. */
  readonly rowsShown = new Map<string, number>();
  private gaps: readonly AgentTurnFact[] = [];
  private hasContext = false;
  /** Whether the schema that was read is not the whole one, so a name that is not in it may still exist. */
  schemaInPart = false;
  /** How many tables the schema that was read has, null while none was. */
  private objectCount: number | null = null;
  private readonly drafts = new Map<string, string>();
  /** The place in the list of each step that was started. */
  private readonly places = new Map<string, number>();

  get results(): readonly AgentTurnResult[] {
    return this.list.flatMap((step) => (step.kind === "read" && step.result !== null ? [step.result] : []));
  }

  /** What could not be read of the schema, for the reader of the answer. */
  get schemaFacts(): readonly AgentTurnFact[] {
    return this.gaps;
  }

  driver(): void {
    this.working = this.hasContext ? { kind: "waiting" } : { kind: "schema" };
  }

  schema(
    objectCount: number,
    { named, notNamed }: AgentInventoryGaps,
    { leftOut, onlyIn }: Pick<AgentInventory, "leftOut" | "onlyIn">,
  ): void {
    this.objectCount = objectCount;
    this.schemaInPart = onlyIn !== undefined || (leftOut !== undefined && leavesNamesOut(leftOut));
    this.list.push({ kind: "schema", objectCount });
    if (leftOut !== undefined) this.list.push(...leftOutSteps(leftOut));
    for (const { part, reason } of named) this.list.push({ kind: "schema-part-unread", part, reason });
    this.context([
      ...(leftOut === undefined
        ? []
        : [
            {
              kind: "schema-left-out",
              leftOut,
              noun: this.noun,
              levels: this.levels,
              ...(onlyIn === undefined ? {} : { onlyIn }),
            } as const,
          ]),
      ...named.map(({ part }) => ({ kind: "schema-incomplete", part }) as const),
      ...(notNamed === 0
        ? []
        : [{ kind: "schema-incomplete", part: `${notNamed} more ${notNamed === 1 ? "part" : "parts"}` } as const]),
    ]);
  }

  captured({ snapshot, tableCount, columnValues }: EventOf<"context-captured">): void {
    const unlisted = snapshot === undefined ? undefined : unlistedInventoryReason(snapshot);
    if (unlisted !== undefined) {
      this.list.push({ kind: "schema-part-unread", part: "the schema", reason: unlisted });
      this.context([{ kind: "schema-incomplete", part: "the schema" }]);
      return;
    }
    const gaps = snapshot === undefined ? { named: [], notNamed: 0 } : inventoryGaps(snapshot);
    this.schema(tableCount, gaps, snapshot ?? {});
    if (columnValues !== undefined && "unread" in columnValues) this.list.push({ kind: "column-values-unread" });
  }

  /** The recorded detail holds the engine's own text and is not repeated. */
  schemaUnread(why: AgentTurnFact): void {
    this.list.push({ kind: "schema-unread" });
    this.context([why]);
  }

  private context(gaps: readonly AgentTurnFact[]): void {
    this.gaps = gaps;
    this.hasContext = true;
    this.working = { kind: "waiting" };
  }

  lookedUp({ tables }: Extract<AgentRunNote, { kind: "schema-looked-up" }>): void {
    this.list.push({ kind: "looked-up", tables: tables.length, total: this.objectCount });
    this.working = { kind: "looking-up", table: tables.length === 1 ? tables[0] : null };
  }

  drafted({ stepId, sql }: EventOf<"statement-drafted">): void {
    this.drafts.set(stepId, sql);
  }

  invoked({ stepId, tool }: EventOf<"tool-invoked">): void {
    const of = READ_BY.get(tool) ?? "reading";
    this.places.set(stepId, this.list.length);
    this.list.push({
      kind: "read",
      of,
      table: null,
      words: null,
      outcome: "working",
      statement: this.drafts.get(stepId) ?? null,
      result: null,
      elapsedMs: null,
      message: null,
    });
    this.working = DOING[of];
  }

  completed({ stepId, artifact, rowsShown, resultId }: EventOf<"tool-completed">): void {
    if (rowsShown !== undefined) this.rowsShown.set(artifact.correlationId, rowsShown);
    this.change(stepId, (step) => ({
      outcome: "done",
      result: resultOf(artifact, step.of, step.statement, resultId ?? null),
      elapsedMs: artifact.summary.elapsedMs,
    }));
    this.working = { kind: "waiting" };
  }

  refused({ stepId, refusal }: EventOf<"tool-refused">, item: AgentTimelineItem): void {
    const ended = refusedAs(refusal, item.headline);
    this.change(stepId, () => ended);
    this.working = { kind: refusal.class === "database-error" && ended.outcome === "failed" ? "retrying" : "waiting" };
  }

  profiled({ artifact, profile }: EventOf<"table-profiled">): void {
    this.changeResult(artifact.correlationId, { table: profile.table });
  }

  /** A reading a package declares, or its refusal of one, in the words the run's engine states for it. */
  declared(
    { event, artifact }: EventOf<"declared-evidence">,
    { headline, detail = "" }: AgentTimelineItem,
    words: ClientAgentReadingWords | undefined,
  ): void {
    const stated = artifact === undefined ? words?.refusalEvents : words?.evidence;
    if (stated === undefined || !Object.hasOwn(stated, event)) return;
    if (artifact === undefined) this.list.push({ kind: "noted", headline, detail });
    else this.changeResult(artifact.correlationId, { words: headline, message: detail });
  }

  /** The question ended: nothing works any more. */
  end(): void {
    this.list.forEach((step, index) => {
      if (step.kind === "read" && step.outcome === "working") this.list[index] = { ...step, outcome: "unfinished" };
    });
  }

  private change(stepId: string, next: (step: ReadStep) => Partial<ReadStep>): void {
    const place = this.places.get(stepId);
    const step = place === undefined ? undefined : this.list[place];
    if (place !== undefined && step?.kind === "read") this.list[place] = { ...step, ...next(step) };
  }

  private changeResult(correlationId: string, next: Partial<ReadStep>): void {
    const place = this.list.findIndex((step) => step.kind === "read" && step.result?.correlationId === correlationId);
    const step = this.list[place];
    if (step?.kind === "read") this.list[place] = { ...step, ...next };
  }
}
