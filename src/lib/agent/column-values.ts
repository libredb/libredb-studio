/**
 * The values of the text columns that hold few, read from the engine's own statistics for one question.
 *
 * They are data, so they are read only where the connection's setting, the question and the engine's package all say so,
 * and no masked column's are handed on. Nothing keeps them: they are in no ledger, no held inventory and no fingerprint,
 * and a drive that goes on reads them again.
 */
import { AgentComposedSqlError, type AgentColumnValues } from "@libredb/provider-sdk/agent";
import { DEFAULT_MASKING_CONFIG, namesToMatch } from "@/lib/data-masking";
import { DatabaseError, ExecutionProfileError } from "@/lib/db/errors";
import { logger } from "@/lib/logger";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import type { AgentContextCharge } from "./context-snapshot";
import { CATALOG_READ_LIMITS } from "./execution-policy";
import type { AgentColumnValuesReading } from "./languages/pack";
import { engineServerDialect } from "./package-dialect";
import { type AgentToolContext, readStatementForGrounding } from "./tools";
import type { AgentColumnValuesUnread, AgentRunRecord } from "./types";

/** The most different values a column may hold for them to be shown. */
export const COLUMN_VALUES_MOST = 20;

export type ColumnValuesOutcome = (
  | { readonly kind: "read"; readonly values: AgentColumnValues; readonly columns: number }
  | { readonly kind: "unread"; readonly reason: AgentColumnValuesUnread }
) & {
  /** What the reading cost the run, off its tracker, as a capture states it. */
  readonly charged: AgentContextCharge;
};

/**
 * One spelling for all letter cases. Upper case, because the grid's rules compare that way (a regular expression that
 * ignores case), so no name they match is missed here.
 */
const folded = (name: string): string => name.toUpperCase();

/**
 * The names whose columns are left out: those of the built-in masking rules, and those the asker's own rules name.
 *
 * They are compared as names and never run as expressions, since a person's expression can stop a server. The built-in
 * rules are plain names, which a test holds.
 */
function maskedNames(except: readonly string[]): ReadonlySet<string> {
  const builtIn = DEFAULT_MASKING_CONFIG.patterns.filter(({ enabled }) => enabled);
  return new Set([...builtIn.flatMap(({ columnPatterns }) => columnPatterns), ...except].map(folded));
}

/** `values` without the masked columns, each list in one order, so the same values always give the same text. */
function shownValues(values: AgentColumnValues, masked: ReadonlySet<string>): AgentColumnValues {
  const shown = new Map<string, ReadonlyMap<string, readonly string[]>>();
  for (const [table, columns] of values) {
    const kept = [...columns].filter(([column]) => !namesToMatch(column).some((name) => masked.has(folded(name))));
    if (kept.length > 0) shown.set(table, new Map(kept.map(([column, listed]) => [column, listed.toSorted()])));
  }
  return shown;
}

/** Says in the log why nothing was read: the kind of the error and no text of it, which can quote what was read. */
function unread(context: AgentToolContext, reason: AgentColumnValuesUnread, cause: string): AgentColumnValuesUnread {
  logger.warn(`agent run ${context.runId}: the values of columns could not be read`, { reason, cause });
  return reason;
}

async function readValues(
  context: AgentToolContext,
  reading: AgentColumnValuesReading,
): Promise<AgentColumnValues | AgentColumnValuesUnread> {
  try {
    const outcome = await readStatementForGrounding(
      context,
      { sql: reading.compose(COLUMN_VALUES_MOST), label: "column values" },
      CATALOG_READ_LIMITS,
    );
    if (outcome.kind !== "completed") return unread(context, "READ_REFUSED", outcome.kind);
    const { correlationId } = outcome.artifact;
    const artifact = context.artifacts.get(correlationId, context.clock?.() ?? Date.now());
    if (artifact === undefined) return unread(context, "RESULT_UNAVAILABLE", "no result is held");
    // Nothing cites this read, so its rows do not stay for as long as the run does.
    context.artifacts.release(correlationId);
    return reading.build(artifact.value.rows, COLUMN_VALUES_MOST);
  } catch (error) {
    if (error instanceof PackageFunctionError || error instanceof AgentComposedSqlError) {
      return unread(context, "PACKAGE_ANSWER_REFUSED", error.name);
    }
    // The connection or its read-only profile failed before the statement left. Any other failure is Studio's own.
    if (error instanceof DatabaseError || error instanceof ExecutionProfileError) {
      return unread(context, "READ_REFUSED", error.name);
    }
    throw error;
  }
}

/** The values the model may be shown for this question, or null where none may be asked for: then nothing is sent. */
export async function readColumnValues(
  context: AgentToolContext,
  record: Pick<AgentRunRecord, "permission" | "columnValues">,
): Promise<ColumnValuesOutcome | null> {
  const { columnValues, permission } = record;
  if (context.connection.agentColumnValues !== true || permission !== "read-data" || columnValues === undefined) {
    return null;
  }
  const reading = engineServerDialect(context.connection.type).columnValues;
  if (reading === "unsupported") return null;

  const before = context.tracker.usage(context.runId);
  const read = await readValues(context, reading);
  const after = context.tracker.usage(context.runId);
  const charged = {
    statements: after.executedStatements - before.executedStatements,
    elapsedMs: after.totalElapsedMs - before.totalElapsedMs,
  };
  if (typeof read === "string") return { kind: "unread", reason: read, charged };
  const values = shownValues(read, maskedNames(columnValues.except));
  return { kind: "read", values, columns: [...values.values()].reduce((sum, { size }) => sum + size, 0), charged };
}
