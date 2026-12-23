import { NextResponse } from "next/server";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { readsStatement, readStatementAgain } from "@/lib/agent/read-again";
import { runActorOf } from "@/lib/agent/run-actor";
import { assertRunStatementsServed, connectionOfRun } from "@/lib/agent/run-connection";
import { accessAgentRun } from "@/lib/api/agent-run-access";
import { agentResultRows } from "@/lib/api/agent-result-rows";
import { createErrorResponse } from "@/lib/api/errors";
import { StudioProfileRefusal } from "@/lib/db/errors";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";

/**
 * Reads the rows of an earlier answer again (#3890).
 *
 * A run's rows are held in memory for an hour. After that the statement is still on its ledger, and this route runs
 * that statement and nothing else: a body is not read. It runs as a statement of a run does (`readStatementAgain`).
 *
 * The run is held to the person by `accessAgentRun`. The connection is opened as that person is signed in NOW, not as
 * the run recorded them, because this is a new reading of a database: who may not open the connection any more gets
 * the answer of one that was never theirs. The statement was written for the database the run read, so a connection
 * that points at another one is refused, an operator's as well as a person's own.
 */

const ROUTE = "POST /api/agent/runs/[runId]/results/[resultId]/read";

type ReadParams = { params: Promise<{ runId: string; resultId: string }> };

const refused = (error: string, reason: string, status = 409) => NextResponse.json({ error, reason }, { status });

export async function POST(req: Request, context?: ReadParams) {
  // Read defensively, so that a caller without a session is answered 401 whatever else the request lacks.
  const { runId, resultId } = (await context?.params) ?? { runId: "", resultId: "" };
  const access = await accessAgentRun({ route: ROUTE, bucket: "query", request: req, runId });
  if ("response" in access) return access.response;

  const { record } = access.report;
  const found = await access.service.findResult(record, resultId);
  // A result of an earlier question has its own run, whose id its answer carries.
  if (found === null || found.runId !== runId) {
    return NextResponse.json({ error: "No such result" }, { status: 404 });
  }
  const { artifact, statement } = found;
  if (statement === undefined || !readsStatement(record, artifact.operationId)) {
    return refused(
      "This result was not read by a statement of the answer, so there is none to run again. Ask the question again for new values.",
      "no-statement",
    );
  }

  // Absent until the connection is known, and nothing a provider said can be answered before that.
  let scrub: ProviderTextScrub | undefined;
  try {
    const { connection, engine } = await connectionOfRun(record, access.session);
    if (connectionIdentity(connection, engine.connection.agentIdentityFields) !== record.connectionIdentity) {
      return refused(
        "This connection no longer points at the database this answer was read from, so its rows are not read again. Ask the question again to read from the database as it is now.",
        "connection-changed",
      );
    }
    try {
      assertRunStatementsServed(record, engine);
    } catch (error) {
      // Its sentence is about starting a run, which is not what was asked here.
      if (!(error instanceof StudioProfileRefusal)) throw error;
      return refused("Agent mode may not read this database any more, so the rows are not read again.", "not-allowed");
    }

    // From here a provider is asked, so its text passes core's scrub of the connection's credential first.
    scrub = connectionTextScrub(connection, undefined, "any");
    const readAtMs = Date.now();
    const read = await readStatementAgain(record, statement, {
      actor: runActorOf(access.session),
      connection,
      engine,
    });
    if (read.kind === "not-read") {
      const { outcome } = read;
      // The database's words, already scrubbed where the failure was answered.
      return outcome.kind === "refused" && outcome.refusal.class === "database-error"
        ? refused(outcome.refusal.message, "statement-failed", 400)
        : refused("Studio's rules for reading do not allow this statement any more, so it was not run.", "not-allowed");
    }
    return NextResponse.json({
      runId,
      resultId: found.resultId,
      ...(record.catalog === undefined ? {} : { catalog: record.catalog }),
      statement,
      operationId: artifact.operationId,
      readAtMs,
      ...agentResultRows(record.engine, read.result),
    });
  } catch (error) {
    return createErrorResponse(error, { route: ROUTE, scrub });
  }
}
