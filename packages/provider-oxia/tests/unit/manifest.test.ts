/**
 * The package's manifest, libredb-provider.json: Oxia's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and capabilities
 * it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree, as Studio held them:
 * `legacy-declaration.json` is src/lib/db/engine-declarations/oxia.json and `legacy-register-row.json` is Oxia's row of
 * packages/grant-register/src/register.json, both at 2465067d3 (after Oxia declared its Data servers field), and
 * `legacy-capabilities.json` is what the legacy `OxiaProvider` answered from `getCapabilities()` and `getLabels()` at
 * 806261bb6 (declaring the field changed none of it). The package imports nothing of Studio's core, so the move's
 * every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { oxiaConfirmation } from "../../src/confirmation";
import record from "../../src/index";
import { readOxiaAgentRequest } from "../../src/language";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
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
  test("the manifest validates with the SDK's validator for the one engine oxia", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["oxia"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its editor tokenizer, its grants,
    // its object model and its presentation, the editor write path's proof, which names the package's own gRPC client,
    // oxiacli as data, which Studio's agent leg and the confirmation gate's vocabulary row stated in code, and the
    // dialect's request functions, which Studio's generator table named.
    expect(differences(legacyDeclaration, engine)).toEqual([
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
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(engine?.editor.dialect?.generators).toBeNull();
    // The legacy provider answers no caution at open, so the manifest states none.
    expect(engine?.cautions).toBeUndefined();
    // The one credential warning is the legacy declaration's: a token that declares no expiry.
    expect(engine?.connection.credentialWarnings).toEqual(legacyDeclaration.connection.credentialWarnings as never);
    expect(engine?.connection.credentialWarnings.map((warning) => warning.kind)).toEqual(["jwt"]);
  });

  test("the grants equal the legacy register row, and the reasons but the decidesAlone reader, but the digest of the package's own language data and its reason", () => {
    const stated = engine?.grants;
    if (stated === undefined || engine?.statementLanguageData == null)
      throw new Error("The manifest states no grants or no language data.");
    // The digest is the SHA-256 of the canonical text of the language data, as Studio's register census and its
    // providers:key command hash an engine that states no console as data.
    expect(engine.editor.language.consoleData).toBeUndefined();
    const digest = createHash("sha256")
      .update(canonicalJsonText(engine.statementLanguageData, "statement language"))
      .digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but one: decidesAlone names the package's confirmation reader, which Studio's gate
    // calls on its server, where the legacy reason named the legacy provider's guard.ts. The digest's own reason names
    // what its review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    expect(reasons).toEqual({
      ...legacyRow.reasons,
      decidesAlone:
        "Studio's confirmation gate reads an oxia client command on its server with the package's confirmation reader (src/confirmation.ts), which runs the parser the console runs (src/cli/guard.ts), and v1 only reads (O10, C17).",
    });
    expect(legacyRow.reasons.decidesAlone).toContain("guard.ts");
    expect(reviewed).toStartWith(
      "Oxia: the provider's gRPC stub holds only GetShardAssignments, Read, List, RangeScan",
    );
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
    expect(stated.grants.writeReach).toBe("none");
  });

  test("the function table holds the confirmation reader and the request reader the language data names and the dialect's two request functions, and nothing else", () => {
    const { names, unread } = readFunctionSlots(engine as NonNullable<typeof engine>);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "oxiaAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "oxiaTableQuery" },
      { slot: "/editor/dialect/requestFunctions/select", name: "oxiaSelectQuery" },
      { slot: "/statementLanguageData/confirmation/function", name: "oxiaConfirmation" },
    ]);
    expect(Object.keys(record.functions?.oxia ?? {}).sort()).toEqual([
      "oxiaAgentRequest",
      "oxiaConfirmation",
      "oxiaSelectQuery",
      "oxiaTableQuery",
    ]);
    expect(record.functions?.oxia?.oxiaAgentRequest).toBe(readOxiaAgentRequest);
    expect(record.functions?.oxia?.oxiaConfirmation).toBe(oxiaConfirmation);
    expect(checkProviderModule(record)).toEqual([]);
  });

  test("the object model states no container level, the shard and key kinds and no foreign keys, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.agentWalkScope).toBeNull();
    // Each legacy kind's stated members, as the manifest states them; an absent legacy member reads as the manifest's
    // null or false.
    expect(
      objects.objectKinds.map(({ id, role, label, labelPlural, hasSource, sourceLanguage, enumeratedBy }) => ({
        id,
        role,
        label,
        labelPlural,
        hasSource,
        sourceLanguage,
        ...(enumeratedBy === null ? {} : { enumeratedBy }),
      })),
    ).toEqual(legacy.objectKinds as never);
    // Nothing of a shard or a key takes a row write or a source edit: every command reads.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
  });

  test("the calls offer console execute with readOnly, cancel, the tree, the source and the key scan, and no maintenance, panel or pool statistics", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    });
    expect(engine?.facets.maintenance).toEqual([]);
    expect(Object.values(engine?.facets.monitoring ?? {}).every((offer) => offer === "not-offered")).toBe(true);
    expect(engine?.facets.agentReadings).toEqual(["health"]);
  });

  test("the declared key scan is the legacy key scan", () => {
    // The legacy Keys panel pages with an opaque cursor (the last key, base64url, and the key order it was cut under),
    // which the SDK's key scan shape spells as `opaque`.
    expect(engine?.objects?.keyScan).toEqual(legacyCapabilities.capabilities.keyScan as never);
    expect(engine?.objects?.keyScan).toEqual({
      defaultCount: 500,
      maxCount: 1000,
      separator: "/",
      cursor: "opaque",
      pattern: "prefix",
      totalScope: "none",
    });
  });

  test("the tokenizer is the legacy grammar fixture, byte for byte as data", () => {
    // tests/fixtures/editor-grammars/oxia.json is a byte copy of the grammar Studio compared with the legacy language
    // through its editor before the move (tests/unit/grammar.test.ts compares it with the package's lexer).
    const fixture = readFileSync(new URL("../fixtures/editor-grammars/oxia.json", import.meta.url), "utf8");
    expect(engine?.editor.language.tokenizerData).toEqual(JSON.parse(fixture));
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    // The editor's write path is absent: the stub holds only reads, so no write RPC can be called.
    const editor = engine?.safeguards.writePaths.editor as { proof?: { module: string; symbol: string } } | undefined;
    const proof = editor?.proof;
    expect(proof).toEqual({ module: "src/grpc-client.ts", symbol: "allowlistedServices" });
    if (proof === undefined) throw new Error("The manifest states no proof for the editor's write path.");
    const exported = (await import(`../../${proof.module}`)) as Record<string, unknown>;
    expect(typeof exported[proof.symbol]).toBe("function");
  });

  test("the compatibility names the two server images the replayed captures were recorded on, by their digests", () => {
    // The captures' README records the image each set was recorded on, by its digest.
    const readme = readFileSync(new URL("../fixtures/oxia/README.md", import.meta.url), "utf8");
    for (const tested of manifest.compatibility[0]?.tested ?? []) {
      if (tested.image === undefined) throw new Error(`The tested version ${tested.version} names no image.`);
      expect(readme).toContain(`\`oxia/oxia:${tested.version}@${tested.image.digest}\``);
    }
    expect(manifest.compatibility).toEqual([
      {
        engine: "oxia",
        product: "Oxia",
        versions: { kind: "list", list: ["0.16.10", "0.17.1"] },
        tested: [
          {
            version: "0.16.10",
            image: {
              repository: "oxia/oxia",
              digest: "sha256:da5133e862715b2ea03aada42593d0cb16b7b079bbba2035f82b870a3ccfb322",
            },
          },
          {
            version: "0.17.1",
            image: {
              repository: "oxia/oxia",
              digest: "sha256:165bf4f3803153f23be3ba699f6430ab1463cdeaa46e341ff32c3eaed0d1b7d6",
            },
          },
        ],
      },
    ]);
  });
});
