/**
 * The grammar the package declares, its manifest's grammar facts compiled by the SDK's `grammarFromFacts`: the grammar
 * Studio's own SQL readers read Snowflake's statements with, so the statements module reads a statement's operative
 * keyword, its spans and its words as they do.
 *
 * Snowflake's compiler evaluates a `SYSTEM$` function while it explains a statement (SF-001), so the package's plan
 * statement function (./plan) declines whatever the confirmation forms the manifest states find in it.
 *
 * A lone `OFFSET NULL` is a statement's own bound, and Snowflake takes no `LIMIT` after an `OFFSET` (SF-021); a bound
 * written where the grammar does not take it answers `syntax error line 1 at position 35 unexpected '501'.`.
 */
import type { GrammarFacts } from "@libredb/provider-sdk/manifest";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifest from "../libredb-provider.json" with { type: "json" };

export const SNOWFLAKE_GRAMMAR: SqlGrammar = grammarFromFacts(
  manifest.engines[0].sqlText.grammar as unknown as GrammarFacts,
);
