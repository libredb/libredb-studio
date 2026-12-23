import { readOnlyMetadataSession, readOnlyStatementSession } from "@/lib/api/editor-provider";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import type { AgentEngineSessions } from "./tools";

/**
 * The sessions a run's tools open, as `role`: the package's read-only metadata session under the read-only policy that
 * does not send the model's statements, one entry for its three targets (the grounding walk of a run that sends no
 * statement, the curated readings and the composed statistics statements), and the package's read-only statement
 * session, for the grounding walk of a statement-sending run and its statements. Each opens for `connection`, which
 * names the run's database where the run was recorded with one.
 */
export function runSessions(role: string, connection: EngineConnection, engine: EngineRecord): AgentEngineSessions {
  const metadata = () => readOnlyMetadataSession({ role }, connection, engine);
  return {
    metadataTree: async () => (await metadata()).tree,
    monitoring: async () => (await metadata()).monitoring,
    readOnlyStatements: () => readOnlyStatementSession({ role }, connection, engine),
    composedStatements: async () => (await metadata()).composed,
  };
}
