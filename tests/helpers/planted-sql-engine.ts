/**
 * One planted SQL package engine beside the bundled ones, as the server composes its record and the browser reads its
 * catalog entry: its manifest the SDK's minimal manifest changed by `edit`, and, where `reviewed`, a register row that
 * names the digest of the grammar it then declares, so its entry serves its declared SQL text
 * (docs/providers/CONTRACT.md, clause C-116). The browser's copy of the catalog is the composed catalog's canonical text
 * parsed back, as `fetch` hands the page the body of GET /api/engines, and `capabilities` is what provider-meta answers
 * for the engine (`composedCapabilities`).
 *
 * The engine's id, its package's name and version and its digest are generated at run time; no engine id, driver or
 * dialect name of Studio's is written here.
 */
import { randomUUID } from "node:crypto";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { parseGrantRegister, type RegisterRow } from "@libredb/grant-register";
import type { ClientCatalog, ClientEngine } from "@/lib/catalog/client-catalog";
import { clientCatalogOf } from "@/lib/catalog/client-catalog-of";
import { canonicalJsonText } from "@/lib/db/canonical-json";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import type { EngineRecord, ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import type { ProviderCapabilities } from "@/lib/db/types";
import { agentRailOfRecords } from "./bundled-agent-registry";
import { composedCapabilities, plantedEngineId } from "./generator-engine";
import {
  admittedFor,
  admittedManifest,
  type EditableEngine,
  type EditableManifest,
  generatedDigest,
  packageRow,
  withSqlWritingFacts,
} from "./package-catalog";

/**
 * An engine's SQL writing, the SQL writing facts fixture's record stated in place of the standard word, changed in
 * Studio's shared names at each slot a browser writer reads, so that it differs
 * from Studio's no-connection writing at each: an `N'...'` literal, a backticked name and a `?` bind prove a writer
 * read the engine's entry, and neither the no-connection writing nor another engine's.
 */
export function withPlantedSqlWriting(engine: EditableEngine): void {
  const writing = withSqlWritingFacts(engine);
  writing.escapeLiteral = "literalUnicode";
  writing.unescapeLiteral = "unquoteUnicode";
  writing.quoteIdentifier = "identifierBacktickDoubled";
  writing.placeholder = "placeholderQuestion";
}

/**
 * An engine's SQL text written with backticks, in Studio's shared names: a name quoted in backticks with a backtick
 * doubled, a literal whose quote is doubled and whose backslash is escaped, `?` binds, and the shared generator forms
 * over backtick quoting with a `LIMIT` row bound. No engine Studio bundles writes this, so a core test of a writer over
 * it plants it.
 */
export function withBacktickSqlWriting(engine: EditableEngine): void {
  const writing = withSqlWritingFacts(engine);
  writing.escapeLiteral = "literalDoubleAndBackslash";
  writing.unescapeLiteral = "unquoteDoubleAndBackslash";
  writing.quoteIdentifier = "identifierBacktickDoubled";
  writing.placeholder = "placeholderQuestion";
  (engine as Record<string, unknown>).sqlStatements = {
    identifierQuoting: "backtick",
    terminator: "semicolon",
    previewTimeWindow: null,
    selectRowBound: "limit",
    constantPredicate: true,
    multiRowInsert: true,
    countExpression: "COUNT(*)",
    requestFunctions: null,
  };
}

/**
 * How the planted engine is built: whether a register row reviews its grammar, how its manifest's engine differs, and
 * how its whole manifest differs (its package's calls among them).
 */
export interface PlantedSqlEngineOptions {
  readonly reviewed?: boolean;
  readonly edit?: (engine: EditableEngine) => void;
  readonly editManifest?: (manifest: EditableManifest) => void;
  /** The execute request fields its package's execute honours; none when left out. */
  readonly honours?: readonly string[];
  /** The planted engine's function table, by the names its manifest states; absent, it exports none. */
  readonly functions?: Readonly<Record<string, ProviderFunction>>;
}

/** The planted engine: the server's catalog and record of it, the browser's catalog and entry, and its capabilities. */
export interface PlantedSqlEngine {
  readonly server: ServerCatalog;
  readonly catalog: ClientCatalog;
  readonly record: EngineRecord;
  readonly engine: ClientEngine;
  readonly capabilities: ProviderCapabilities;
}

/** The planted SQL package engine `options` describe, beside the bundled engines. */
export function plantedSqlEngine({
  reviewed = true,
  edit,
  editManifest,
  honours = [],
  functions,
}: PlantedSqlEngineOptions = {}): PlantedSqlEngine {
  const id = plantedEngineId();
  const manifest = admittedManifest(id, edit, honours, editManifest);
  const pkg = admittedFor(`acme-sql-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
    ...(functions === undefined ? {} : { functions: { [id]: functions } }),
  });
  const sqlText = manifest.engines[0]?.sqlText;
  const rows: RegisterRow[] = [];
  if (reviewed) {
    if (sqlText === null || sqlText === undefined) throw new Error("a reviewed planted engine must state SQL text");
    rows.push(packageRow(pkg, id, { grammarSha256: grammarSha256(sqlText.grammar) }));
  }
  const server = composeServerCatalog([pkg], [], parseGrantRegister(rows, []));
  const catalog: ClientCatalog = JSON.parse(
    canonicalJsonText(
      clientCatalogOf(server.engines, server.unavailable, agentRailOfRecords(server.engines)),
      "planted SQL engine catalog",
    ),
  );
  const record = server.engines.get(id);
  const engine = catalog.engines.find((candidate) => candidate.id === id);
  if (record === undefined || engine === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return { server, catalog, record, engine, capabilities: composedCapabilities(record) };
}
