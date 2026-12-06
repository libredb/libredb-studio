/**
 * The package's manifest, libredb-provider.json: OPC UA's declaration, its object model, its grants, its state
 * directory and the calls its record serves, read as the SDK's validator reads it and held to the legacy declaration,
 * register row and capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (56e22a764), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/opcua.json, `legacy-register-row.json`
 * is OPC UA's row of packages/grant-register/src/register.json, and `legacy-capabilities.json` is what the legacy
 * `OpcuaProvider` answered from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's core, so
 * the move's every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { OPCUA_HOST_ENDPOINT_SCHEMES } from "../../src/constants";
import record from "../../src/index";
import { OPCUA_KEY_SCAN } from "../../src/key-scan";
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
  test("the manifest validates with the SDK's validator for the one engine opcua", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["opcua"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its grants, its object model
    // and its presentation, the editor write path's proof, which names the package's own read request module, and
    // opcuaread, which the legacy leg stated in Studio's code and the package states as data; and that the connection's
    // host is an endpoint URL, which the legacy provider read in its own code and the manifest states for core to read.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/hostEndpoint (added)",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    expect(legacyDeclaration.safeguards.writePaths.editor.proof.module).toBe(
      "src/lib/db/providers/industrial/opcua/read-request.ts",
    );
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect(engine?.statementLanguageData?.name).toBe("opcuaread");
  });

  test("the manifest states that the host is an endpoint URL of opc.tcp with the default port 4840, the schemes the package's endpoint reader reads with", () => {
    expect(engine?.connection.hostEndpoint).toEqual({ schemes: [{ scheme: "opc.tcp", defaultPort: 4840 }] });
    expect(engine?.connection.hostEndpoint?.schemes).toEqual([...OPCUA_HOST_ENDPOINT_SCHEMES]);
  });

  test("the grants equal the legacy register row's but the digest of the package's own language data, and the reasons but that digest's own and the two that named Studio's files", () => {
    const stated = engine?.grants;
    if (stated === undefined || engine?.statementLanguageData == null)
      throw new Error("The manifest states no grants or no language data.");
    // The digest is the SHA-256 of the language data's canonical text, as Studio's register census and its
    // providers:key command hash an engine that states no console as data.
    const digest = createHash("sha256")
      .update(canonicalJsonText(engine.statementLanguageData, "statement language"))
      .digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but two: writeReach names the package's own client where the legacy reason named
    // the provider's file in Studio's tree, and statementRead names the package's own document where the legacy reason
    // named a section of Studio's. The digest's own reason names what its review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    const legacyReasons = legacyRow.reasons as Record<string, string>;
    const packageDoc = "packages/provider-opcua/docs/opcua.md";
    expect(reasons).toEqual({
      ...legacyReasons,
      writeReach: legacyReasons.writeReach.replace("src/lib/db/providers/industrial/opcua/client.ts", "src/client.ts"),
      statementRead: legacyReasons.statementRead.replace(
        "docs/providers/opcua.md section 15",
        `${packageDoc}, "Agent mode and MCP"`,
      ),
    });
    for (const name of ["writeReach", "statementRead"]) {
      expect(reasons[name]).not.toBe(legacyReasons[name]);
      expect(reasons[name]).not.toContain("src/lib");
    }
    expect(reasons.statementRead).toContain(packageDoc);
    expect(reviewed).toStartWith("OPC UA: the provider's structural closed seam");
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
    expect(stated.grants.hostPathFields).toEqual(engine?.connection.hostPathFields as never);
  });

  test("the object model is the legacy capabilities' node kind with no container level, and its key scan the legacy walk one level at a time", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(
      objects.objectKinds.map(
        ({ id, role, enumeratedBy, label, labelPlural, hasColumns, hasSource, sourceLanguage }) => ({
          id,
          role,
          enumeratedBy,
          label,
          labelPlural,
          hasColumns,
          hasSource,
          sourceLanguage,
        }),
      ),
    ).toEqual(legacy.objectKinds as never);
    // Nothing of a node takes a row write or a source edit: the package's client reads only.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
    // The legacy walk is one level at a time, its levels an empty declaration; the SDK's shape states the same walk as
    // levels: true, every other spelling the legacy one, and it is the shape the package's walk answers to.
    const { levels, ...spellings } = legacy.keyScan;
    expect(levels).toEqual({});
    expect(objects.keyScan).toEqual({ ...spellings, levels: true } as never);
    expect(objects.keyScan).toEqual(OPCUA_KEY_SCAN);
    expect(legacy.keyScan).toEqual({
      defaultCount: 200,
      maxCount: 1000,
      separator: "/",
      cursor: "opaque",
      pattern: "prefix",
      totalScope: "none",
      levels: {},
    });
  });

  test("the manifest states the PKI state directory and declares its variable", () => {
    // The host resolves the root from the same variable and name the legacy facets row declared, so a deployment's
    // existing directory is the package's: nothing migrates.
    expect(manifest.runtime.stateDirectory).toEqual({ name: "opcua-pki", environment: "LIBREDB_OPCUA_PKI_ROOT" });
    expect(manifest.runtime.env?.map((declared) => declared.name)).toEqual([
      "LIBREDB_OPCUA_PKI_ROOT",
      "NODEOPCUA_CLIENT_FORCE_ENDPOINT_DISCOVERY",
    ]);
    expect(engine?.connection.hostPathFields).toEqual(["clientCertificatePath", "clientPrivateKeyPath"]);
  });

  test("the calls offer the source, the key scan and the overview", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "not-offered", source: "offered", keyScan: "offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer !== "not-offered")
      .map(([panel]) => panel);
    expect(offered).toEqual(["overview"]);
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    // The editor's write path is absent here, so its evidence is the proof form: the console's read request reader.
    const editor = engine?.safeguards.writePaths.editor as { proof?: { module: string; symbol: string } } | undefined;
    const proof = editor?.proof;
    expect(proof).toEqual({ module: "src/read-request.ts", symbol: "readRequest" });
    if (proof === undefined) throw new Error("The manifest states no proof for the editor's write path.");
    const exported = (await import(`../../${proof.module}`)) as Record<string, unknown>;
    expect(typeof exported[proof.symbol]).toBe("function");
  });

  test("the compatibility names the one server image the package's compose file pins, by its digest, and so declares no relative", () => {
    // tests/fixtures/docker/compose-service.yml pins mcr.microsoft.com/iotedge/opc-plc:2.15.10 at this digest, the image
    // every capture under tests/fixtures/opcua was taken from; tests/unit/docker-kit.test.ts holds the two to one image.
    // The product is the engine's own display name: a product of another name is read as a wire-compatible relative,
    // which Studio's login line lists beside the engines, and the legacy engine had none. OPC PLC is the fixture server,
    // named by its image and its version.
    expect(engine?.displayName).toBe("OPC UA");
    expect(manifest.compatibility?.[0]?.product).toBe(engine?.displayName);
    expect(manifest.compatibility).toEqual([
      {
        engine: "opcua",
        product: "OPC UA",
        versions: { kind: "list", list: ["2.15.10"] },
        tested: [
          {
            version: "2.15.10",
            image: {
              repository: "mcr.microsoft.com/iotedge/opc-plc",
              digest: "sha256:28bbdaa2e8781fe3b8bda1bbd2d4ebe0ad5bcb1fbb83f69c74b8a92efa7fe75c",
            },
          },
        ],
      },
    ]);
  });

  test("the entry's record carries the function table its manifest names", () => {
    expect(checkProviderModule(record)).toEqual([]);
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "opcuaAgentRequest" },
      { slot: "/connection/connectionString/seedCheck", name: "seedCheck" },
    ]);
    expect(Object.keys(record.functions?.opcua ?? {}).sort()).toEqual(["opcuaAgentRequest", "seedCheck"]);
  });
});
