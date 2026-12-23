import type { Plan } from "@libredb/provider-sdk/plan";
import type { ProviderCapabilities } from "@/lib/db/types";
import { readPlan } from "@/lib/plan/read-plan";
import { keepJsonTexts } from "@/lib/results/json-texts";
import type { AgentChartSpec, QueryResult } from "@/lib/types";

/**
 * One agent artifact, read into a surface this app already has (#329 T11).
 *
 * The panel cites results; it does not render them. What a user asks to SEE is
 * hydrated into the bottom panel's existing grid and explain view, because a run's
 * result is an ordinary result and a second grid inside the panel would be a second
 * thing to keep correct. This module is the whole translation, and it is pure so it
 * can be tested without a browser.
 *
 * Two decisions are deliberate:
 *
 *  - **The surface is chosen from what the RUN RECORDED, never from the shape of the
 *    rows.** A plan comes from a `sql.explain.*` operation and nothing else: the
 *    route `GET /api/agent/runs/[runId]/artifacts/[correlationId]` draws one only
 *    for an operation the run's ledger records as a plan, by the format the run's
 *    engine declares, so a read whose rows happen to look like a plan is still a
 *    read; and the charts surface comes from an answer the run composed as a chart,
 *    so a result nobody said to chart is shown as a table however chartable its
 *    columns look.
 *  - **An artifact the server drew no plan for falls back to the grid.** The rows are
 *    real rows either way; showing them beats an explain view with nothing in it.
 *    That happens when the run recorded no engine, when its engine declares no plan
 *    format, and when the format's reader draws nothing from what the run stored.
 *
 * Nothing here trusts the payload: it crosses HTTP, so every field is checked before
 * it is read, and an unreadable one yields null rather than a half-built view.
 */

/** What the bottom panel is given, plus the provenance the badge names. */
export interface AgentArtifactHydration {
  readonly runId: string;
  readonly correlationId: string;
  /** Registry-resolved operation id — the server's word, shown verbatim. */
  readonly operationId: string;
  /** Which existing surface renders it. */
  readonly surface: "results" | "explain" | "charts";
  readonly result: QueryResult;
  /** The plan the server drew for a plan artifact, the value the explain view draws; null for any other artifact. */
  readonly explainPlan: Plan | null;
  /**
   * The columns the masking rules leave alone in these rows, as granted to the engine the RUN read, absent where it is
   * granted none. The open connection's grant says nothing about them: another connection can be open by now.
   */
  readonly maskingExemptColumns?: ProviderCapabilities["maskingExemptColumns"];
  /**
   * How the run said to draw this result, when it said to draw one at all.
   *
   * Null for every artifact shown from anywhere but an answer, which is what keeps
   * "the surface came from the record" true: nothing here reads the rows to decide
   * that a chart would suit them. The component that draws it validates the columns
   * again before it uses them, because a spec is only as good as the result actually
   * delivered to the browser.
   */
  readonly chartSpec: AgentChartSpec | null;
  /** What the panel's bar says of where the rows come from, where the conversation showed them. */
  readonly provenance?: string;
}

function isQueryResult(value: unknown): value is QueryResult {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { rows?: unknown; fields?: unknown };
  return Array.isArray(candidate.rows) && Array.isArray(candidate.fields);
}

function isMaskingExemption(value: unknown): value is NonNullable<ProviderCapabilities["maskingExemptColumns"]> {
  if (typeof value !== "object" || value === null) return false;
  const { column, reason } = value as { column?: unknown; reason?: unknown };
  return typeof column === "string" && typeof reason === "string";
}

export function hydrateAgentArtifact(
  payload: unknown,
  /**
   * The presentation the run recorded for this artifact, when it recorded one. It
   * comes from the ledger the panel is already reading, not from this payload: the
   * decision is the run's, and the route serves rows and their provenance.
   */
  chartSpec?: AgentChartSpec,
): AgentArtifactHydration | null {
  if (typeof payload !== "object" || payload === null) return null;
  const {
    runId,
    correlationId,
    operationId,
    result: answered,
    plan,
    maskingExemptColumns,
  } = payload as Record<string, unknown>;
  if (typeof runId !== "string" || typeof correlationId !== "string" || typeof operationId !== "string") return null;
  if (!isQueryResult(answered)) return null;
  if (maskingExemptColumns !== undefined && !isMaskingExemption(maskingExemptColumns)) return null;
  const result = keepJsonTexts(answered);
  const read = {
    runId,
    correlationId,
    operationId,
    result,
    ...(maskingExemptColumns !== undefined && { maskingExemptColumns }),
  };

  // The recorded presentation wins: an answer composed as a chart is a chart of its
  // rows, and there is no plan to render beside it.
  if (chartSpec !== undefined) {
    return { ...read, surface: "charts", explainPlan: null, chartSpec };
  }

  // The plan the server drew, read by the reader the panel draws through: a value that is no plan would leave the
  // explain view empty, so the artifact goes there exactly when it carries a plan.
  const drawn = readPlan(plan);

  return {
    ...read,
    surface: drawn === null ? "results" : "explain",
    explainPlan: drawn,
    chartSpec: null,
  };
}
