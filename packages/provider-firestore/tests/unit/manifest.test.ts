/**
 * The package's manifest, libredb-provider.json: Firestore's declaration, its object model, its grants, the environment
 * it reads and the calls its record serves, read as the SDK's validator reads it and held to the legacy declaration and
 * register row it was composed from.
 *
 * The two legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (e2f35740b), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/firestore.json, byte for byte, and
 * `legacy-register-row.json` is Firestore's row of packages/grant-register/src/register.json. The legacy provider's
 * object model, key scan shape, labels and icon were code (`FIRESTORE_OBJECT_KINDS`, `FIRESTORE_KEY_SCAN`,
 * `FIRESTORE_LABELS` and `FirestoreIcon`), so each is restated here as the legacy code wrote it. The package imports
 * nothing of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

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

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine firestore", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["firestore"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its grants, its object model,
    // its presentation, its statement language (language.test holds it to the legacy agent leg), the dialect's
    // request functions (functions.test holds them to the legacy generator row), the editor's grammar and completion
    // (grammar.test and completions.test hold them to the legacy editor tests), and the editor write path's proof,
    // which names the package's own request table. One is the Explain button's format: Studio's engine-neutral
    // plan-rows, the statement sent with the execute request field plan and planned by the package, where the legacy
    // strategy was Studio's code reading the legacy parser.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect/requestFunctions (added)",
      "/editor/explainFormat",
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
    expect(legacyDeclaration.editor.explainFormat).toBe("firestore-explain");
    expect(engine?.editor.explainFormat).toBe("plan-rows");
    expect(legacyDeclaration.editor.dialect.offersCountQuery).toBe(true);
    expect(engine?.editor.dialect?.offersCountQuery).toBe(true);
    expect(engine?.editor.dialect?.generators).toBeNull();
    expect(engine?.cautions).toBeUndefined();
  });

  test("the grants equal the legacy register row, reasons and all, but the digest of the package's own language data", () => {
    const stated = engine?.grants;
    if (stated === undefined || engine?.statementLanguageData == null) {
      throw new Error("The manifest states no grants or no language data.");
    }
    // The digest is the SHA-256 of the language data's canonical text, as Studio's register census and its
    // providers:key command hash an engine that states no console as data.
    const digest = createHash("sha256")
      .update(canonicalJsonText(engine.statementLanguageData, "statement language"))
      .digest("hex");
    // The register gained metadataEndpoint after the move. The package declares the metadata server the legacy
    // provider's metadata lane dialled with the link-local refusal off, behind the same opt-in, and its row grants it.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: true, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    expect(legacyRow.engine).toBe("firestore");
    expect(manifest.runtime.metadataEndpoint).toEqual({
      optInEnv: "FIRESTORE_SERVER_CREDENTIALS",
      hostEnv: "GCE_METADATA_HOST",
      defaultHost: "metadata.google.internal",
    });
    // The reasons are the legacy row's; the digest's own reason names what its review covered, the package's modules,
    // and the metadata endpoint's names the legacy lane it restores.
    const { languageSha256: reviewed, metadataEndpoint: why, ...reasons } = stated.reasons as Record<string, string>;
    expect(reasons).toEqual(legacyRow.reasons);
    expect(why).toContain("FIRESTORE_SERVER_CREDENTIALS=true");
    expect(reviewed).toStartWith("Firestore: the provider's structural closed request table (src/requests.ts)");
    expect(reviewed).toContain("src/inventory-check.ts");
    // No legacy reason names a module of Studio's, so none is restated.
    for (const reason of Object.values(reasons)) {
      expect([reason, reason.includes("src/")]).toEqual([reason, false]);
    }
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
  });

  test("the editor write path proof names the package's own request table", () => {
    expect(engine?.safeguards.writePaths.editor).toEqual({
      reach: "absent",
      proof: { module: "src/requests.ts", symbol: "buildRequest" },
    });
    expect(legacyDeclaration.safeguards.writePaths.editor.proof).toEqual({
      module: "src/lib/db/providers/document/firestore/requests.ts",
      symbol: "buildRequest",
    });
    for (const writePath of ["objectEdit", "maintenance", "transaction"] as const) {
      expect(engine?.safeguards.writePaths[writePath]).toEqual({ reach: "absent", proof: null });
    }
  });

  test("the object model is the legacy provider's collections and documents, with the Keys panel's walk rooted at a collection", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    // FIRESTORE_OBJECT_KINDS, each optional member it left out written as the default it read as.
    expect(objects.objectKinds).toEqual([
      {
        id: "collection",
        role: "relation",
        label: "Collection",
        labelPlural: "Collections",
        hasSource: false,
        sourceLanguage: null,
        hasColumns: true,
        acceptsSourceEdits: false,
        childKinds: [],
        attachedTo: null,
        acceptsRowWrites: false,
        enumeratedBy: null,
        countIsListing: true,
        machineNames: null,
        group: null,
      },
      {
        id: "document",
        role: "config",
        label: "Document",
        labelPlural: "Documents",
        hasSource: true,
        sourceLanguage: "json",
        hasColumns: false,
        acceptsSourceEdits: false,
        childKinds: [],
        attachedTo: null,
        acceptsRowWrites: false,
        enumeratedBy: "key-browser",
        countIsListing: false,
        machineNames: null,
        group: null,
      },
    ]);
    // The legacy capabilities: no container level, no foreign key, and FIRESTORE_KEY_SCAN, whose page sizes are
    // LIMITS.keysPageDefault and LIMITS.keysPageMax.
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.keyScan).toEqual({
      defaultCount: 100,
      maxCount: 1000,
      separator: "/",
      cursor: "opaque",
      pattern: "prefix",
      totalScope: "none",
      levels: { rootKind: "collection" },
    });
    // The members the legacy capabilities left out, each the default an absent member read as.
    expect({
      containerNameSpelling: objects.containerNameSpelling,
      rowActions: objects.rowActions,
      containersNameKinds: objects.containersNameKinds,
      tablesNeedContainer: objects.tablesNeedContainer,
      tablesAreDerivedGroupings: objects.tablesAreDerivedGroupings,
      agentWalkScope: objects.agentWalkScope,
      schemaDiffScope: objects.schemaDiffScope,
      maskedNameKinds: objects.maskedNameKinds,
    }).toEqual({
      containerNameSpelling: null,
      rowActions: [],
      containersNameKinds: false,
      tablesNeedContainer: false,
      tablesAreDerivedGroupings: false,
      agentWalkScope: null,
      schemaDiffScope: null,
      maskedNameKinds: [],
    });
    // The agent's metadata-only read is the declaration's, unchanged.
    expect(engine?.safeguards.metadataOnly?.map((operation) => operation.operation)).toEqual([
      "list-collections",
      "count",
      "document",
    ]);
  });

  test("the presentation is the legacy labels less the statement language, the legacy icon's strokes and its lime colour", () => {
    expect(engine?.presentation).toEqual({
      labels: {
        entityName: "Collection",
        entityNamePlural: "Collections",
        rowName: "Document",
        rowNamePlural: "Documents",
        selectAction: "Preview Documents",
        generateAction: "Generate Query",
        analyzeAction: "Statistics",
        vacuumAction: "Maintenance",
        searchPlaceholder: "Search collections...",
        analyzeGlobalLabel: "Statistics",
        analyzeGlobalTitle: "Not available",
        analyzeGlobalDesc: "Firestore keeps its own index statistics; Studio has none to update.",
        vacuumGlobalLabel: "Maintenance",
        vacuumGlobalTitle: "Not available",
        vacuumGlobalDesc: "Studio sends Firestore no maintenance: this version only reads.",
      },
      icon: {
        shapes: [
          { path: { d: "M8 3h6l4 4v10.5a1.5 1.5 0 0 1-1.5 1.5H8a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 8 3z" } },
          { path: { d: "M14 3v4h4" } },
          { path: { d: "M9.5 11h5" } },
          { path: { d: "M9.5 14h3" } },
          { path: { d: "M4 7v12.5A1.5 1.5 0 0 0 5.5 21H14" } },
        ],
      },
      color: "hue-lime",
    });
  });

  test("the record reads the emulator, the server identity's opt-in and the ADC chain's variables, and nothing else", () => {
    // The legacy provider's ENV pair and the shared Google auth's GOOGLE_ADC_ENV_NAMES, in that order.
    expect(manifest.runtime.env?.map((variable) => variable.name)).toEqual([
      "FIRESTORE_EMULATOR_HOST",
      "FIRESTORE_SERVER_CREDENTIALS",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GCE_METADATA_HOST",
      "APPDATA",
      "HOME",
    ]);
  });

  test("the calls offer the console with readOnly, plan and cancel, the tree, Source, the Keys panel, the monitoring panel and the Test Connection check, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly", "plan"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
      testConnection: { check: "offered" },
    });
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer !== "not-offered")
      .map(([panel]) => panel);
    expect(offered).toEqual(["overview"]);
    expect(engine?.facets.maintenance).toEqual([]);
  });

  test("the compatibility entry names the emulator version the captures were recorded from", () => {
    expect(manifest.compatibility).toEqual([
      {
        engine: "firestore",
        product: "Firestore",
        versions: { kind: "list", list: ["1.22.0"] },
        tested: [{ version: "1.22.0" }],
        notes: [
          "1.22.0 is the cloud-firestore-emulator the package's captures were recorded from; Google's hosted Firestore, which has no version of its own, answers the same Native mode REST API.",
          "A database in Datastore mode is refused on connect.",
        ],
      },
    ]);
    // The product is the engine's own display name, so the package declares no relative.
    expect(manifest.compatibility[0]?.product).toBe(engine?.displayName);
  });
});
