/**
 * The package's `agent.reading` call: the two curated readings the manifest states for kubectl
 * (`statementLanguageData.agent.readings`), `usage`, container usage against requests and limits in one namespace,
 * narrowed by a label selector where the model wrote one, and `workloads`, one namespace's workload profile.
 *
 * Each runs in the machine context (`withMachineContext` in machine-read.ts), as the legacy provider's
 * `readClusterUsage` and `readWorkloadProfile` did: refused unless the session was opened under the agent read-only
 * profile, every request masked in machine mode, and the whole reading, discovery included, bounded by the time the
 * call has left. Its answer is one of the call's closed forms: `rows`, the reading's fields as its columns and each
 * row's values in their order; `refused` with `METRICS_UNAVAILABLE`, the one refusal the usage reading states, where
 * the cluster serves no metrics.k8s.io or its backend does not answer; and `over-ceiling` where the reading holds
 * more rows than the request's `maxRows`, which is at most the readings' ceiling of 500, so no row is ever cut.
 *
 * Studio's host checks the request before the call, so a reading the manifest does not state or an input outside its
 * fields never reaches here; a caller that skipped that check is refused as the host refuses it. The byte budget is
 * the host's: it measures the rows against `maxBytes` and refuses past it in the reading's own advice.
 */
import {
  type AgentReadingAnswer,
  type AgentReadingRequest,
  CallRefusalError,
  type Column,
} from "@libredb/provider-sdk/calls";
import { type ReadingResult, readClusterUsage, readWorkloadProfile } from "./agent-readings";
import type { KubectlContext } from "./console/context";
import { type MachineOptions, type MachineSession, withMachineContext } from "./machine-read";

/** The refusal code the usage reading answers where the cluster serves no usage metrics, as the manifest states it. */
const METRICS_UNAVAILABLE = "METRICS_UNAVAILABLE";

/** The answer of a reading's rows: its fields as the columns, each row's values in the fields' order. */
function rowsAnswer(result: ReadingResult, maxRows: number): AgentReadingAnswer {
  if (result.rows.length > maxRows) return { kind: "over-ceiling" };
  const columns: Column[] = result.fields.map((name) => ({ name }));
  return { kind: "rows", columns, rows: result.rows.map((row) => result.fields.map((field) => row[field])) };
}

/** The reading `request` names, read in `context`, and answered in the call's forms. */
async function answerIn(context: KubectlContext, request: AgentReadingRequest): Promise<AgentReadingAnswer> {
  const namespace = request.input.namespace as string;
  switch (request.reading) {
    case "usage": {
      const selector = request.input.selector;
      const reading = await readClusterUsage(context, { namespace, ...(selector === undefined ? {} : { selector }) });
      if (reading.kind === "metrics-unavailable") return { kind: "refused", code: METRICS_UNAVAILABLE };
      return reading.kind === "rows" ? rowsAnswer(reading.result, request.maxRows) : reading;
    }
    case "workloads": {
      const reading = await readWorkloadProfile(context, { namespace });
      return reading.kind === "rows" ? rowsAnswer(reading.result, request.maxRows) : reading;
    }
    default:
      // Studio's host and the SDK's serve send only a reading the manifest states (`checkAgentReadingRequest`), so
      // another one is a caller that skipped that check, refused as they refuse it.
      throw new CallRefusalError([{ rule: "request-reading-not-stated", pointer: "/reading" }]);
  }
}

/**
 * One curated reading on `session`, in the machine context, with `statementTimeoutMs`, the time the call has left, as
 * its whole time, and the request's rows and bytes as the context's machine limits.
 */
export function answerKubernetesReading(
  session: MachineSession,
  request: AgentReadingRequest,
  statementTimeoutMs: number,
  options: MachineOptions,
): Promise<AgentReadingAnswer> {
  const budget = { statementTimeoutMs, maxResultRows: request.maxRows, maxResultBytes: request.maxBytes };
  return withMachineContext(session, budget, options, (context) => answerIn(context, request));
}
