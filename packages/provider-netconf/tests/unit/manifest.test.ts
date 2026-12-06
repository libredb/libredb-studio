/**
 * The package's manifest, libredb-provider.json: NETCONF's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and
 * capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree as Studio held them at afbd39ad6:
 * `legacy-declaration.json` is src/lib/db/engine-declarations/netconf.json, `legacy-register-row.json` is NETCONF's row
 * of packages/grant-register/src/register.json, and `legacy-capabilities.json` is what the legacy `NetconfProvider`
 * answered from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's core, so the move's
 * every difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { readNetconfAgentRequest } from "../../src/language";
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
  test("the manifest validates with the SDK's validator for the one engine netconf", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["netconf"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its grants, its object model
    // and its presentation, the editor write path's proof, which names the package's own request builder, and its
    // statement language, which the legacy language leg stated in code, and the tree click's request, which the legacy
    // generator wrote in code. The connection, the host key pin it declares
    // for itself and the SSH tunnel's offer included, is the declaration's own. The metadata-only operations are not:
    // the legacy declaration stated the withheld report's columns, which no legacy read was held to, and Studio's host
    // holds a package's every read-only answer to them, which would withhold every agent read.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect/requestFunctions (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/metadataOnly",
      "/safeguards/writePaths/editor/proof/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    expect(legacyDeclaration.statementLanguageData).toBeNull();
  });

  test("the grants equal the legacy register row, and the reasons but the two that named Studio's files, but the digest of the package's own language data and its reason", () => {
    const stated = engine?.grants;
    const data = engine?.statementLanguageData;
    if (stated === undefined || data == null) throw new Error("The manifest states no grants or no language data.");
    // NETCONF states no console data, so the digest is the SHA-256 of the language data's canonical text alone, as
    // Studio's register census and its providers:key command hash an engine without a console.
    expect(engine?.editor.language.consoleData).toBeUndefined();
    const digest = createHash("sha256").update(canonicalJsonText(data, "statement language")).digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but two: writeReach names the package's own request builder where the legacy
    // reason named the provider's file in Studio's tree, and exposable names the package's own document where the legacy
    // reason named a section of Studio's. The digest's own reason names what its review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    const legacyReasons = legacyRow.reasons as Record<string, string>;
    const packageDoc = "packages/provider-netconf/docs/netconf.md";
    expect(reasons).toEqual({
      ...legacyReasons,
      writeReach: legacyReasons.writeReach.replace(
        "src/lib/db/providers/network/netconf/requests.ts",
        "src/requests.ts",
      ),
      exposable: legacyReasons.exposable.replace("docs/providers/netconf.md 6.3", `${packageDoc}, "Agent mode"`),
    });
    for (const name of ["writeReach", "exposable"]) {
      expect(reasons[name]).not.toBe(legacyReasons[name]);
      expect(reasons[name]).not.toContain("src/lib");
    }
    expect(reasons.exposable).toContain(packageDoc);
    expect(reviewed).toContain("src/requests.ts");
    expect(reviewed).toContain("src/agent-client.ts");
    // The agent names the language the grant names and the data states.
    expect(data.name).toBe("netconfrpc");
    expect(stated.grants.statementLanguage).toBe("netconfrpc");
    expect(engine?.agent.statementLanguage).toBe("netconfrpc");
    // The host key pin is identity, as the legacy row classed it.
    expect(stated.grants.connectionFieldClasses).toEqual([{ field: "hostKeyFingerprint", class: "identity" }]);
  });

  test("the object model states the datastore and module levels, the node and key kinds and a key walk one level at a time, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerLevels.map((level) => level.label)).toEqual(["Datastore", "Module"]);
    expect(objects.tablesAreDerivedGroupings).toBe(legacy.tablesAreDerivedGroupings);
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(
      objects.objectKinds.map(
        ({ id, role, label, labelPlural, hasColumns, hasSource, sourceLanguage, enumeratedBy }) => ({
          id,
          role,
          label,
          labelPlural,
          hasColumns,
          hasSource,
          sourceLanguage,
          ...(enumeratedBy === null ? {} : { enumeratedBy }),
        }),
      ),
    ).toEqual(legacy.objectKinds.map((kind) => ({ hasColumns: false, ...kind })) as never);
    // Neither kind accepts a source edit or a row write: the package sends no write.
    expect(objects.objectKinds.every((kind) => !kind.acceptsSourceEdits && !kind.acceptsRowWrites)).toBe(true);
    // The key walk is the legacy one, but served on the SDK's levels: a YANG tree is browsed one level at a time, which
    // is the only walk the legacy key browser served.
    const { levels: legacyLevels, ...legacyScan } = legacy.keyScan;
    expect(legacyLevels).toEqual({});
    expect(objects.keyScan).toEqual({ ...legacyScan, levels: true } as never);
  });

  test("the calls offer console execute with readOnly, the tree, Source, the key scan and the overview panel, and nothing else", () => {
    // No `offset`: a console read answers its rows in one result, up to its limit, as the legacy provider did.
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "offered" },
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
    expect(legacyProof.module).toBe("src/lib/db/providers/network/netconf/requests.ts");
    const proof = (engine?.safeguards.writePaths.editor as { proof?: unknown } | undefined)?.proof;
    expect(proof).toEqual({ module: "src/requests.ts", symbol: legacyProof.symbol });
    const requests = (await import("../../src/requests")) as Record<string, unknown>;
    expect(typeof requests[legacyProof.symbol]).toBe("function");
  });

  test("the entry's record carries the function table its manifest names", () => {
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "netconfAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "netconfTreeRequest" },
      { slot: "/editor/dialect/requestFunctions/select", name: "netconfTreeRequest" },
    ]);
    expect(Object.keys(record.functions?.netconf ?? {}).sort()).toEqual(["netconfAgentRequest", "netconfTreeRequest"]);
    expect(record.functions?.netconf?.netconfAgentRequest).toBe(readNetconfAgentRequest);
  });

  test("the SSH tunnel is offered and granted", () => {
    // A NETCONF session runs over SSH to TCP port 830, which core's tunnel forwards, so the tunnel is offered and the
    // grant refuses nothing (a null refusal is the grant).
    expect(engine?.connection.sshTunnel).toEqual({ offered: true });
    expect(engine?.grants?.grants.sshTunnel).toBeNull();
    expect(legacyRow.grants.sshTunnel).toBeNull();
    // No TLS applies: the session's security is SSH's, with the device's host key pinned.
    expect(engine?.connection.tls.modes).toEqual([]);
  });

  test("the compatibility entry names the NETCONF server the fixture builds", () => {
    // The product is the protocol, as the engine's display name says, so the package declares no wire-compatible
    // relative; the versions are NETCONF's two base versions, whose framings the session speaks, and the tested one is
    // the base the fixture negotiates. The note names the server and the four tarballs the fixture builds it from.
    expect(engine?.displayName).toBe("NETCONF");
    expect(manifest.compatibility).toEqual([
      {
        engine: "netconf",
        product: "NETCONF",
        versions: { kind: "list", list: ["1.0", "1.1"] },
        tested: [{ version: "1.1" }],
        notes: [
          "Tested against Netopeer2 2.8.7 with libnetconf2 4.4.10, libyang 5.8.6 and sysrepo 5.1.0, an image the fixture builds from those four source tarballs, each verified by its SHA-256.",
        ],
      },
    ]);
  });
});
