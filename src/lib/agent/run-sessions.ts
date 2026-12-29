import { readOnlyMetadataSession, readOnlyStatementSession } from "@/lib/api/editor-provider";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import { refuseSwitchedOff } from "./switches";
import type { AgentEngineSessions } from "./tools";

/**
 * The sessions a run's tools open, as `role`: the package's read-only metadata session under the read-only policy that
 * does not send the model's statements, one entry for its three targets (the grounding walk of a run that sends no
 * statement, the curated readings and the composed statistics statements), and the package's read-only statement
 * session, for the grounding walk of a statement-sending run and its statements. Each opens for `connection`, which
 * names the run's database where the run was recorded with one. None is opened once an administrator has switched the
 * agent, or AI on such a connection, off.
 */
export function runSessions(role: string, connection: EngineConnection, engine: EngineRecord): AgentEngineSessions {
  const metadata = async () => {
    await refuseSwitchedOff(connection.id);
    return readOnlyMetadataSession({ role }, connection, engine);
  };
  return {
    metadataTree: async () => (await metadata()).tree,
    monitoring: async () => (await metadata()).monitoring,
    readOnlyStatements: async () => {
      await refuseSwitchedOff(connection.id);
      return readOnlyStatementSession({ role }, connection, engine);
    },
    composedStatements: async () => (await metadata()).composed,
  };
}
