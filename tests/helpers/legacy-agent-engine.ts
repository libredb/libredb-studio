/**
 * The tests' availability engine of a legacy type: what `workflowAvailability`, `openWorkflows` and the language drives
 * read of an engine (`AgentEngine` in src/lib/agent/agent-manifest.ts), for a legacy engine Studio ships.
 *
 * Studio's source reads no engine this way: the server hands the connection's engine record (`servedEngineRecord`)
 * and the browser reads the engine's entry in its engine catalog (`requireEngine` in src/lib/catalog/client-catalog.ts).
 * A test that wants the agent grants of a shipped engine without composing a catalog reads them here.
 */
import type { AgentEngine } from "@/lib/agent/agent-manifest";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { assertDatabaseType } from "@/lib/db/type-id";
import type { DatabaseType } from "@/lib/types";

/**
 * What every legacy engine's record offers of what availability reads: a read-only statement session, through the
 * execution-profile acquisition of its provider.
 */
const LEGACY_AGENT_OFFERS: AgentEngine["offers"] = Object.freeze({ readOnlyStatements: true });

/**
 * Legacy engine `type` as availability reads it: its id, the legacy grants its legacy record holds
 * (`legacyEngineGrants`), the very object, and the read-only statement session every legacy record offers. A value
 * that is not a type id is refused by name first (FND-1), so no grant answers for it.
 *
 * @throws {UnknownProviderError} When `type` is absent, not text, or names no provider.
 */
export function legacyAgentEngine(type: DatabaseType): AgentEngine {
  assertDatabaseType(type);
  return Object.freeze({ id: type, grants: legacyEngineGrants(type), offers: LEGACY_AGENT_OFFERS });
}
