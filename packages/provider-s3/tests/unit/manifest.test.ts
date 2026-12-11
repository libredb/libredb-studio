/**
 * The package's manifest, libredb-provider.json: S3's declaration, its object model, its grants, its presentation, its
 * one caution and the calls its record serves, read as the SDK's validator reads it, the members a test below names
 * held to the legacy declaration, register row and capabilities it was composed from.
 *
 * The legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (d839b9ab4), as Studio
 * held them: `legacy-declaration.json` is src/lib/db/engine-declarations/s3.json, `legacy-register-row.json` is S3's
 * row of packages/grant-register/src/register.json, and `legacy-capabilities.json` and `legacy-labels.json` are what
 * the legacy `S3Provider` answered from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's
 * core, so a test below that holds a member to its legacy text reads it from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { composeEngineGrant, seedAgentCredentialForm } from "@libredb/provider-sdk/compose";
import { compileManifestValidator, composeObjectModel, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest declares region as its own connection field, with the class and roles core gave it", () => {
    // The base's roles (#3309): stored public, framed in the provider cache key, in neither the server fingerprint nor
    // the agent identity, resolved where a seed writes it as a reference, and drawn as an unchecked monospace box whose
    // save writes any text but the empty one, so a box of spaces reaches the format rule.
    expect(engine?.connection.fields).toContain("region");
    expect(engine?.connection.declaredFields).toEqual([
      {
        name: "region",
        class: "public",
        cacheKey: true,
        resolvable: true,
        fingerprint: false,
        agentIdentity: false,
        dialog: { control: { kind: "text", typing: "unchecked", monospace: true }, save: "nonEmpty", icon: "globe" },
      },
    ]);
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    expect(stated?.grants.connectionFieldClasses).toEqual([{ field: "region", class: "public" }]);
  });

  test("the manifest validates with the SDK's validator and declares s3 alone", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["s3"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
    // The legacy provider read no environment variable, so the package declares none.
    expect(manifest.runtime.env).toBeUndefined();
  });

  test("the engine states its statement language, s3api, as data, and its metadata-only projections are the legacy capability's", () => {
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(engine?.statementLanguageData?.name).toBe("s3api");
    // The metadata-only projections the agent's reads answer are the legacy capability's, operation by operation.
    const projections = Object.fromEntries(
      (engine?.safeguards.metadataOnly ?? []).map(({ operation, columns }) => [operation, columns]),
    );
    expect(projections).toEqual(legacyCapabilities.metadataOnly as never);
  });

  test("the grants equal the legacy register row but the reasons that named Studio's modules or a document, restated over the package's, and the digest of the package's own language data", () => {
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    if (stated === undefined) throw new Error("The manifest states no grants.");
    // The digest of the language data, as Studio's language digest hashes an engine that states no console as data;
    // providers:key printed the same over a built artifact.
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // The region's class and its reason came with its declaration (#3309).
    expect(stated.grants).toEqual({
      ...legacyRow.grants,
      ...digests,
      metadataEndpoint: false,
      connectionFieldClasses: [{ field: "region", class: "public" }],
    } as never);
    const {
      languageSha256: reviewed,
      connectionFieldClasses: classWhy,
      ...reasons
    } = stated.reasons as Record<string, string>;
    expect(classWhy).toContain("stored public before S3 declared it for itself");
    // The reasons are the legacy row's but those that cited a parked document or the legacy provider's guard: a reason
    // states where its claim is held, and after S3's move the package holds each, so each names the package's modules.
    const restated = ["statementRead", "readsSqlText", "decidesAlone", "writeReach"];
    const legacyReasons = legacyRow.reasons as Record<string, string>;
    expect(Object.keys(reasons).sort()).toEqual(Object.keys(legacyReasons).sort());
    for (const [key, reason] of Object.entries(reasons)) {
      if (restated.includes(key)) expect({ key, kept: reason === legacyReasons[key] }).toEqual({ key, kept: false });
      else expect({ key, reason }).toEqual({ key, reason: legacyReasons[key] });
      expect({ key, studio: /src\/lib\/|docs\/|the provider's guard/.test(reason) }).toEqual({ key, studio: false });
    }
    expect(reasons.statementRead).toContain("src/agent-metadata-read.ts");
    expect(reasons.readsSqlText).toContain("src/console/lexer.ts");
    expect(reasons.decidesAlone).toContain("src/language.ts");
    expect(reasons.writeReach).toContain("src/client.ts");
    expect(reviewed).toStartWith("Agent mode reads one AWS CLI command");
    expect(reviewed).toContain("src/language.ts");
    expect(stated.grants.statementLanguage).toBe("s3api");
  });

  test("the object model is the legacy capabilities' model, its key scan walking levels from the bucket root kind", () => {
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
    if (objects === undefined) throw new Error("The manifest states no object model.");
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerLevels).toEqual(legacyCapabilities.containerLevels);
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacyCapabilities.declaresForeignKeys);
    expect(objects.tablesAreDerivedGroupings).toBe(legacyCapabilities.tablesAreDerivedGroupings);
    expect(objects.agentWalkScope).toBeNull();
    // Each kind states every member; the legacy kinds left a member out where it held its default.
    const stated = objects.objectKinds.map((kind, index) =>
      Object.fromEntries(
        Object.entries(kind).filter(([member]) => Object.hasOwn(legacyCapabilities.objectKinds[index] ?? {}, member)),
      ),
    );
    expect(stated).toEqual(legacyCapabilities.objectKinds as never);
    expect(
      objects.objectKinds.map((kind) => [kind.id, kind.hasColumns, kind.enumeratedBy, kind.countIsListing]),
    ).toEqual([
      ["bucket", false, null, true],
      ["object", false, "key-browser", false],
    ]);
    // Nothing of a bucket or an object takes a row write or a source edit: the package only reads.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
    expect(objects.keyScan).toEqual(legacyCapabilities.keyScan as never);
    expect(objects.keyScan?.levels).toEqual({ rootKind: "bucket" });
  });

  test("the agent credential is a dedicated pair, required, and the grant takes a dedicated user", () => {
    // The seed credential states its superseding fields alone: its form is the one the form claim names.
    expect(engine?.connection.agentCredential).toEqual({ supersededBy: [] });
    expect(engine?.mcp.agentCredentialRequired).toBe(true);
    expect(engine?.policy.agentCredentialForm).toBe("dedicated-user");
    expect(seedAgentCredentialForm((engine as NonNullable<typeof engine>).policy.agentCredentialForm)).toBe(
      "dedicated-pair",
    );
    expect(engine?.grants?.grants.agentCredentialRequired).toBe(true);
    expect(engine?.grants?.grants.agentCredentialForm).toBe("dedicated-user");
    // The legacy capability said the same: an agent key equal to the connection's own is refused at open.
    expect(legacyCapabilities.agentCredential).toBe("dedicated-user");
  });

  test("the editor write path proof names the package's own command table", () => {
    // The module is the legacy console/commands.ts at the package's own path, its symbol unchanged; the module itself
    // comes with the console's port, and the build requires the bundle to carry it.
    const editor = engine?.safeguards.writePaths.editor as { reach?: string; proof?: unknown } | undefined;
    expect(editor).toEqual({
      reach: "absent",
      proof: { module: "src/console/commands.ts", symbol: "S3_COMMAND_TABLE" },
    });
    expect(legacyDeclaration.safeguards.writePaths.editor.proof).toEqual({
      module: "src/lib/db/providers/objectstore/s3/console/commands.ts",
      symbol: "S3_COMMAND_TABLE",
    });
  });

  test("the editor write path's proof is the package's command table, so the grants state no write reach", async () => {
    const proof = (engine?.safeguards.writePaths.editor as { proof?: { module: string; symbol: string } } | undefined)
      ?.proof;
    if (proof === undefined) throw new Error("The manifest states no proof for the editor's write path.");
    const exported = (await import(`../../${proof.module}`)) as Record<string, unknown>;
    const { S3_COMMAND_TABLE } = await import("../../src/console/commands");
    // The proof names the very table the parser reads, and every row of it is a read (console-commands.test.ts,
    // "the read-only reach"), so the grants' and the policy's write reach are none.
    expect(exported[proof.symbol]).toBe(S3_COMMAND_TABLE);
    expect(engine?.grants?.grants.writeReach).toBe("none");
    expect(engine?.policy.writeReach).toBe("none");
  });

  test("the calls offer the console with readOnly and cancel, the tree, the source, the key scan and the overview panel, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    // The overview alone, which 1.3 answered N/A after the probe; every other panel 1.3 answered empty.
    expect(
      Object.entries(engine?.facets.monitoring ?? {})
        .filter(([, offer]) => offer === "offered")
        .map(([panel]) => panel),
    ).toEqual(["overview"]);
    expect(engine?.facets).not.toHaveProperty("maintenance");
    expect(legacyCapabilities.supportsMaintenance).toBe(false);
    expect(legacyCapabilities.supportsTransactions).toBe(false);
  });

  test("the no-buckets caution is the legacy probe's sentence", () => {
    // S3_NO_BUCKETS_WARNING of the legacy monitoring-reads.ts at d839b9ab4, the notice Test Connection showed when an
    // unpinned probe listed no bucket.
    expect(engine?.cautions).toEqual([
      {
        id: "no-buckets",
        sentence: "This key lists no bucket. A key limited to one bucket may list none: put that bucket under Bucket.",
      },
    ]);
  });

  test("the compatibility entry lists MinIO's, Silo's, Garage's and RustFS's versions and the image digests the compose file pins", () => {
    // Studio's database-compose.yml at d839b9ab4, in its order: MinIO is built from docker/minio at that release, so it
    // carries no image digest; Silo, Garage and RustFS are pulled by digest.
    expect(manifest.compatibility).toEqual([
      {
        engine: "s3",
        product: "S3-compatible object storage",
        versions: {
          kind: "list",
          list: ["RELEASE.2025-10-15T17-29-55Z", "RELEASE.2026-09-16T00-00-00Z", "2.4.1", "1.0.1"],
        },
        tested: [
          { version: "RELEASE.2025-10-15T17-29-55Z" },
          {
            version: "RELEASE.2026-09-16T00-00-00Z",
            image: {
              repository: "pgsty/silo",
              digest: "sha256:635197cb9f36d01bee221d34d1c7d7960f6a95c48b0b6c01d99cd13bdae51a46",
            },
          },
          {
            version: "2.4.1",
            image: {
              repository: "dxflrs/garage",
              digest: "sha256:9c96caa2612d3411acc5b0e6701fb238dbfba33e533a6d7d3d811a4b12d0d020",
            },
          },
          {
            version: "1.0.1",
            image: {
              repository: "rustfs/rustfs",
              digest: "sha256:1803faef57627e2d9c2e7d89d655d712ddded5389040054987163043fecb6a3c",
            },
          },
        ],
      },
    ]);
  });

  test("the compatibility entry names the engine's own product, so the package declares no relative", () => {
    // Studio serves an entry whose product differs from its engine's display name as a wire-compatible relative
    // (server-catalog-compose.ts, declaredRelatives); the legacy provider declared none, so neither does the package.
    expect(manifest.compatibility.map((entry) => [entry.engine, entry.product])).toEqual([["s3", engine?.displayName]]);
  });
});

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "s3")?.sqlWriting).toBe("standard");
  });
});
