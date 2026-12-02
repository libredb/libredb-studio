/**
 * Planted package engines for the browser's confirmation gate, as the server composes their records and the browser
 * reads their catalog entries: each read by the server through `readingOfRecord` and by the browser through its entry,
 * so a test compares the two verdicts statement by statement.
 *
 * - `language`: an engine stating no SQL text and the statement language data `ACME_LANGUAGE_DATA` (no operation, a
 *   reader whose answer decides alone, no safety analysis, a 4,096-byte bound), whose register row reviews that data
 *   and grants its language, decides-alone and text-not-SQL.
 * - `languageNoRow`: the same engine with no register row.
 * - `sql`: an engine stating the minimal manifest's SQL text, with no register row.
 * - `sqlReviewed`: the same SQL text declaring the exempt form `SQL_REVIEWED_EXEMPT_FORM`, whose register row reviews
 *   its grammar (`grammarSha256` of the declared grammar) and grants that form.
 * - `sqlLoose`: the same SQL text declaring that its text is not SQL, with no register row, so the claim is never
 *   granted.
 * - `languageSql`: the minimal manifest's SQL text declaring that its text is not SQL, beside a copy of
 *   `ACME_LANGUAGE_DATA` under a name of its own (`LANGUAGE_SQL_NAME`), whose register row reviews both its grammar and
 *   that data and grants its language, decides-alone and text-not-SQL: the shape of every engine a package serves today.
 *
 * The browser's copy of the catalog serves the declared SQL text of `sqlReviewed` and `languageSql`, whose rows review
 * their grammars, and none of the others' (docs/providers/CONTRACT.md, clause C-116).
 *
 * Package names, versions and digests carry markers generated at run time; the ids are neutral fixture ids that name no
 * engine, driver or language of Studio's.
 */
import { randomUUID } from "node:crypto";
import { parseGrantRegister, type RegisterRow } from "@libredb/grant-register";
import type { GrammarFacts, ProviderManifest } from "@libredb/provider-sdk/manifest";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import type { EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { LEGACY_ENGINE_IDS } from "@/lib/provider-host/legacy-adapter/identity";
import { agentRailOfRecords } from "./bundled-agent-registry";
import {
  admittedFor,
  ACME_LANGUAGE_DATA,
  admittedManifest,
  declaredLanguageSha256,
  type EditableEngine,
  generatedDigest,
  packageRow,
  withStatementLanguageData,
} from "./package-catalog";

/** The planted engines' ids, by their role. */
export const PLANTED_GATE_IDS = Object.freeze({
  language: "acmegatelang",
  languageNoRow: "acmegatelangnorow",
  sql: "acmegatesql",
  sqlReviewed: "acmegatesqlreviewed",
  sqlLoose: "acmegatesqlloose",
  languageSql: "acmegatelangsql",
});

/** The statement language the `languageSql` engine declares and its register row grants. */
export const LANGUAGE_SQL_NAME = "acmeqlsql";

/** The exempt form the `sqlReviewed` engine declares and its register row grants. */
export const SQL_REVIEWED_EXEMPT_FORM: readonly string[] = Object.freeze(["ALTER", "SESSION", "SET"]);

/** A planted engine's role. */
export type PlantedGateRole = keyof typeof PLANTED_GATE_IDS;

/** The planted catalog: the server's composition, the browser's copy of its client catalog, and both by role. */
export interface PlantedGateCatalog {
  readonly server: ServerCatalog;
  readonly client: ClientCatalog;
  /** The server's record of the planted engine of `role`. */
  record(role: PlantedGateRole): EngineRecord;
  /** The browser's entry of the planted engine of `role`. */
  entry(role: PlantedGateRole): ClientEngine;
}

/** The planted engine stating no SQL text and the fixture's statement language data. */
function languageManifest(id: string): ProviderManifest {
  return admittedManifest(id, (engine: EditableEngine) => {
    const members = engine as Record<string, unknown>;
    members.sqlText = null;
    members.sqlWriting = null;
    members.migrationDdl = null;
    withStatementLanguageData(engine);
  });
}

/** An admitted package serving `manifest`, named and versioned with a marker generated at run time. */
function marked(manifest: ProviderManifest): AdmittedForCatalog {
  return admittedFor(`acme-gate-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
  });
}

/** The SQL grammar `manifest`'s first engine declares. */
function declaredGrammar(manifest: ProviderManifest): GrammarFacts {
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the fixture manifest states no SQL text");
  return sqlText.grammar;
}

/** The planted catalog: the bundled engines and the six planted ones, each as its role says. */
export function plantedGateCatalog(): PlantedGateCatalog {
  const ids = PLANTED_GATE_IDS;
  const language = marked(languageManifest(ids.language));
  const languageNoRow = marked(languageManifest(ids.languageNoRow));
  const sql = marked(admittedManifest(ids.sql));
  const sqlReviewedManifest = admittedManifest(ids.sqlReviewed, (engine) => {
    const sqlText = engine.sqlText as Record<string, Record<string, unknown>>;
    (sqlText.grammar as Record<string, unknown>).confirmExemptForms = [[...SQL_REVIEWED_EXEMPT_FORM]];
  });
  const sqlReviewed = marked(sqlReviewedManifest);
  const sqlLoose = marked(
    admittedManifest(ids.sqlLoose, (engine) => {
      (engine.sqlText as Record<string, unknown>).readsSqlText = false;
    }),
  );
  const languageSqlManifest = admittedManifest(ids.languageSql, (engine) => {
    (engine.sqlText as Record<string, unknown>).readsSqlText = false;
    withStatementLanguageData(engine, { ...ACME_LANGUAGE_DATA, name: LANGUAGE_SQL_NAME });
  });
  const languageSql = marked(languageSqlManifest);
  const rows: RegisterRow[] = [
    packageRow(language, ids.language, {
      statementLanguage: "acmeql",
      languageSha256: declaredLanguageSha256(language.manifest),
      decidesAlone: true,
      readsSqlText: false,
    }),
    packageRow(sqlReviewed, ids.sqlReviewed, {
      grammarSha256: grammarSha256(declaredGrammar(sqlReviewedManifest)),
      confirmExemptForms: Object.freeze([SQL_REVIEWED_EXEMPT_FORM]),
    }),
    packageRow(languageSql, ids.languageSql, {
      grammarSha256: grammarSha256(declaredGrammar(languageSqlManifest)),
      statementLanguage: LANGUAGE_SQL_NAME,
      languageSha256: declaredLanguageSha256(languageSqlManifest),
      decidesAlone: true,
      readsSqlText: false,
    }),
  ];
  const server = composeServerCatalog(
    [language, languageNoRow, sql, sqlReviewed, sqlLoose, languageSql],
    [],
    parseGrantRegister(rows, LEGACY_ENGINE_IDS),
  );
  const client: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted gate catalog",
    ),
  );
  return {
    server,
    client,
    record(role) {
      const record = server.engines.get(ids[role]);
      if (record === undefined) throw new Error(`the planted catalog serves no ${ids[role]}`);
      return record;
    },
    entry(role) {
      const entry = client.engines.find(({ id }) => id === ids[role]);
      if (entry === undefined) throw new Error(`the planted client catalog serves no ${ids[role]}`);
      return entry;
    },
  };
}
