/**
 * The sessions member of an agent tool context built by a test whose run must open no session
 * (`AgentToolContext.sessions` in src/lib/agent/tools.ts): a provider package's engine's grounding walk, curated
 * readings, statements and composed statements open it, so a run of such a test that calls it is a test defect and is
 * refused by name.
 */
import type { AgentEngineSessions } from "@/lib/agent/tools";

export const REFUSED_RUN_SESSIONS: AgentEngineSessions = Object.freeze({
  metadataTree: () => Promise.reject(new Error("this test's run opens no session: a test defect")),
  monitoring: () => Promise.reject(new Error("this test's run opens no session: a test defect")),
  readOnlyStatements: () => Promise.reject(new Error("this test's run opens no session: a test defect")),
  composedStatements: () => Promise.reject(new Error("this test's run opens no session: a test defect")),
});
