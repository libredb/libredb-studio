/**
 * What the run loop executes for MongoDB (#1821), its pack's execution facet, which `bun run engines:generate` lists in
 * the generated execution facets index: the arms of its tools (`./tools.ts`). Execution tier, above `tools.ts`.
 */
import { catalogSelectorSchema } from "../../tool-contracts";
import type { AgentLanguageExecutionPack } from "../pack";
import { mongoPlanCommandSchema, mongoProfileSelectorSchema } from "./definitions";
import { mongoInspectPlanTool, mongoInspectSchemaTool, planMongoProfile, runMongoProfile } from "./tools";

export const MONGO_EXECUTION = Object.freeze({
  arms: Object.freeze({
    inspect_schema: Object.freeze({ inputSchema: catalogSelectorSchema, run: mongoInspectSchemaTool }),
    inspect_plan: Object.freeze({ inputSchema: mongoPlanCommandSchema, run: mongoInspectPlanTool }),
    profile_table: Object.freeze({
      inputSchema: mongoProfileSelectorSchema,
      plan: planMongoProfile,
      run: runMongoProfile,
    }),
  }),
  evidenceTools: Object.freeze({}),
} satisfies AgentLanguageExecutionPack);
