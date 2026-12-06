/**
 * The package's manifest, libredb-provider.json: Neo4j's declaration, its object model, its grants, its presentation
 * and the calls its record serves, read as the SDK's validator reads it and held to the legacy declaration, register
 * row and capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (99045ca7a), as
 * Studio held them, by a tool run once: `legacy-declaration.json` is src/lib/db/engine-declarations/neo4j.json, byte
 * for byte; `legacy-register-row.json` is Neo4j's row of packages/grant-register/src/register.json; and
 * `legacy-capabilities.json` is what the legacy `Neo4jProvider` answered from `getCapabilities()` and `getLabels()`.
 * The package imports nothing of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };
import { NEO4J_FUNCTIONS } from "../../src/functions";
import { cypherSelectQuery, cypherTableQuery } from "../../src/generators";
import { neo4jLabels } from "../../src/labels";
import { readCypherAgentRequest } from "../../src/language";
import { checkCypherRead } from "../../src/read-policy";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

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

/** `Neo4jIcon` at 99045ca7a (src/components/icons/db-icons.tsx): three nodes, then the three edges between them. */
const LEGACY_ICON = {
  shapes: [
    { circle: { cx: 6, cy: 7, r: 2.5 } },
    { circle: { cx: 18, cy: 6, r: 2.5 } },
    { circle: { cx: 12, cy: 18, r: 2.5 } },
    { path: { d: "M8.49 6.79 15.51 6.21" } },
    { path: { d: "M7.2 9.19 10.8 15.81" } },
    { path: { d: "M16.88 8.24 13.12 15.76" } },
  ],
};

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine neo4j", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["neo4j"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine equals its legacy declaration but the listed members", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: the dialect row naming the
    // request functions the tree click and Generate Query are written by, which Studio's legacy generator row held in
    // code, the editor's completion and tokenizer, which the legacy completion and tokens providers drew, its grants,
    // its object model, its presentation, the editor write path's proof, which names the package's own read policy, and
    // Cypher as data, which the legacy language leg stated in code (language.test.ts holds it to that leg).
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect",
      "/editor/language/completionData (added)",
      "/editor/language/tokenizerData (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(legacyDeclaration.editor.dialect).toBeNull();
    expect(engine?.editor.dialect?.generators).toBeNull();
    expect(engine?.cautions).toBeUndefined();
    expect(engine?.safeguards.writePaths.editor).toEqual({
      reach: "absent",
      proof: { module: "src/read-policy.ts", symbol: "checkCypherRead" },
    });
    expect(legacyDeclaration.safeguards.writePaths.editor.proof?.symbol).toBe("checkCypherRead");
    // The proof names the package's own read policy, which exports the symbol.
    expect(typeof checkCypherRead).toBe("function");
  });

  test("each grant equals the legacy register row, the reasons restated over the package's modules", () => {
    const stated = engine?.grants;
    if (stated === undefined || engine?.statementLanguageData == null) {
      throw new Error("The manifest states no grants or no language data.");
    }
    // The digest is the SHA-256 of the language data's canonical text, as Studio's register census and its
    // providers:key command hash an engine that states no console as data; the legacy row reviewed no data.
    expect(engine.editor.language.consoleData).toBeUndefined();
    const digest = createHash("sha256")
      .update(canonicalJsonText(engine.statementLanguageData, "statement language"))
      .digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    const legacyReasons = legacyRow.reasons as Record<string, string>;
    expect(Object.keys(reasons).sort()).toEqual(Object.keys(legacyReasons).sort());
    expect(reviewed).toStartWith("Neo4j: the package's Cypher read policy (src/read-policy.ts)");
    // The write reach's reason names no file, so it stays as the legacy row wrote it.
    expect(reasons.writeReach).toBe(legacyReasons.writeReach);
    // The other five named Studio's parked document, its spec sections or a reader Studio held; the package's name its
    // own modules.
    for (const restated of ["exposable", "statementRead", "agentExecution", "readsSqlText", "decidesAlone"]) {
      expect({ grant: restated, same: reasons[restated] === legacyReasons[restated] }).toEqual({
        grant: restated,
        same: false,
      });
    }
    expect(legacyReasons.statementRead).toContain("docs/providers/neo4j.md");
    expect(reasons.statementRead).toBe(
      "Opened on its own: run_cypher_read runs under the boundary agent mode uses, on Enterprise Edition only, a user the server proves before every statement to hold only reads, no LOAD and no extension it can execute (src/agent-boundary.ts), and the server's own classification of every statement (src/statement-gate.ts).",
    );
    expect(reasons.decidesAlone).toBe(
      "The package reads a Cypher statement with its Cypher lexer and read policy (src/lexer.ts, src/read-policy.ts) and refuses every write before sending it.",
    );
    for (const reason of Object.values(stated.reasons as Record<string, string>)) {
      expect(reason).not.toContain("src/lib");
      expect(reason).not.toContain("docs/");
      expect(reason).not.toContain("spec ");
    }
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
    expect(stated.grants.statementLanguage).toBe("cypher");
    expect(stated.grants.decidesAlone).toBe(true);
  });

  test("the function table holds the reader the language data names and the dialect's two request functions, and nothing else", () => {
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "cypherAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "cypherTableQuery" },
      { slot: "/editor/dialect/requestFunctions/select", name: "cypherSelectQuery" },
    ]);
    expect(Object.keys(NEO4J_FUNCTIONS)).toEqual(["neo4j"]);
    expect(Object.keys(NEO4J_FUNCTIONS.neo4j).sort()).toEqual([
      "cypherAgentRequest",
      "cypherSelectQuery",
      "cypherTableQuery",
    ]);
    expect(NEO4J_FUNCTIONS.neo4j.cypherAgentRequest).toBe(readCypherAgentRequest);
    expect(NEO4J_FUNCTIONS.neo4j.cypherTableQuery).toBe(cypherTableQuery);
    expect(NEO4J_FUNCTIONS.neo4j.cypherSelectQuery).toBe(cypherSelectQuery);
  });

  test("the dialect is cypher, offers no profiling, code generation or count query, and keeps the SQL export the legacy null dialect kept", () => {
    expect(engine?.editor.dialect).toEqual({
      name: "cypher",
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: true,
      historyMask: null,
      generators: null,
      requestFunctions: { table: "cypherTableQuery", select: "cypherSelectQuery" },
    });
  });

  test("the object model states the database level and the four graph kinds, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerLevels).toEqual([{ id: "catalog", label: "Database", labelPlural: "Databases" }]);
    // The legacy provider left `containerPathShapes` absent, which the kernel read as `exact`.
    expect(objects.containerPathShapes).toBe("exact");
    expect("containerPathShapes" in legacy).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.tablesAreDerivedGroupings).toBe(legacy.tablesAreDerivedGroupings);
    expect(
      objects.objectKinds.map(
        ({ id, role, label, labelPlural, hasColumns, hasSource, acceptsSourceEdits, acceptsRowWrites }) => ({
          id,
          role,
          label,
          labelPlural,
          hasColumns,
          hasSource,
          acceptsSourceEdits,
          acceptsRowWrites,
        }),
      ),
    ).toEqual(legacy.objectKinds as never);
    // Each member the legacy kinds left out reads as its default.
    for (const kind of objects.objectKinds) {
      expect({
        sourceLanguage: kind.sourceLanguage,
        childKinds: kind.childKinds,
        attachedTo: kind.attachedTo,
        enumeratedBy: kind.enumeratedBy,
        countIsListing: kind.countIsListing,
        machineNames: kind.machineNames,
        group: kind.group,
      }).toEqual({
        sourceLanguage: null,
        childKinds: [],
        attachedTo: null,
        enumeratedBy: null,
        countIsListing: false,
        machineNames: null,
        group: null,
      });
    }
    expect({
      containerNameSpelling: objects.containerNameSpelling,
      rowActions: objects.rowActions,
      containersNameKinds: objects.containersNameKinds,
      tablesNeedContainer: objects.tablesNeedContainer,
      agentWalkScope: objects.agentWalkScope,
      schemaDiffScope: objects.schemaDiffScope,
      maskedNameKinds: objects.maskedNameKinds,
    }).toEqual({
      containerNameSpelling: null,
      rowActions: [],
      containersNameKinds: false,
      tablesNeedContainer: false,
      agentWalkScope: null,
      schemaDiffScope: null,
      maskedNameKinds: [],
    });
  });

  test("the presentation equals the legacy labels, icon and colour, less the written-in text", () => {
    // `statementLanguage` is plan mode's "written in" text, which no presentation label states.
    const { statementLanguage, ...labels } = legacyCapabilities.labels;
    expect(statementLanguage).toStartWith("Read-only Cypher for Neo4j 5:");
    // The legacy `DB_UI_CONFIG` row's class, `text-hue-fuchsia-alt` (src/lib/db-ui-config.ts), less its `text-` prefix.
    expect(engine?.presentation).toEqual({ labels, icon: LEGACY_ICON, color: "hue-fuchsia-alt" });
    // The package's own labels, ported with their test, are the same words.
    const { statementLanguage: written, ...ported } = neo4jLabels();
    expect(engine?.presentation?.labels).toEqual(ported);
    expect(written).toBe(statementLanguage);
  });

  test("the calls offer the console with readOnly and cancel, the tree and the monitoring panel, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "not-offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer !== "not-offered")
      .map(([panel]) => panel);
    expect(offered).toEqual(["overview", "activeSessions", "tables", "indexes"]);
    expect(engine?.facets.maintenance).toEqual([]);
  });

  test("the compatibility entry names Neo4j 5.26.31 by the engine's display name at the image Studio's compose file pins", () => {
    // The digest is the one database-compose.yml pins for `neo4j:5.26.31-community` at 99045ca7a, the image every
    // capture of the package's fixtures was taken on. The product is the engine's own display name: a served Studio
    // lists every other product of an engine as a wire-compatible relative, and the Community image is Neo4j itself.
    expect(manifest.compatibility?.[0]?.product).toBe(manifest.engines[0]?.displayName);
    expect(manifest.compatibility).toEqual([
      {
        engine: "neo4j",
        product: "Neo4j",
        versions: { kind: "list", list: ["5.26.31"] },
        tested: [
          {
            version: "5.26.31",
            image: {
              repository: "neo4j",
              digest: "sha256:d9cfe82983d27f5a75b3aaae8f316d04f9a698a3b7f6103a508f7caf8362f255",
            },
          },
        ],
      },
    ]);
  });
});
