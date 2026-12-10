/**
 * The package's `agent.reading` call: the two curated readings the manifest states for mongo
 * (`statementLanguageData.agent.readings`), `plan`, the plan the engine would choose for one read command, and
 * `profile`, one collection's counts.
 *
 * `plan` is the legacy mongo agent leg's `inspect_plan` (`mongoInspectPlanTool` in src/lib/agent/languages/mongo/tools.ts
 * at 99045ca7a): the command, the reading's request field, which Studio admitted by the language's request form and
 * this package's request reader before the call, is wrapped in the explain command at queryPlanner verbosity through
 * the agent's bounded read (`queryReadOnly` in its estimate mode), which reads the command again with the same reader,
 * so a command that reached here any other way meets the same refusal. The engine answers with its plan and none of
 * the command's documents. `profile` is that leg's `profile_table` over one collection (`profile.ts`), read by
 * `profileCollectionReadOnly`.
 *
 * Its answer is one of the call's closed forms: `rows`, the reading's columns and each row's values in their order,
 * or `over-ceiling` where the reading holds more rows than the request's `maxRows`, so no row is ever cut. Neither
 * reading states a refusal: a failure of the read is raised as the package's error, as the console's is. The byte
 * budget is the host's, which measures the rows against `maxBytes`, and the read itself is bounded by it too.
 *
 * Studio's host checks the request before the call, so a reading the manifest does not state or an input outside its
 * fields never reaches here; a caller that skipped that check is refused as the host refuses it.
 */
import { type AgentReadingAnswer, type AgentReadingRequest, CallRefusalError } from "@libredb/provider-sdk/calls";
import type { MongoDBSession, QueryResult } from "./session";

/** The answer of a read's rows: its fields as the columns, each row's values in the fields' order. */
function rowsAnswer(result: QueryResult, maxRows: number): AgentReadingAnswer {
  if (result.rows.length > maxRows) return { kind: "over-ceiling" };
  return {
    kind: "rows",
    columns: result.fields.map((name) => ({ name })),
    rows: result.rows.map((row) => result.fields.map((field) => row[field] ?? null)),
  };
}

/**
 * One curated reading on `session`, the engine's read-only statement session, with `statementTimeoutMs`, the time the
 * call has left, as its whole time, and the request's rows and bytes as the read's budget.
 */
export async function answerMongoReading(
  session: MongoDBSession,
  request: AgentReadingRequest,
  statementTimeoutMs: number,
): Promise<AgentReadingAnswer> {
  const budget = { statementTimeoutMs, maxResultRows: request.maxRows, maxResultBytes: request.maxBytes };
  switch (request.reading) {
    case "plan":
      return rowsAnswer(
        await session.queryReadOnly(request.input.command as string, budget, "estimate-plan"),
        request.maxRows,
      );
    case "profile":
      return rowsAnswer(
        await session.profileCollectionReadOnly(request.input.collection as string, budget),
        request.maxRows,
      );
    default:
      // Studio's host and the SDK's serve send only a reading the manifest states (`checkAgentReadingRequest`), so
      // another one is a caller that skipped that check, refused as they refuse it.
      throw new CallRefusalError([{ rule: "request-reading-not-stated", pointer: "/reading" }]);
  }
}
