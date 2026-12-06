/**
 * The package's manifest, libredb-provider.json: etcd's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration, register row and capabilities
 * it was composed from.
 *
 * The three legacy texts are copied under tests/fixtures from Studio's tree at b81f9b324, as Studio held them:
 * `legacy-declaration.json` is src/lib/db/engine-declarations/etcd.json, `legacy-register-row.json` is etcd's row of
 * packages/grant-register/src/register.json, and `legacy-capabilities.json` is what the legacy `EtcdProvider` answered
 * from `getCapabilities()` and `getLabels()`. The package imports nothing of Studio's core, so the move's every
 * difference is stated here against those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkProviderModule, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { etcdConfirmation } from "../../src/confirmation";
import record from "../../src/index";
import { readEtcdAgentRequest } from "../../src/language";
import { ETCD_SCHEMA_REFRESH_PATTERN } from "../../src/lexer";
import { etcdSeedCheck } from "../../src/seed-check";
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
  test("the manifest validates with the SDK's validator for the one engine etcd", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["etcd"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: its editor tokenizer, its grants,
    // its object model and its presentation, the three write paths' gates, which name the package's own write policy
    // module, etcdctl as data, which Studio's agent leg and the confirmation gate's vocabulary row stated in code, and
    // the dialect's request functions, which Studio's generator table named.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/editor/dialect/requestFunctions (added)",
      "/editor/language/tokenizerData (added)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/safeguards/writePaths/editor/gate/module",
      "/safeguards/writePaths/maintenance/gate/module",
      "/safeguards/writePaths/objectEdit/gate/module",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    // Each gate keeps the legacy symbol and names the package's module of the same name.
    const legacyPaths = legacyDeclaration.safeguards.writePaths;
    const paths = engine?.safeguards.writePaths as unknown as typeof legacyPaths;
    for (const name of ["editor", "objectEdit", "maintenance"] as const) {
      expect(legacyPaths[name].gate.module).toBe("src/lib/db/providers/keyvalue/etcd/write-policy.ts");
      expect(paths[name]).toEqual({
        reach: "gated",
        gate: { module: "src/write-policy.ts", symbol: legacyPaths[name].gate.symbol },
      });
    }
    expect(paths.transaction).toEqual(legacyPaths.transaction);
    // The dialect names no generator of Studio's table.
    expect(engine?.editor.dialect?.generators).toBeNull();
    // The legacy provider answers no caution at open and states no credential warning, so the manifest states none.
    expect(engine?.cautions).toBeUndefined();
    expect(engine?.connection.credentialWarnings).toEqual([]);
  });

  test("the grants equal the legacy register row, and the reasons but the three that named Studio's files or a document, but the digest of the package's own language data and its reason", () => {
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
    // The reasons are the legacy row's but three, which named the legacy provider's modules or its parked document
    // and now name the package's own modules; the digest's own reason names what its review covered.
    const { languageSha256: reviewed, ...reasons } = stated.reasons as Record<string, string>;
    const named = ["writeReach", "statementRead", "decidesAlone"] as const;
    const others = (all: Record<string, string>) =>
      Object.fromEntries(Object.entries(all).filter(([claim]) => !(named as readonly string[]).includes(claim)));
    expect(others(reasons)).toEqual(others(legacyRow.reasons as Record<string, string>));
    for (const claim of named) {
      const reason = reasons[claim] as string;
      expect({ claim, legacy: reason === (legacyRow.reasons as Record<string, string>)[claim] }).toEqual({
        claim,
        legacy: false,
      });
      expect(reason).not.toMatch(/src\/lib|docs\/|`write-policy\.ts`|The provider's guard\.ts/);
      expect(reason).toMatch(/\(src\/[a-z-]+\.ts/);
    }
    expect(reviewed).toStartWith("etcd: the provider's gRPC client holds a closed allowlist of 20 RPCs, never Put");
    expect(stated.grants.writeReach).toBe("guarded");
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
  });

  test("the function table holds the seed check, the confirmation reader, the request reader and the dialect's two request functions the manifest names, and nothing else", () => {
    const { names, unread } = readFunctionSlots(engine as NonNullable<typeof engine>);
    expect(unread).toEqual([]);
    expect([...names].sort((a, b) => (a.slot < b.slot ? -1 : 1))).toEqual([
      { slot: "/connection/connectionString/seedCheck", name: "seedCheck" },
      { slot: "/editor/dialect/requestFunctions/select", name: "etcdSelectQuery" },
      { slot: "/editor/dialect/requestFunctions/table", name: "etcdTableQuery" },
      { slot: "/statementLanguageData/agent/request/reader", name: "etcdAgentRequest" },
      { slot: "/statementLanguageData/confirmation/function", name: "etcdConfirmation" },
    ]);
    expect(Object.keys(record.functions?.etcd ?? {}).sort()).toEqual([
      "etcdAgentRequest",
      "etcdConfirmation",
      "etcdSelectQuery",
      "etcdTableQuery",
      "seedCheck",
    ]);
    expect(record.functions?.etcd?.etcdAgentRequest).toBe(readEtcdAgentRequest);
    expect(record.functions?.etcd?.etcdConfirmation).toBe(etcdConfirmation);
    expect(record.functions?.etcd?.seedCheck).toBe(etcdSeedCheck);
    expect(checkProviderModule(record)).toEqual([]);
  });

  test("the refresh pattern is the legacy capabilities' pattern, built by the lexer, with the flag Studio compiles it with", () => {
    // The legacy provider declared it in code (`schemaRefreshPattern`), so the legacy declaration states none.
    expect(engine?.editor.schemaRefresh).toEqual({ source: ETCD_SCHEMA_REFRESH_PATTERN, flags: "i" });
    expect(ETCD_SCHEMA_REFRESH_PATTERN).toBe(legacyCapabilities.capabilities.schemaRefreshPattern);
    expect(ETCD_SCHEMA_REFRESH_PATTERN.length).toBeLessThanOrEqual(2_048);
  });

  test("the object model, its key scan included, is the legacy capabilities' model", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual([]);
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerPathShapes).toBe("exact");
    expect(objects.declaresForeignKeys).toBe(false);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.tablesAreDerivedGroupings).toBe(true);
    expect(objects.tablesAreDerivedGroupings).toBe(legacy.tablesAreDerivedGroupings);
    expect(objects.agentWalkScope).toBeNull();
    // Each legacy kind's stated members, as the manifest states them; an absent legacy member reads as the manifest's
    // null or false.
    const stated = new Set([
      "id",
      "role",
      "label",
      "labelPlural",
      "hasColumns",
      "countIsListing",
      "enumeratedBy",
      "hasSource",
      "sourceLanguage",
      "acceptsSourceEdits",
    ]);
    for (const legacyKind of legacy.objectKinds) {
      expect(Object.keys(legacyKind).every((member) => stated.has(member))).toBe(true);
    }
    expect(
      objects.objectKinds.map((kind) => {
        const legacyKind = legacy.objectKinds.find((candidate) => candidate.id === kind.id) as
          | Record<string, unknown>
          | undefined;
        return Object.fromEntries(
          [...stated]
            .filter((member) => legacyKind !== undefined && Object.hasOwn(legacyKind, member))
            .map((member) => [member, (kind as unknown as Record<string, unknown>)[member]]),
        );
      }),
    ).toEqual(legacy.objectKinds as never);
    for (const kind of objects.objectKinds) {
      const legacyKind = legacy.objectKinds.find((candidate) => candidate.id === kind.id) as Record<string, unknown>;
      expect(kind.hasColumns).toBe(legacyKind.hasColumns === true);
      expect(kind.countIsListing).toBe(legacyKind.countIsListing === true);
      expect(kind.hasSource).toBe(legacyKind.hasSource === true);
      expect(kind.enumeratedBy).toBe((legacyKind.enumeratedBy as never) ?? null);
      expect(kind.acceptsRowWrites).toBe(false);
    }
    // Only a key takes a source edit, the guarded value edit.
    expect(objects.objectKinds.filter((kind) => kind.acceptsSourceEdits).map((kind) => kind.id)).toEqual(["key"]);
    // The Keys panel pages with an opaque cursor and counts the walk it ran, as the legacy key scan states.
    expect(objects.keyScan).toEqual(legacy.keyScan as never);
    expect(objects.keyScan).toEqual({
      defaultCount: 500,
      maxCount: 1000,
      separator: "/",
      cursor: "opaque",
      pattern: "prefix",
      totalScope: "walk",
    });
  });

  test("the calls offer the console with readOnly and cancel, the tree, Source, the key scan, the object edit, maintenance run and the monitoring panel, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "offered", edit: "offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    // The maintenance run serves the legacy operations, and the panel the legacy facets.
    expect(engine?.facets.maintenance).toEqual(legacyCapabilities.capabilities.maintenanceOperations as never);
    expect(engine?.facets.maintenance).toEqual(["compact", "defragment", "disarm"]);
    const offered = Object.entries(engine?.facets.monitoring ?? {})
      .filter(([, offer]) => offer === "offered")
      .map(([facet]) => facet);
    expect(offered).toEqual(["overview", "tables", "storage"]);
  });

  test("the tokenizer is the legacy grammar fixture, byte for byte as data", () => {
    // tests/fixtures/editor-grammars/etcd.json is a byte copy of the grammar Studio compared with the legacy language
    // through its editor before the move (tests/unit/grammar.test.ts compares it with the package's lexer).
    const fixture = readFileSync(new URL("../fixtures/editor-grammars/etcd.json", import.meta.url), "utf8");
    expect(engine?.editor.language.tokenizerData).toEqual(JSON.parse(fixture));
    expect(engine?.editor.language.monacoId).toBe("etcd");
  });

  test("every write path's gate names an export of the package's own module", async () => {
    // The editor, the object edit and maintenance each reach etcd only past a gate of src/write-policy.ts, which the
    // build requires in the bundle (build-steps.mjs `requireGateModules`).
    const paths = engine?.safeguards.writePaths;
    const gates = [paths?.editor, paths?.objectEdit, paths?.maintenance].map((path) =>
      path?.reach === "gated" ? path.gate : undefined,
    );
    expect(gates).toEqual([
      { module: "src/write-policy.ts", symbol: "refuseBeforeSend" },
      { module: "src/write-policy.ts", symbol: "refuseReadOnly" },
      { module: "src/write-policy.ts", symbol: "refuseReadOnly" },
    ]);
    const exported = await Promise.all(
      gates.map(async (gate) => {
        if (gate === undefined) throw new Error("The manifest states no gate for one of the three write paths.");
        const exports = (await import(`../../${gate.module}`)) as Record<string, unknown>;
        return typeof exports[gate.symbol];
      }),
    );
    expect(exported).toEqual(["function", "function", "function"]);
  });

  test("the compatibility entry names etcd 3.7.2 at the image digest its captures name", () => {
    // The captures' README records the image every service set was recorded on, by its digest.
    const readme = readFileSync(new URL("../fixtures/etcd/README.md", import.meta.url), "utf8");
    for (const tested of manifest.compatibility[0]?.tested ?? []) {
      if (tested.image === undefined) throw new Error(`The tested version ${tested.version} names no image.`);
      expect(readme).toContain(`| \`${tested.image.repository}:v${tested.version}\` | \`${tested.image.digest}\` |`);
    }
    expect(manifest.compatibility).toEqual([
      {
        engine: "etcd",
        product: "etcd",
        versions: { kind: "list", list: ["3.7.2"] },
        tested: [
          {
            version: "3.7.2",
            image: {
              repository: "gcr.io/etcd-development/etcd",
              digest: "sha256:7c6c239825d00e3f6328a69caafd54be92063acf0c2ce78b8394699f52b75dc3",
            },
          },
        ],
      },
    ]);
  });
});
