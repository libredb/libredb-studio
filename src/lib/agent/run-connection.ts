/**
 * The connection a run reads and whether its engine still serves it, for everything that goes back to a run's database:
 * a drive, the hand-over's replay and the reading of a result again.
 *
 * Always from the id on the run's own ledger, never from a request, so nobody can keep a run's id and point it at
 * another server.
 */
import type { UserPayload } from "@/lib/auth";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { catalogServerLevel, catalogSessionConnection, runCatalogUnresolvedSentence } from "@/lib/db/catalog-scope";
import { StudioProfileRefusal } from "@/lib/db/errors";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { languageNoLongerGrantedSentence, workflowAvailability } from "./agent-manifest";
import { statementFamilyOf } from "./languages/client";
import { servedAvailabilityTables } from "./languages/server";
import { startRefusalSentence } from "./posture";
import { AGENT_WORKFLOW_SENDS_STATEMENTS, type AgentRunRecord } from "./types";

/**
 * The connection `run` recorded, resolved as `identity`, and its engine's record.
 *
 * On a server-level connection a run reads the one database it opened on (#1530). A session in that database IS the
 * connection naming it (`catalogSessionConnection`). Where the connection no longer serves catalog sessions (its record
 * no longer grants the server level, or it now names a database) there is no such session, so it no longer resolves.
 *
 * @throws SeedConnectionError when `identity` does not reach the connection, or as said above.
 */
export async function connectionOfRun(
  run: Pick<AgentRunRecord, "connectionId" | "catalog">,
  identity: Pick<UserPayload, "role" | "username" | "idpSubject" | "idpIssuer">,
): Promise<{ readonly connection: EngineConnection; readonly engine: EngineRecord }> {
  const { connectionId, catalog } = run;
  const { connection, engine } = await resolveServedConnection({ connectionId }, identity);
  if (catalog === undefined) return { connection, engine };
  const level = catalogServerLevel(engine, connection);
  if (level === null) {
    throw new SeedConnectionError(runCatalogUnresolvedSentence(catalog, connectionId, engine), 409);
  }
  return { connection: catalogSessionConnection(level, connection, catalog), engine };
}

/**
 * Refuses an agent-mode run whose workflow sends statements where the engine no longer takes them, by the start route's
 * availability over the record as the installed catalog serves it now: a package's grants and offers can change after
 * the run was opened (its package removed, its row changed). A closed answer is refused in the start route's sentence.
 * An open one in a language other than the one the run was recorded in (absent reads as sql) is refused by name, since
 * the run's statements are written in that language and the package now speaks another.
 *
 * @throws StudioProfileRefusal
 */
export function assertRunStatementsServed(
  run: Pick<AgentRunRecord, "mode" | "workflowType" | "statementLanguage">,
  engine: EngineRecord,
): void {
  if (run.mode !== "agent" || !AGENT_WORKFLOW_SENDS_STATEMENTS[run.workflowType]) return;
  const availability = workflowAvailability("agent", run.workflowType, engine, servedAvailabilityTables());
  if (!availability.open) {
    throw new StudioProfileRefusal(
      startRefusalSentence(availability, engine, servedClientCatalog().catalog),
      availability.cause === "not-reviewed" ? "PROFILE_ENGINE_NOT_REVIEWED" : "PROFILE_UNSUPPORTED_BY_PROVIDER",
    );
  }
  const recorded = statementFamilyOf(run.statementLanguage);
  if (availability.statementLanguage === recorded) return;
  throw new StudioProfileRefusal(
    // Non-null: an open answer holds a null language only in plan mode and the operations workflow, neither of which
    // reaches this line (`AgentWorkflowAvailability`).
    languageNoLongerGrantedSentence(engine.displayName, recorded, availability.statementLanguage!),
    "PROFILE_UNSUPPORTED_BY_PROVIDER",
  );
}
