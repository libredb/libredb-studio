/**
 * The package's manifest, libredb-provider.json: SNMP's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and
 * capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree as Studio held them at d2654e78b:
 * `legacy-declaration.json` is src/lib/db/engine-declarations/snmp.json, `legacy-register-row.json` is SNMP's row of
 * packages/grant-register/src/register.json, and `legacy-capabilities.json` is what the legacy `SnmpProvider`
 * answered from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's core, so the move's
 * every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { readSnmpAgentRequest } from "../../src/language";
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
  test("the manifest validates with the SDK's validator for the one engine snmp", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["snmp"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its grants, its object model
    // and its presentation, the editor write path's proof, which names the package's own statement grammar, and the
    // snmpget language the legacy agent leg stated in code, and the dialect's request functions, which name the package's
    // own tree click where the legacy generators were Studio's code. The connection, the SSH tunnel's refusal included, is the
    // declaration's own.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect/requestFunctions (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/proof/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
  });

  test("the grants equal the legacy register row, and the reasons but the four that named Studio's files, but the digest of the package's own language data and its reason", () => {
    const stated = engine?.grants;
    const data = engine?.statementLanguageData;
    if (stated === undefined || data == null) throw new Error("The manifest states no grants or no language data.");
    // SNMP states no console data, so the digest is the SHA-256 of the language data's canonical text alone, as
    // Studio's register census and its providers:key command hash an engine without a console.
    expect(engine?.editor.language.consoleData).toBeUndefined();
    const digest = createHash("sha256").update(canonicalJsonText(data, "statement language")).digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but four: writeReach names the package's own valve where the legacy reason named
    // the provider's file in Studio's tree, and statementRead, readsSqlText and decidesAlone name the package's own
    // document where the legacy reasons named sections of Studio's. The digest's own reason names what its review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    const legacyReasons = legacyRow.reasons as Record<string, string>;
    const packageDoc = "packages/provider-snmp/docs/snmp.md";
    expect(reasons).toEqual({
      ...legacyReasons,
      writeReach: legacyReasons.writeReach.replace("src/lib/db/providers/network/snmp/valve.ts", "src/valve.ts"),
      statementRead: legacyReasons.statementRead.replace(
        "docs/providers/snmp.md section 14",
        `${packageDoc}, "Agent mode and MCP"`,
      ),
      readsSqlText: legacyReasons.readsSqlText.replace(
        "docs/providers/snmp.md, section 1.1",
        `${packageDoc}, "Console execute"`,
      ),
      decidesAlone: legacyReasons.decidesAlone.replace(
        "docs/providers/snmp.md, section 5.3",
        `${packageDoc}, "Read-only"`,
      ),
    });
    for (const name of ["writeReach", "statementRead", "readsSqlText", "decidesAlone"]) {
      expect(reasons[name]).not.toBe(legacyReasons[name]);
      expect(reasons[name]).not.toContain("src/lib");
    }
    for (const name of ["statementRead", "readsSqlText", "decidesAlone"]) expect(reasons[name]).toContain(packageDoc);
    expect(reviewed).toStartWith(
      "SNMP: the provider's structural closed table: the agent's client holds the Get, GetNext and GetBulk requests alone",
    );
    expect(reviewed).toEndWith("and the language states no console data.");
    expect(stated.grants.statementLanguage).toBe(data.name);
    expect(engine?.agent.statementLanguage).toBe("snmpget");
  });

  test("snmpget names snmp, the agent's name for the only read command language SNMP runs", () => {
    // The fence tag Studio reads an snmpget block by is the manifest's fence alias, and the language the grant and the
    // agent name is the data's.
    expect(engine?.editor.fenceAliases).toEqual(["snmpget"]);
    expect(engine?.agent.statementLanguage).toBe("snmpget");
    expect(engine?.statementLanguageData?.name).toBe("snmpget");
    expect(engine?.grants?.grants.statementLanguage).toBe("snmpget");
  });

  test("the entry's record carries the function table its manifest names", () => {
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "snmpAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "snmpTreeRequest" },
      { slot: "/editor/dialect/requestFunctions/select", name: "snmpTreeRequest" },
    ]);
    expect(Object.keys(record.functions?.snmp ?? {}).sort()).toEqual(["snmpAgentRequest", "snmpTreeRequest"]);
    expect(record.functions?.snmp?.snmpAgentRequest).toBe(readSnmpAgentRequest);
    expect(checkProviderModule(record)).toEqual([]);
  });

  test("the object model states no container level, tables and scalar groups as relations the MIB derives, and no foreign keys, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.tablesAreDerivedGroupings).toBe(true);
    expect(objects.tablesAreDerivedGroupings).toBe(legacy.tablesAreDerivedGroupings);
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.keyScan).toBeNull();
    expect(
      objects.objectKinds.map(({ id, label, labelPlural, role, hasColumns }) => ({
        id,
        label,
        labelPlural,
        role,
        hasColumns,
      })),
    ).toEqual(legacy.objectKinds as never);
    // A table or a scalar group has columns and nothing else: no source, no row write.
    expect(objects.objectKinds.every((kind) => !kind.hasSource && !kind.acceptsRowWrites)).toBe(true);
  });

  test("the calls offer console execute with readOnly, the tree and the overview panel, and nothing else", () => {
    // No `offset`: a console read answers every instance it reached in one result, as the legacy provider did.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "not-offered", keyScan: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    // The one panel is the overview; every other monitoring facet is not offered, as the declaration stated.
    const monitoring = engine?.facets.monitoring ?? {};
    expect(Object.entries(monitoring).filter(([, offer]) => offer === "offered")).toEqual([["overview", "offered"]]);
    expect(engine?.facets.maintenance).toEqual([]);
    // An absent refresh pattern re-reads the tree after no statement, as the legacy "(?!)" did.
    expect(legacyCapabilities.capabilities.schemaRefreshPattern).toBe("(?!)");
    expect(engine?.editor.schemaRefresh).toBeUndefined();
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    const legacyProof = legacyCapabilities.capabilities.writeReach.editor.proof;
    expect(legacyProof.module).toBe("src/lib/db/providers/network/snmp/statement.ts");
    const proof = (engine?.safeguards.writePaths.editor as { proof?: unknown } | undefined)?.proof;
    expect(proof).toEqual({ module: "src/statement.ts", symbol: legacyProof.symbol });
    const statement = (await import("../../src/statement")) as Record<string, unknown>;
    expect(typeof statement[legacyProof.symbol]).toBe("function");
  });

  test("the SSH tunnel is refused with the legacy sentence, since SNMP travels as UDP", () => {
    const sentence =
      "SNMP does not run through an SSH tunnel: the tunnel forwards TCP, and SNMP reads travel as UDP datagrams. Turn the tunnel off.";
    expect(engine?.connection.sshTunnel).toEqual({ offered: false, refusal: sentence });
    expect(engine?.grants?.grants.sshTunnel).toBe(sentence);
    expect(legacyRow.grants.sshTunnel).toBe(sentence);
    // No TLS applies to a UDP datagram, so no mode is offered.
    expect(engine?.connection.tls.modes).toEqual([]);
  });

  test("the compatibility entry's product is the engine's own name, and its note names the Net-SNMP agent the fixture builds by its base image's digest", () => {
    // The product is the engine's own display name: a product of another name is read as a wire-compatible relative,
    // which Studio's login line lists beside the engines, and the legacy engine had none. The fixture is built from a
    // pinned base rather than pulled as an image, so the tested version names no image and the note names the agent
    // and the base by its digest.
    expect(engine?.displayName).toBe("SNMP");
    expect(manifest.compatibility).toEqual([
      {
        engine: "snmp",
        product: "SNMP",
        versions: { kind: "list", list: ["5.9.4"] },
        tested: [{ version: "5.9.4" }],
        notes: [
          "Tested against Net-SNMP snmpd 5.9.4+dfsg-2+deb13u1 on debian:trixie-slim pinned by digest sha256:a29215f6a35e51e22adffa17f89e9d2ef06214e64a2bad10d765c46aea49f11f, an image the fixture builds.",
        ],
      },
    ]);
  });
});
