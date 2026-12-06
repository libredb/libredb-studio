/**
 * The package's manifest, libredb-provider.json: Elasticsearch's and OpenSearch's declarations, their object model,
 * grants and presentation, and the calls the package's record serves, read as the SDK's validator reads it and held
 * to the legacy declarations and register rows it was composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (fd6431523), as Studio
 * held them: `legacy-declaration-<engine>.json` is src/lib/db/engine-declarations/<engine>.json, and
 * `legacy-register-rows.json` is the two engines' rows of packages/grant-register/src/register.json, Elasticsearch's
 * first. The object model, the schema refresh pattern, the statement facts and the labels are the legacy providers'
 * `getCapabilities()` and `getLabels()` at that tree (src/lib/db/providers/sql/search/index.ts, one class for both
 * products and a product table of their differences), the read query forms the two rows of
 * src/lib/sql/read-query-forms.ts, and the icons and colours Studio's `ElasticsearchIcon` and `OpenSearchIcon`
 * (src/components/icons/db-icons.tsx) and `DB_UI_CONFIG` rows (src/lib/db-ui-config.ts). The package imports nothing
 * of Studio's core, so the move's every difference is stated here against those copies and literals.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyElasticsearch from "../fixtures/legacy-declaration-elasticsearch.json" with { type: "json" };
import legacyOpenSearch from "../fixtures/legacy-declaration-opensearch.json" with { type: "json" };
import legacyRows from "../fixtures/legacy-register-rows.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
type Engine = ProviderManifest["engines"][number];

/** The manifest's engine `id`, which a test reaching a missing one fails on by name. */
function engine(id: string): Engine {
  const found = manifest.engines.find((declared) => declared.id === id);
  if (found === undefined) throw new Error(`The manifest declares no engine ${id}.`);
  return found;
}

/** A legacy register row, as the fixture holds it. */
interface LegacyRow {
  readonly engine: string;
  readonly grants: { readonly grammarSha256: string } & Record<string, unknown>;
  readonly reasons: Record<string, string>;
}

/** The legacy register row of `id`. */
function legacyRow(id: string): LegacyRow {
  const found = (legacyRows as readonly LegacyRow[]).find((row) => row.engine === id);
  if (found === undefined) throw new Error(`The legacy register rows hold no row for ${id}.`);
  return found;
}

const LEGACY = [
  ["elasticsearch", legacyElasticsearch],
  ["opensearch", legacyOpenSearch],
] as const;

