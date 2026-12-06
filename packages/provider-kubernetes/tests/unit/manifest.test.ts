/**
 * The package's manifest, libredb-provider.json: Kubernetes' declaration, its object model, its grants, its
 * presentation, its Test Connection cautions, both operator switches and the calls its record serves, read as the SDK's
 * validator reads it and held to the legacy declaration, register row and capabilities it was composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (6ca9c0593), as Studio
 * held them: `legacy-declaration.json` is src/lib/db/engine-declarations/kubernetes.json, `legacy-register-row.json`
 * is Kubernetes' row of packages/grant-register/src/register.json, and `legacy-capabilities.json` and
 * `legacy-labels.json` are what the legacy `KubernetesProvider` answered from `getCapabilities()` and `getLabels()`.
 * The package imports nothing of Studio's core, so the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import { KUBERNETES_FUNCTIONS } from "../../src/functions";
import { importKubeconfig } from "../../src/kubeconfig-import";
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

/** Each of `stated`'s entries, less the members its `legacy` entry at the same place leaves out. */
function asLegacyStates(stated: readonly object[], legacy: readonly object[]): object[] {
  return stated.map((entry, index) =>
    Object.fromEntries(Object.entries(entry).filter(([member]) => Object.hasOwn(legacy[index] ?? {}, member))),
  );
}

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator and declares kubernetes alone", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["kubernetes"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine equals its legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its grants, its object model,
    // its presentation, the two count notices Test Connection showed, the editor write path's proof, which names the
    // package's own request policy, the kubectl language, the functions that write the dialect's requests and the
    // editor's tokenizer, which Studio's own modules stated; and the import's importer, which names the package's own
    // function where the legacy declaration named Studio's browser importer.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/cautions (added)",
      "/connection/import/importer",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect/requestFunctions (added)",
      "/editor/language/tokenizerData (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    // The kubectl language was Studio's own module; the package states it as data (language.test.ts).
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(engine?.statementLanguageData?.name).toBe("kubectl");
  });

  test("the grants equal the legacy register row but the reasons that named the provider or a parked document, restated over the package's modules, and the digest of the language data they review", () => {
    const stated = engine?.grants;
    if (stated === undefined) throw new Error("The manifest states no grants.");
    // The legacy row reviewed Studio's own kubectl modules, so it named no digest; the package's grants review the
    // language data it states, by its digest, and say why that data is read-only (language.test.ts holds the digest).
    const { languageSha256, ...grants } = stated.grants;
    const { languageSha256: legacyDigest, ...legacyGrants } = legacyRow.grants;
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(grants).toEqual({ ...legacyGrants, metadataEndpoint: false } as never);
    expect(legacyDigest).toBeNull();
    expect(languageSha256).toMatch(/^[0-9a-f]{64}$/);
    // The reasons are the legacy row's but those that named the legacy provider, Studio's agent read or a parked
    // document: each now names where the package holds the claim.
    const { languageSha256: reason, ...reasons } = (stated.reasons ?? {}) as Record<string, string>;
    const restated = ["writeReach", "exposable", "readsSqlText", "decidesAlone"];
    const legacyReasons = legacyRow.reasons as Record<string, string>;
    expect(Object.keys(reasons).sort()).toEqual(Object.keys(legacyReasons).sort());
    for (const [key, text] of Object.entries(reasons)) {
      expect([key, text === legacyReasons[key]]).toEqual([key, !restated.includes(key)]);
    }
    expect(reasons.writeReach).toContain("(src/request-policy.ts)");
    expect(reasons.exposable).toContain("(src/machine-read.ts, src/machine-redaction.ts)");
    expect(reasons.readsSqlText).toContain("(src/lexer.ts)");
    expect(reasons.decidesAlone).toStartWith("The package's parser refuses every mutating kubectl command");
    for (const text of Object.values(reasons)) {
      for (const stale of ["src/lib/", "queryReadOnly", "docs/", "The provider"]) {
        expect([stale, text.includes(stale)]).toEqual([stale, false]);
      }
    }
    expect(reason).toContain("src/confirmation.ts");
    expect(reason).toContain("src/request-reader.ts");
    expect(stated.grants.statementLanguage).toBe("kubectl");
    expect(stated.grants.statementRead).toBe(true);
  });

  test("the object model is the legacy capabilities' model, its row actions, named containers, walk scope and masked Secret names included", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(legacyCapabilities.containerLevels as never);
    expect(objects.containerPathShapes).toBe(legacyCapabilities.containerPathShapes as never);
    expect(objects.declaresForeignKeys).toBe(legacyCapabilities.declaresForeignKeys);
    expect(objects.tablesAreDerivedGroupings).toBe(legacyCapabilities.tablesAreDerivedGroupings);
    expect(objects.keyScan).toBeNull();
    // Each kind and row action states every member; the legacy ones left a member out where it held its default.
    expect(asLegacyStates(objects.objectKinds, legacyCapabilities.objectKinds)).toEqual(
      legacyCapabilities.objectKinds as never,
    );
    // A row action is stated with the function that writes its request, the dialect row's rowAction (dialect.test.ts).
    expect(asLegacyStates(objects.rowActions, legacyCapabilities.rowActions)).toEqual(
      legacyCapabilities.rowActions as never,
    );
    expect(objects.rowActions.map((action) => [action.id, action.activates])).toEqual([
      ["describe", false],
      ["logs", true],
      ["list", false],
    ]);
    expect(engine?.editor.dialect?.requestFunctions?.rowAction).toBe("kubectlRowActionQuery");
    expect(objects.containersNameKinds).toBe(true);
    expect(objects.containersNameKinds).toBe(legacyCapabilities.containersNameKinds);
    expect(objects.agentWalkScope).toEqual({ ...legacyCapabilities.agentWalkScope, whenNoDefault: null } as never);
    expect(objects.maskedNameKinds).toEqual(["secrets"]);
    expect(objects.maskedNameKinds).toEqual(legacyCapabilities.machineRedaction.maskedNameKinds);
    // Nothing of a cluster takes a row write or a source edit: the package only reads.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
  });

  test("the calls offer the console with offset, readOnly and cancel, the tree, the source, the overview panel, Test Connection's check and the agent's curated readings, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["offset", "readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
      testConnection: { check: "offered" },
      // The legacy provider's readClusterUsage and readWorkloadProfile, declared by its agentReadings capability, are
      // the two readings the language data states, answered through this call (readings.test.ts).
      agent: { reading: "offered" },
    });
    expect(engine?.statementLanguageData?.agent?.readings?.map((reading) => reading.id)).toEqual(
      legacyCapabilities.agentReadings,
    );
    // Of the monitoring panel, the overview alone is offered; health is the mandatory call.
    expect(
      Object.entries(engine?.facets.monitoring ?? {})
        .filter(([, offer]) => offer === "offered")
        .map(([id]) => id),
    ).toEqual(["overview"]);
    expect(engine?.facets.maintenance).toEqual([]);
    expect(legacyCapabilities.supportsMaintenance).toBe(false);
    expect(legacyCapabilities.supportsTransactions).toBe(false);
    expect(legacyCapabilities.supportsResultPagination).toBe(true);
  });

  test("the editor write path proof names the package's own request policy", () => {
    // The module is the legacy request-policy.ts at the package's own path, its symbol unchanged: the port of the
    // request policy, which the build requires the bundle to carry.
    const editor = engine?.safeguards.writePaths.editor as { reach?: string; proof?: unknown } | undefined;
    expect(editor).toEqual({ reach: "absent", proof: { module: "src/request-policy.ts", symbol: "admitRequest" } });
    expect(legacyDeclaration.safeguards.writePaths.editor.proof).toEqual({
      module: "src/lib/db/providers/platform/kubernetes/request-policy.ts",
      symbol: "admitRequest",
    });
  });

  test("the import names the package's importer", () => {
    // The import keeps the legacy label and names the kubeconfig importer of the package's function table, which
    // Studio's server calls with the pasted text (kubeconfig-import.test.ts), where the legacy declaration named the
    // browser importer Studio's own function table bound.
    expect(engine?.connection.import).toEqual({ label: "Import kubeconfig", importer: "importKubeconfig" });
    expect(KUBERNETES_FUNCTIONS.kubernetes.importKubeconfig).toBe(importKubeconfig);
    expect(legacyDeclaration.connection.import).toEqual({ label: "Import kubeconfig", importer: "importer" });
  });

  test("runtime.env declares both operator switches by the launchers' names", () => {
    // The names the legacy provider read from the environment, and the one the npx and desktop launchers set when
    // Studio listens on this machine only (Studio's bin/lib/launcher-utils.mjs, LOOPBACK_PLAINTEXT_FLAG).
    expect(manifest.runtime.env?.map((variable) => variable.name)).toEqual([
      "KUBERNETES_ALLOW_INSECURE_TLS",
      "KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT",
    ]);
    for (const variable of manifest.runtime.env ?? [])
      expect(variable.purpose).toStartWith("Off unless true, on or 1:");
  });

  test("the cautions are the legacy notices of a capped namespace list and of dropped discovery entries", () => {
    // The two warnings the legacy connect-warnings.ts at 6ca9c0593 computed from what the open reads, the namespace
    // list and discovery: NAMESPACE_CAP_NOTICE, and the dropped-entries sentence, its count and its singular form
    // stated as a count value. The rights and the namespace notice are Test Connection's check's, in legacy's words.
    expect(engine?.cautions).toEqual([
      {
        id: "namespaces-capped",
        sentence:
          "This cluster lists more than 1,000 namespaces, so the tree shows the first 1,000; list the ones to show in the connection's Namespaces field.",
      },
      {
        id: "discovery-dropped",
        sentence:
          "Discovery listed {dropped} entries Studio could not read as a resource type; they are left out of the console and the Custom Resources folder.",
        sentenceOne:
          "Discovery listed {dropped} entry Studio could not read as a resource type; it is left out of the console and the Custom Resources folder.",
        values: [{ name: "dropped", kind: "count" }],
      },
    ]);
  });

  test("the compatibility entry names the engine's own product, so the package declares no relative", () => {
    // Studio's server catalog reads an entry whose product differs from the engine's display name as a wire-compatible
    // relative, which the legacy declaration never had; the k3s clusters the captures came from are Kubernetes itself.
    expect(manifest.compatibility.map((entry) => [entry.engine, entry.product])).toEqual([
      ["kubernetes", engine?.displayName],
    ]);
  });

  test("the compatibility entry names the three k3s versions the captures were taken from", () => {
    // Studio's tests/fixtures/kubernetes at 6ca9c0593: the sets v1.35.5, v1.30.14 (the documented floor) and v1.29.15
    // (best effort), each captured from a k3s cluster.
    expect(manifest.compatibility).toEqual([
      {
        engine: "kubernetes",
        product: "Kubernetes",
        versions: { kind: "list", list: ["v1.29.15", "v1.30.14", "v1.35.5"] },
        tested: [{ version: "v1.29.15" }, { version: "v1.30.14" }, { version: "v1.35.5" }],
      },
    ]);
  });
});
