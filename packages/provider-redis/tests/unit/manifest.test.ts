/**
 * The package's manifest, libredb-provider.json: Redis's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it and held to the legacy declaration, register row, capabilities
 * and compatibility rows it was composed from.
 *
 * The four legacy texts are copied under tests/fixtures from Studio's tree at ee6a8a52f, as Studio held them, by a
 * tool run once: `legacy-declaration.json` is src/lib/db/engine-declarations/redis.json, byte for byte;
 * `legacy-register-row.json` is Redis's row of packages/grant-register/src/register.json; `legacy-capabilities.json` is
 * what the legacy `RedisProvider` answered from `getCapabilities()` and `getLabels()`; and `legacy-compatibility.json`
 * is the four rows of Studio's wire compatibility table (src/lib/db/compatibility.ts, `WIRE_COMPATIBLE_ENGINES`) served
 * through redis. The package imports nothing of Studio's core, so the move's every difference is stated here against
 * those copies.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyCompatibility from "../fixtures/legacy-compatibility.json" with { type: "json" };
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
  test("the manifest validates with the SDK's validator for the one engine redis", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["redis"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the manifest's engine equals the legacy declaration but the members the move states as data", () => {
    // Each difference is a fact the legacy provider stated in code or in the register: the paste's URL form, which
    // Studio's own paste reader for Redis read, its editor tokenizer, which the legacy Monarch grammar drew, the
    // schema refresh pattern of its capabilities, its grants, its object model, its presentation, rediscli, which
    // Studio's own language leg stated (language.test.ts holds it to that leg), the request functions of its dialect,
    // Studio's own generator row for Redis (generators.test.ts), and the container discovery Studio's CapRover discovery
    // held in its own tables (discovery.test.ts). The Monaco language is the statement language's name:
    // the installed editor registers a language of its own called `redis`, and a tokenizer stated as data is drawn only
    // under an id the editor does not take, so Studio's admission refuses `redis` beside tokenizerData.
    expect(differences(legacyDeclaration, engine)).toEqual([
      "/connection/connectionString/paste/formats",
      "/connection/connectionString/paste/reader",
      "/connection/connectionString/paste/urlForm (added)",
      "/connection/serverLevel (added)",
      "/connection/serverLevelWithoutDatabase (removed)",
      "/discovery (added)",
      "/editor/dialect/requestFunctions (added)",
      "/editor/language/monacoId",
      "/editor/language/tokenizerData (added)",
      "/editor/schemaRefresh (added)",
      "/grants (added)",
      "/objects (added)",
      "/presentation (added)",
      "/sqlText/updateTarget/selectListHeads (added)",
      "/statementLanguageData",
    ]);
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    expect([legacyDeclaration.editor.language.monacoId, engine?.editor.language.monacoId]).toEqual([
      "redis",
      "rediscli",
    ]);
    // The legacy provider answers no caution at open and Redis declares no credential warning, so the manifest states
    // neither.
    expect(engine?.cautions).toBeUndefined();
    expect(engine?.connection.credentialWarnings).toEqual([]);
    // The schema refresh is the legacy capabilities' pattern, read without regard to case as Studio read it.
    expect(engine?.editor.schemaRefresh).toEqual({
      source: legacyCapabilities.capabilities.schemaRefreshPattern,
      flags: "i",
    });
    // Every write path stays open, as the legacy declaration states it: Redis runs what a person types.
    expect(engine?.safeguards.writePaths).toEqual(legacyDeclaration.safeguards.writePaths as never);
  });

  test("the grants equal the legacy register row, and the reasons but the two that named Studio's files or a document, but the digest of the package's own language data and its reason", () => {
    const stated = engine?.grants;
    if (stated === undefined || engine?.statementLanguageData == null) {
      throw new Error("The manifest states no grants or no language data.");
    }
    // The digest is the SHA-256 of the canonical text of the language data, as Studio's register census and its
    // providers:key command hash an engine that states no console as data.
    expect(engine.editor.language.consoleData).toBeUndefined();
    const digest = createHash("sha256")
      .update(canonicalJsonText(engine.statementLanguageData, "statement language"))
      .digest("hex");
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    expect(stated.grants).toEqual({ ...legacyRow.grants, metadataEndpoint: false, languageSha256: digest } as never);
    expect(legacyRow.grants.languageSha256).toBeNull();
    const { languageSha256: reviewed, statementRead, redaction, ...reasons } = stated.reasons as Record<string, string>;
    const {
      statementRead: legacyStatementRead,
      redaction: legacyRedaction,
      ...legacyReasons
    } = legacyRow.reasons as Record<string, string>;
    expect(reasons).toEqual(legacyReasons);
    // The two legacy reasons named a Studio document and a reader Studio held; the package's name its own modules.
    expect(legacyStatementRead).toContain("docs/providers/redis.md");
    expect(statementRead).toBe(
      "Opened on its own: run_redis_read runs under the boundary agent mode uses, the closed table of metadata reads and an ACL user the server refuses every write probe before every command, on that command's own connection, with every answer projected to counts, types and sizes (src/agent-read.ts, src/read-only-proof.ts, src/metadata-read.ts).",
    );
    expect(legacyRedaction).toBe("The one command `readRedisCommandText()` reads for the provider: its name is kept.");
    expect(redaction).toBe(
      "The package's redaction reader (src/redaction.ts) keeps the one command `readRedisCommandText()` (src/command-text.ts) reads: its name, and a ? per argument.",
    );
    for (const reason of Object.values(stated.reasons as Record<string, string>)) {
      expect(reason).not.toContain("src/lib");
      expect(reason).not.toContain("docs/");
    }
    expect(reviewed).toStartWith("Redis: the package's closed table of metadata reads");
    // The command redaction names the reader the package's function table exports, and the confirmation does not decide
    // alone, so Studio's SQL keyword reading stays in front of the reader.
    expect(stated.grants.redaction).toEqual({ kind: "command", reader: "redactionReader" });
    expect(stated.grants.decidesAlone).toBe(false);
    expect(stated.grants.statementLanguage).toBe(engine.statementLanguageData.name);
  });

  test("the object model states the numbered database level, the key pattern and function library kinds, as the legacy capabilities did", () => {
    const objects = engine?.objects;
    if (objects === undefined) throw new Error("The manifest states no object model.");
    const legacy = legacyCapabilities.capabilities;
    expect(objects.containerLevels).toEqual(legacy.containerLevels as never);
    expect(objects.containerLevels.map(({ label }) => label)).toEqual(["Database"]);
    expect(objects.containerPathShapes).toBe(legacy.containerPathShapes as never);
    expect(objects.declaresForeignKeys).toBe(legacy.declaresForeignKeys);
    expect(objects.tablesAreDerivedGroupings).toBe(legacy.tablesAreDerivedGroupings);
    // Each legacy kind's stated members, as the manifest states them; an absent legacy member reads as the manifest's
    // null or false.
    expect(
      objects.objectKinds.map(
        ({ id, role, label, labelPlural, hasColumns, hasSource, sourceLanguage, acceptsSourceEdits }) => ({
          id,
          role,
          label,
          labelPlural,
          ...(hasColumns ? { hasColumns } : {}),
          ...(hasSource ? { hasSource, sourceLanguage } : {}),
          ...(acceptsSourceEdits ? { acceptsSourceEdits } : {}),
        }),
      ),
    ).toEqual(legacy.objectKinds as never);
    // A key pattern is a grouping the tree derives, so no kind takes a row write.
    expect(objects.objectKinds.every((kind) => !kind.acceptsRowWrites)).toBe(true);
  });

  test("declares the key-space walk, and the declaration and the method agree", () => {
    const keyScan = engine?.objects?.keyScan;
    // The legacy page sizes, and the legacy walk's spellings: a SCAN cursor, a MATCH glob, DBSIZE as the database's
    // total, a numbered database the request may name, and COUNT, which Redis takes as a hint.
    expect(keyScan).toEqual({
      ...legacyCapabilities.capabilities.keyScan,
      separator: ":",
      cursor: "decimal",
      pattern: "glob",
      totalScope: "database",
      database: "numbered",
      count: "hint",
    });
    // A shape with no walk behind it would draw a control whose every gesture fails, and a walk with no shape is one
    // nothing can find.
    expect(manifest.calls.objects?.keyScan).toBe("offered");
    expect(typeof record.impl.objects?.keyScan).toBe("function");
  });

  test("the calls offer console execute with readOnly, endScope, the tree, Source, the key walk, the object edit, maintenance run and the monitoring panel, and nothing else", () => {
    expect(manifest.calls).toEqual({
      console: {
        execute: { honours: ["readOnly"] },
        cancel: "not-offered",
        endScope: "offered",
        transaction: "not-offered",
      },
      objects: { tree: "offered", source: "offered", keyScan: "offered", edit: "offered" },
      maintenance: { run: "offered", preview: "not-offered" },
      monitoring: { panel: "offered", poolStats: "not-offered" },
    });
    // The legacy capabilities' one maintenance operation and the facets' panels and readings, as declared.
    expect(engine?.facets.maintenance).toEqual(legacyCapabilities.capabilities.maintenanceOperations as never);
    expect(engine?.facets.monitoring).toEqual({
      overview: "offered",
      performance: "offered",
      slowQueries: "offered",
      activeSessions: "offered",
      tables: "not-offered",
      indexes: "not-offered",
      storage: "offered",
    });
    expect(engine?.facets.agentReadings).toEqual(["sessions", "slow-queries", "storage", "health"]);
  });

  test("the paste is the URL form, redis:// plain and rediss:// with require, default port 6379, with user and database", () => {
    expect(engine?.connection.connectionString.paste).toEqual({
      reader: null,
      catchAll: false,
      formats: ["redis://", "rediss://"],
      urlForm: {
        schemes: [
          { scheme: "redis", defaultPort: 6379, tls: "disable" },
          { scheme: "rediss", defaultPort: 6379, tls: "require" },
        ],
        user: true,
        database: true,
        queryParameter: null,
      },
    });
    // The default port is the one the connection declares, and every TLS mode the form names is one the connection
    // offers.
    expect(engine?.connection.defaults).toEqual({ port: 6379 });
    expect(legacyCapabilities.capabilities.defaultPort).toBe(6379);
    expect(engine?.connection.tls.modes).toEqual(expect.arrayContaining(["disable", "require"]));
  });

  test("the compatibility entries name Redis and its four relatives with the legacy caveats", () => {
    const [redis, ...relatives] = manifest.compatibility;
    expect(redis).toEqual({
      engine: "redis",
      product: "Redis",
      versions: { kind: "list", list: ["8.10.2"] },
      tested: [{ version: "8.10.2" }],
    });
    // Each relative at the version the legacy row probed, its caveats as its notes in their order. Garnet's probed
    // version also named the Redis version it advertises, which its first note keeps. A legacy caveat that cited one
    // of Studio's internal decisions by number, as "(D14)", is kept without it: the number means nothing to a reader of
    // the package.
    expect(relatives).toHaveLength(legacyCompatibility.length);
    legacyCompatibility.forEach((row, index) => {
      expect(row.via).toBe("redis");
      expect(row.tier).toBe("full");
      const [version, ...advertised] = row.probedVersion.slice(row.name.length + 1).split(" ");
      const notes = [
        ...(advertised.length === 0 ? [] : [`Probed as ${row.name} ${version}, which advertises Redis 7.4.3.`]),
        ...row.caveats.map((caveat) => caveat.replace(/ \(D\d+\)\.$/, ".")),
      ];
      expect(relatives[index]).toEqual({
        engine: "redis",
        product: row.name,
        versions: { kind: "list", list: [version as string] },
        tested: [{ version: version as string }],
        ...(notes.length === 0 ? {} : { notes }),
      });
    });
    expect(relatives.map(({ product }) => product)).toEqual(["Valkey", "DragonflyDB", "KeyDB", "Garnet"]);
    expect(legacyCompatibility[3]?.probedVersion).toBe("Garnet 2.1.5 (advertises Redis 7.4.3)");
    expect(JSON.stringify(manifest.compatibility)).not.toMatch(/\(D\d+\)/);
  });
});
