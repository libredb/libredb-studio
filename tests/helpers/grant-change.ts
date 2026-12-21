// Types only, imported by Studio's own tests and by the VS Code extension's tests, so it reads no Bun global.
import type { EngineGrants, ReviewedGrammarGrant } from "@/lib/db/claim-grants";

/**
 * A change to an engine record's grants: any members but the reviewed grammar's, and those two together or not at all,
 * as the grant reader answers them (`ReviewedGrammarGrant` in src/lib/db/claim-grants.ts).
 */
export type GrantChange =
  | Partial<Omit<EngineGrants, keyof ReviewedGrammarGrant>>
  | (Partial<Omit<EngineGrants, keyof ReviewedGrammarGrant>> & ReviewedGrammarGrant);
