/**
 * The package's manifest, libredb-provider.json: Kubernetes' declaration, its object model, its grants, its
 * presentation, its Test Connection cautions, both operator switches and the calls its record serves, read as the SDK's
 * validator reads it, the members a test below names held to the legacy declaration, register row and capabilities it
 * was composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (6ca9c0593), as Studio
 * held them: `legacy-declaration.json` is src/lib/db/engine-declarations/kubernetes.json, `legacy-register-row.json` is
 * Kubernetes' row of packages/grant-register/src/register.json, and `legacy-capabilities.json` and `legacy-labels.json`
 * are what the legacy `KubernetesProvider` answered from `getCapabilities()` and `getLabels()`. The package imports
 * nothing of Studio's core, so a test below that holds a member to its legacy text reads it from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import { compileManifestValidator, composeObjectModel, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import { KUBERNETES_FUNCTIONS } from "../../src/functions";
import { importKubeconfig } from "../../src/kubeconfig-import";
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

/** Each of `stated`'s entries, less the members its `legacy` entry at the same place leaves out. */
function asLegacyStates(stated: readonly object[], legacy: readonly object[]): object[] {
  return stated.map((entry, index) =>
    Object.fromEntries(Object.entries(entry).filter(([member]) => Object.hasOwn(legacy[index] ?? {}, member))),
  );
}

describe("the manifest", () => {
  test("the manifest declares namespaces and tlsServerName as its own connection fields, with the class and roles core gave them", () => {
    // The base's roles (#3309). The namespace list is stored public and framed in the provider cache key alone, in
    // neither the server fingerprint nor the agent identity, and it is cosmetic: it changes only which namespaces the tree
    // draws, so an editable seed copy differing in it still resolves to its seed. The TLS server name is stored identity,
    // framed in the server fingerprint and the agent identity, and in the provider cache key through the fingerprint
    // only, and resolved where a seed writes it as a reference. Both are drawn as unchecked monospace boxes whose save
    // writes the text unless it holds only spaces.
    expect(engine?.connection.fields).toContain("namespaces");
    expect(engine?.connection.fields).toContain("tlsServerName");
    const box = { kind: "text", typing: "unchecked", monospace: true } as const;
    expect(engine?.connection.declaredFields).toEqual([
      {
        name: "namespaces",
        class: "public",
        cacheKey: true,
        cosmetic: true,
        fingerprint: false,
        agentIdentity: false,
        dialog: { control: box, save: "typed", icon: "database" },
      },
      {
        name: "tlsServerName",
        class: "identity",
        cacheKey: false,
        resolvable: true,
        fingerprint: true,
        agentIdentity: true,
        dialog: { control: box, save: "typed", icon: "server" },
      },
    ]);
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    expect(stated?.grants.connectionFieldClasses).toEqual([
      { field: "namespaces", class: "public" },
      { field: "tlsServerName", class: "identity" },
    ]);
  });

  test("the manifest validates with the SDK's validator and declares kubernetes alone", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["kubernetes"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the engine states its statement language, kubectl, as data, which the legacy declaration left to Studio's module", () => {
    // The kubectl language was Studio's own module; the package states it as data (language.test.ts).
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(engine?.statementLanguageData?.name).toBe("kubectl");
  });

  test("the grants equal the legacy register row but the reasons that named the provider or a parked document, restated over the package's modules, and the digest of the language data they review", () => {
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    if (stated === undefined) throw new Error("The manifest states no grants.");
    // The legacy row reviewed Studio's own kubectl modules, so it named no digest; the package's grants review the
    // language data it states, by its digest, and say why that data is read-only (language.test.ts holds the digest).
    const { languageSha256, ...grants } = stated.grants;
    const { languageSha256: legacyDigest, ...legacyGrants } = legacyRow.grants;
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    // The two fields' classes and their reason came with their declarations (#3309).
    expect(grants).toEqual({
      ...legacyGrants,
      grammarSha256: digests.grammarSha256,
      metadataEndpoint: false,
      connectionFieldClasses: [
        { field: "namespaces", class: "public" },
        { field: "tlsServerName", class: "identity" },
      ],
    } as never);
    expect(legacyDigest).toBeNull();
    expect(languageSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(languageSha256).toBe(digests.languageSha256 as string);
    // The reasons are the legacy row's but those that named the legacy provider, Studio's agent read or a parked
    // document: each now names where the package holds the claim.
    const {
      languageSha256: reason,
      connectionFieldClasses: classWhy,
      ...reasons
    } = (stated.reasons ?? {}) as Record<string, string>;
    expect(classWhy).toContain("before Kubernetes declared them for itself");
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
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual(legacyCapabilities.containerLevels as never);
    expect(objects.containerPathShapes).toBe(legacyCapabilities.containerPathShapes as never);
    expect(objects.declaresForeignKeys).toBe(legacyCapabilities.declaresForeignKeys);
    expect(objects.tablesAreDerivedGroupings).toBe(legacyCapabilities.tablesAreDerivedGroupings);
    expect(objects.keyScan).toBeUndefined();
    if (objects.rowActions === undefined) throw new Error("The manifest states no row action.");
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
    expect(engine?.facets).not.toHaveProperty("maintenance");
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

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "kubernetes")?.sqlWriting).toBe("standard");
  });
});
