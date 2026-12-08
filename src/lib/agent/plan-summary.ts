/**
 * How an engine reaches the rows, read from an ESTIMATING plan (#330 T3).
 *
 * The query-optimization template's whole claim is that one statement reaches its
 * rows differently from another, so something has to say what "differently" means
 * without being either engine's dialect. This is that something: a small structural
 * reading, derived on the SERVER from a plan the run actually asked for, rather
 * than a description the model supplies about its own work.
 *
 * Three rules, each of which rules something out:
 *
 *  - **No engine text crosses into the summary.** A plan names tables and indexes,
 *    and those names are written by whoever can write to the database — untrusted
 *    input, exactly like a row value (`untrusted-content.ts`). So the summary is
 *    structural, and the statement the model wrote is what names the objects. It
 *    already knows what it asked about.
 *  - **Nothing is invented for an engine that does not report it.** An uncosted
 *    plan carries no cost and no row estimate at all, so both are absent here. A zero would read as "free"; a guess
 *    would read as a measurement.
 *  - **An unverified dialect is `unknown`, not read by another engine's rule.**
 *    A plan is read only by the reading `agentPlanReading` resolves: a format Studio
 *    holds an explain strategy for by that strategy's `agentReading`
 *    (`src/lib/explain/<format>.ts`), which it carries once its reader has been
 *    verified against that engine's grammar, and any other format by the plan reading
 *    the engine's agent overlay declares (`planReading`), on a connection that states
 *    the engine's declared explain format only. Applying one format's rule to another
 *    engine's grammar, or an overlay's to a format its engine does not declare, would be
 *    a claim about a plan nobody has looked at, and the same fail-closed argument
 *    `composed-sql.ts` makes for refusing to compose one.
 *
 * These are ESTIMATES throughout, and that is not a limitation to be worked around:
 * the executing form of EXPLAIN runs the statement, so it is default-denied
 * (`sqlExplainAnalyzeDescriptor`) and no tool reaches it. Whatever renders a
 * comparison owes the reader that sentence.
 */

import { recordExplainSupport } from "@/lib/db/client-capabilities";
import { servedEngineRecord } from "@/lib/db/server-catalog";
import { getExplainStrategy } from "@/lib/explain";
import type { AgentPlanSummary } from "@libredb/provider-sdk/agent";
import type { AgentPlanReading } from "./languages/pack";
import { engineServerDialect } from "./package-dialect";

export type { AgentPlanAccess, AgentPlanSummary } from "@libredb/provider-sdk/agent";

/**
 * The reading a run on engine `engineId`, whose connection states the explain format `format`, weighs its estimating
 * plans by. Server only.
 *
 * - `"unverified"` where the connection states no explain format, whatever the engine's overlay declares: a record that
 *   withholds the plan has no plan to read.
 * - For a format Studio holds an explain strategy for, that strategy's `agentReading`, or `"unverified"` where it
 *   carries none, a text plan among them; the engine's record is not read.
 * - For any other format, `"unverified"` where it is not the explain format the engine's record supports
 *   (`recordExplainSupport`): an alternative of the declared format a session measured, and any format of a record
 *   that withholds its plan. The overlay's plan estimate is written in the declared format's grammar, and a session
 *   states an alternative only where its server refused that grammar, so the overlay's reading was never verified
 *   against the alternative's plan.
 * - On the format the engine's record supports, the plan reading the engine's agent overlay declares, composed in its
 *   dialect (`engineServerDialect`), which is `"unverified"` where it declares none.
 *
 * So this seam names no format and no engine.
 *
 * @throws {UnknownProviderError | ProviderUnavailableError} For a format Studio holds no strategy for, on an id the
 *   server's engine catalog serves no record of, as `servedEngineRecord` refuses it.
 */
export function agentPlanReading(engineId: string, format: string | undefined): AgentPlanReading | "unverified" {
  if (format === undefined) return "unverified";
  const strategy = getExplainStrategy(format);
  if (strategy !== null) return strategy.agentReading ?? "unverified";
  if (format !== recordExplainSupport(servedEngineRecord(engineId)).explainFormat) return "unverified";
  return engineServerDialect(engineId).planReading;
}

/**
 * Reads an estimating plan into the small structural summary a before/after
 * comparison is made of, by `reading`, the one `agentPlanReading` resolved. The rows
 * are an unchecked cast upstream, so anything an engine or a driver produced has to
 * arrive somewhere: a strategy's reading never throws, and a package's summary that
 * fails answers `unknown` (`readPackagePlanSummary`).
 *
 * An unverified reading is `{ access: "unknown" }`: a plan nobody verified a reader
 * for carries no field this layer can read, and the fail-closed answer is the honest
 * one rather than a guess.
 */
export function summarisePlan(
  reading: AgentPlanReading | "unverified",
  rows: readonly Record<string, unknown>[],
): AgentPlanSummary {
  return reading === "unverified" ? { access: "unknown" } : reading.summarise(rows);
}
