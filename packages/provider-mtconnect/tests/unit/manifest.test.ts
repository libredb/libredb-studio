/**
 * The package's manifest, libredb-provider.json: MTConnect's declaration, its object model, its grants and the calls
 * its record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and
 * capabilities it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at the parent of the move (b2bb8d028), as
 * Studio held them: `legacy-declaration.json` is src/lib/db/engine-declarations/mtconnect.json,
 * `legacy-register-row.json` is MTConnect's row of packages/grant-register/src/register.json, and
 * `legacy-capabilities.json` is what the legacy `MTConnectProvider` answered from `getCapabilities()` and `getLabels()`,
 * with its console dialect and routes. The package imports nothing of Studio's core, so the move's every difference is
 * stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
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
  test("the manifest validates with the SDK's validator for the one engine mtconnect", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["mtconnect"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: the tree click's request
    // functions, its grants, its object model and its presentation, the editor write path's proof, which names the
    // package's own route table, and mtconnectread as data, which the legacy language leg stated in code. The console
    // data is already the declaration's and stays byte equal.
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

  test("the grants equal the legacy register row, and the reasons but the writeReach module, the statementRead doc and the digest's coverage, but the digest of the package's own language data", () => {
    const stated = engine?.grants;
    const consoleData = engine?.editor.language.consoleData;
    if (stated === undefined || engine?.statementLanguageData == null || consoleData === undefined)
      throw new Error("The manifest states no grants, no language data or no console data.");
    // The digest is the SHA-256 of the canonical text of the language data and the console data together, as Studio's
    // register census and its providers:key command hash an engine that states a console as data, so a route class is
    // part of what the grant reviewed.
    const digest = createHash("sha256")
      .update(
        canonicalJsonText({ statementLanguageData: engine.statementLanguageData, consoleData }, "statement language"),
      )
      .digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    // The reasons are the legacy row's but two: writeReach names the package's route table and statementRead the
    // package's doc, in place of the legacy provider's module and doc. The digest's own reason names what its review
    // covered, the console data's route classes among it.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    expect(reasons).toEqual({
      ...legacyRow.reasons,
      writeReach: legacyRow.reasons.writeReach.replace(
        "src/lib/db/providers/industrial/mtconnect/routes.ts",
        "src/routes.ts",
      ),
      statementRead: legacyRow.reasons.statementRead.replace(
        "docs/providers/mtconnect.md section 14",
        'packages/provider-mtconnect/docs/mtconnect.md, "Agent mode and MCP"',
      ),
    });
    expect(reasons.writeReach).not.toBe(legacyRow.reasons.writeReach);
    expect(reasons.statementRead).not.toBe(legacyRow.reasons.statementRead);
    for (const reason of Object.values(stated.reasons as Record<string, string>))
      expect(reason).not.toContain("src/lib/");
    expect(reviewed).toStartWith(
      "MTConnect: the provider's structural closed route table: nine routes, every one a GET",
    );
    expect(reviewed).toEndWith(
      " The reviewed digest covers the console data with the language data: the console's nine route classes, each a read.",
    );
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
  });

  test("the object model states the device level, the three kinds and no foreign keys, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([{ id: "schema", label: "Device", labelPlural: "Devices" }]);
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.agentWalkScope).toBeNull();
    // The legacy capabilities leave a kind's defaults out (no source, no language, a count that is no listing).
    type LegacyKind = { hasSource?: boolean; sourceLanguage?: string; countIsListing?: boolean } & Record<
      string,
      unknown
    >;
    expect(
      objects.objectKinds.map(
        ({ id, role, label, labelPlural, hasColumns, hasSource, sourceLanguage, countIsListing }) => ({
          id,
          role,
          label,
          labelPlural,
          hasColumns,
          hasSource,
          sourceLanguage,
          countIsListing,
        }),
      ),
    ).toEqual(
      (legacy.objectKinds as LegacyKind[]).map((kind) => ({
        ...kind,
        hasSource: kind.hasSource ?? false,
        sourceLanguage: kind.sourceLanguage ?? null,
        countIsListing: kind.countIsListing ?? false,
      })) as never,
    );
    // Nothing of a device takes a row write or a source edit: the package is read only.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites && !kind.acceptsSourceEdits)).toBe(true);
  });

  test("the calls offer console execute with readOnly, the tree, the source and the overview panel, and nothing else", () => {
    // No cancel: the legacy provider had no cancel of a running request, so none is offered.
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
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer !== "not-offered")
      .map(([panel]) => panel);
    expect(offered).toEqual(["overview"]);
    expect(engine?.facets.maintenance).toEqual([]);
  });

  test("the editor write path's proof names an export of the package's own module", async () => {
    // The editor's write path is absent here, so its evidence is the proof form.
    const editor = engine?.safeguards.writePaths.editor as { proof?: { module: string; symbol: string } } | undefined;
    const proof = editor?.proof;
    expect(proof).toEqual({ module: "src/routes.ts", symbol: "MTC_ROUTES" });
    if (proof === undefined) throw new Error("The manifest states no proof for the editor's write path.");
    const exported = (await import(`../../${proof.module}`)) as Record<string, unknown>;
    expect(exported[proof.symbol]).toBeDefined();
  });

  test("the entry's record carries the function table its manifest names", () => {
    expect(checkProviderModule(record)).toEqual([]);
    const { names, unread } = readFunctionSlots(engine);
    expect(unread).toEqual([]);
    expect(names).toEqual([
      { slot: "/statementLanguageData/agent/request/reader", name: "mtconnectAgentRequest" },
      { slot: "/editor/dialect/requestFunctions/table", name: "mtconnectTreeRequest" },
      { slot: "/editor/dialect/requestFunctions/select", name: "mtconnectTreeRequest" },
    ]);
    expect(Object.keys(record.functions?.mtconnect ?? {}).sort()).toEqual([
      "mtconnectAgentRequest",
      "mtconnectTreeRequest",
    ]);
  });

  test("the compatibility names the agent image Studio's compose file pins, by its digest, and so declares no relative", () => {
    // The product is the engine's own display name: a product of another name is read as a wire-compatible relative,
    // which Studio's login line lists beside the engines, and the legacy engine had none.
    expect(engine?.displayName).toBe("MTConnect");
    expect(manifest.compatibility).toEqual([
      {
        engine: "mtconnect",
        product: engine?.displayName,
        versions: { kind: "list", list: ["2.8.0.4"] },
        tested: [
          {
            version: "2.8.0.4",
            image: {
              repository: "mtconnect/agent",
              digest: "sha256:c42f90850ab70d65ae5e73b14392b3041ed51065bd7bf287658db6f7260df641",
            },
          },
        ],
        notes: ["The tests also replay captures of the MTConnect Institute's public demo agent at 2.8.0.3."],
      },
    ]);
  });
});
