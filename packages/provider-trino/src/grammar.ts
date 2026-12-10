/**
 * The SQL grammar the package declares, its manifest's grammar facts (`sqlText.grammar`) compiled by the SDK's
 * `grammarFromFacts`: the grammar Studio's own SQL readers read Trino's statements with, so the package reads a
 * statement where Studio reads it. The transport reads it to find the terminator it drops (`http-transport.ts`), and
 * the agent fence to bound the one statement it admits (`agent-boundary.ts`).
 */
import type { GrammarFacts } from "@libredb/provider-sdk/manifest";
import { grammarFromFacts, type SqlGrammar } from "@libredb/provider-sdk/sql";
import manifest from "../libredb-provider.json" with { type: "json" };

/** Trino's grammar: a `#` and a `//` are code, a double-quoted run is a name. */
export const TRINO_SQL_GRAMMAR: SqlGrammar = grammarFromFacts(
  manifest.engines[0].sqlText.grammar as unknown as GrammarFacts,
);