/** Every JSON pointer at which `a` and `b` differ, a member one of them lacks named with what happened to it. */
function differences(a: unknown, b: unknown, at = ""): string[] {
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (record(a) && record(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((key) => {
      if (!Object.hasOwn(a, key)) return [`${at}/${key} (added)`];
      if (!Object.hasOwn(b, key)) return [`${at}/${key} (removed)`];
      return differences(a[key], b[key], `${at}/${key}`);
    });
  }
  return JSON.stringify(a) === JSON.stringify(b) ? [] : [at];
}

describe("the manifest", () => {
  test("the manifest validates against the provider SDK's schema, declaring elasticsearch then opensearch", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["elasticsearch", "opensearch"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test.each(LEGACY)(
    "each engine's members but paging, read query forms, statements, schema refresh, objects and presentation equal its legacy declaration: %s",
    (id, legacy) => {
      // Each difference is a fact the legacy provider stated in code or in the register and the package states as
      // data: host paging and the statements run_read_query names, which the legacy read query forms row held; the
      // statement facts, which the legacy capabilities and the product's statement language label held; the schema
      // refresh pattern; the object model; the grants; and the presentation.
      expect(differences(legacy, engine(id))).toEqual([
        "/connection/serverLevel (added)",
        "/connection/serverLevelWithoutDatabase (removed)",
        "/editor/schemaRefresh (added)",
        "/grants (added)",
        "/objects (added)",
        "/presentation (added)",
        "/sqlStatements (added)",
        "/sqlText/paging (added)",
        "/sqlText/readQueryForms (added)",
        "/sqlText/updateTarget/selectListHeads (added)",
      ]);
    },
  );

  test.each(legacyRows.map((row) => [row.engine]))(
    "each engine's grants equal its legacy register row but the reasons that named Studio's files or the parked documents: %s",
    (id) => {
      const row = legacyRow(id);
      const grants = engine(id).grants;
      // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
      expect(grants?.grants).toEqual({ ...row.grants, metadataEndpoint: false } as never);
      expect(Object.keys(grants?.reasons ?? {}).sort()).toEqual(Object.keys(row.reasons).sort());
      // Every grant member, the grammar digest among them, is the register's, so `bun run providers:key` answers the
      // same digest for the package's grammar as for the legacy declaration's.
      expect(grants?.grants.grammarSha256).toBe(row.grants.grammarSha256);
    },
  );

  test("the reasons that named Studio's files or the parked documents name the package's modules, and every other reason is the register's", () => {
    const reasonsOf = (id: string): Record<string, string> =>
      (engine(id).grants?.reasons ?? {}) as Record<string, string>;
    const elasticsearch = legacyRow("elasticsearch").reasons;
    const opensearch = legacyRow("opensearch").reasons;
    expect(reasonsOf("elasticsearch")).toEqual({
      ...elasticsearch,
      statementRead: elasticsearch.statementRead
        .replace(
          "docs/providers/elasticsearch.md section 5.9",
          "packages/provider-elasticsearch/src/provider.ts and src/elasticsearch-agent-index-fence.ts",
        )
        .replace("served by the same provider directory", "served by the same package"),
      agentCredential: elasticsearch.agentCredential.replace(
        "src/lib/db/providers/sql/search/http-transport.ts",
        "packages/provider-elasticsearch/src/http-transport.ts",
      ),
    });
    expect(reasonsOf("opensearch")).toEqual({
      ...opensearch,
      statementRead: opensearch.statementRead.replace(
        "docs/providers/opensearch.md section 5.9",
        "packages/provider-elasticsearch/src/provider.ts and src/opensearch-agent-index-fence.ts",
      ),
    });
    for (const id of ["elasticsearch", "opensearch"]) {
      for (const reason of Object.values(reasonsOf(id))) {
        expect(reason).not.toContain("src/lib/");
        expect(reason).not.toContain("docs/providers/");
        expect(reason).not.toContain("provider directory");
      }
    }
  });

  test("Elasticsearch pages with LIMIT alone and by key, OpenSearch with LIMIT and OFFSET, and run_read_query names each one's legacy statements", () => {
    // The legacy provider wrote LIMIT n through the shared limiter on both products and refused a later page on
    // Elasticsearch, whose SQL has no OFFSET (measured on 9.1.4: parsing_exception), while OpenSearch 3.8.0 answers
    // LIMIT n OFFSET m. The statements are the two rows of src/lib/sql/read-query-forms.ts at fd6431523.
    expect(engine("elasticsearch").sqlText?.paging).toEqual({ clause: "limit", unpagedEndings: [] });
    expect(engine("elasticsearch").sqlText?.readQueryForms).toEqual({
      statements:
        "a SELECT that reads at most one index expression, with no comment, subquery, WITH or JOIN, or an EXPLAIN of such a SELECT",
    });
    expect(engine("opensearch").sqlText?.paging).toEqual({ clause: "limit-offset", unpagedEndings: [] });
    expect(engine("opensearch").sqlText?.readQueryForms).toEqual({
      statements:
        "a SELECT that reads at most one index expression, with no comment, subquery, WITH, JOIN or double quote (quote a name in backticks)",
    });
  });

  test("Elasticsearch quotes a name in double quotes and OpenSearch in backticks, neither ends a statement with ;, and each says the SQL surface its statements are written in", () => {
    // The legacy product table: OpenSearch 3.8.0 reads a double-quoted name as a string literal, and Elasticsearch
    // 9.1.4 refuses a trailing ; with parsing_exception. The written-in words are the legacy statementLanguage label.
    expect(engine("elasticsearch").sqlStatements).toEqual({
      identifierQuoting: "double",
      terminator: "none",
      previewTimeWindow: null,
      writtenIn:
        "Elasticsearch SQL, the product's own SQL endpoint - NOT the JSON query DSL, NOT an aggregation body, and NOT ES|QL",
      // The legacy provider answered no TOP bound, so Generate Query wrote the shared LIMIT.
      selectRowBound: "limit",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
    expect(engine("opensearch").sqlStatements).toEqual({
      identifierQuoting: "backtick",
      terminator: "none",
      previewTimeWindow: null,
      writtenIn:
        "OpenSearch SQL, the SQL plugin's own dialect - NOT the JSON query DSL, NOT an aggregation body, and NOT PPL",
      // The legacy provider answered no TOP bound, so Generate Query wrote the shared LIMIT.
      selectRowBound: "limit",
      // The legacy provider answered neither grammar fact false, so Generate Query wrote WHERE 1=1 and an INSERT
      // carried several rows.
      constantPredicate: true,
      multiRowInsert: true,
      countExpression: "COUNT(*)",
      requestFunctions: null,
    });
    for (const id of ["elasticsearch", "opensearch"]) {
      expect(engine(id).sqlGenerators).toBeNull();
      expect(engine(id).editor.schemaRefresh).toEqual({ source: "\\b(DELETE)\\b", flags: "i" });
    }
  });

  test("each engine's agent overlay states the four command-shaped catalog composers and the row mapper", () => {
    for (const id of ["elasticsearch", "opensearch"]) {
      expect(engine(id).agent?.overlay?.dialect?.catalogRead).toEqual({
        compose: {
          columns: "catalogColumns",
          relations: "catalogRelations",
          indexes: "catalogIndexes",
          statistics: "catalogStatistics",
        },
        declaredSchema: null,
        retry: null,
        commandShaped: true,
        mapRows: "mapRows",
      });
    }
  });

  test("the object model states no container level, the five kinds, and that neither engine declares foreign keys", () => {
    for (const id of ["elasticsearch", "opensearch"]) {
      const objects = engine(id).objects;
      if (objects === undefined) throw new Error(`The manifest states no object model for ${id}.`);
      expect(objects.containerLevels).toEqual([]);
      expect(objects.containerPathShapes).toBe("exact");
      expect(
        objects.objectKinds.map((kind) => [
          kind.id,
          kind.role,
          kind.label,
          kind.labelPlural,
          kind.hasSource,
          kind.sourceLanguage,
          kind.hasColumns,
          kind.acceptsRowWrites,
        ]),
      ).toEqual([
        ["index", "relation", "Index", "Indices", false, null, true, true],
        ["alias", "relation", "Alias", "Aliases", false, null, true, false],
        ["stream", "relation", "Data Stream", "Data Streams", false, null, true, false],
        ["pipeline", "config", "Ingest Pipeline", "Ingest Pipelines", true, "json", false, false],
        ["template", "config", "Index Template", "Index Templates", true, "json", false, false],
      ]);
      expect(objects.declaresForeignKeys).toBe(false);
    }
  });

  test("the presentation states the legacy labels, each product's mark and its identity colour", () => {
    const labels = {
      entityName: "Index",
      entityNamePlural: "Indices",
      rowName: "document",
      rowNamePlural: "documents",
      selectAction: "Select Top 50 Documents",
      generateAction: "Generate Query",
      analyzeAction: "Index Statistics",
      vacuumAction: "Merge Segments",
      searchPlaceholder: "Search indices or fields...",
      analyzeGlobalLabel: "Index Statistics",
      analyzeGlobalTitle: "Statistics Are the Cluster's Own",
      analyzeGlobalDesc:
        "A search cluster maintains its per-shard statistics itself as documents are indexed, and exposes no statement that recomputes them. Nothing runs from here.",
      vacuumGlobalLabel: "Merge Segments",
      vacuumGlobalTitle: "Reclaim Deleted Documents",
      vacuumGlobalDesc:
        "A deleted document stays in its segment until the segments are merged. Merging is an index API on the cluster rather than a statement this SQL surface can send, so nothing runs from here.",
    };
    expect(engine("elasticsearch").presentation).toEqual({
      labels,
      // `ElasticsearchIcon`'s four shapes in element order: the disc, its two bands and the clasp.
      icon: {
        shapes: [
          { circle: { cx: 11, cy: 12, r: 8.5 } },
          { path: { d: "M3.1 9.2h16.4" } },
          { path: { d: "M3.1 14.8h16.4" } },
          { path: { d: "M19.5 9.2a2.8 2.8 0 0 1 0 5.6" } },
        ],
      },
      // The legacy row's class, `text-hue-teal-alt`, less its `text-` prefix.
      color: "hue-teal-alt",
    });
    expect(engine("opensearch").presentation).toEqual({
      labels,
      // `OpenSearchIcon`'s three paths in element order: the two hooks and the open arc.
      icon: {
        shapes: [
          { path: { d: "M7.2 6.2A5.5 5.5 0 1 1 15.8 11.7" } },
          { path: { d: "M12.6 13.8A5.5 5.5 0 1 1 4 8.3" } },
          { path: { d: "M22.3 9.9A12.4 12.4 0 0 1 9.9 22.3" } },
        ],
      },
      // The legacy row's class, `text-hue-indigo`, less its `text-` prefix.
      color: "hue-indigo",
    });
  });

  test("the calls offer console execute with readOnly, the tree, the source and the panels, and no cancel, end of a scope, transaction, key scan, maintenance or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    for (const id of ["elasticsearch", "opensearch"]) expect(engine(id).facets.maintenance).toEqual([]);
  });

  test("the compatibility names each product at the release its write refusals were captured on, reached over its SQL endpoint alone", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "elasticsearch",
        product: "Elasticsearch",
        versions: { kind: "list", list: ["9.1.4"] },
        tested: [{ version: "9.1.4" }],
        notes: [
          "Reached over the SQL endpoint (POST /_sql) alone; the JSON query DSL, aggregation bodies and ES|QL are not used.",
        ],
      },
      {
        engine: "opensearch",
        product: "OpenSearch",
        versions: { kind: "list", list: ["3.8.0"] },
        tested: [{ version: "3.8.0" }],
        notes: [
          "Reached over the SQL plugin's endpoint (POST /_plugins/_sql) alone; the JSON query DSL, aggregation bodies and PPL are not used.",
        ],
      },
    ]);
  });
});
