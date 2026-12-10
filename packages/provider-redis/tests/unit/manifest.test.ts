/**
 * The package's manifest, libredb-provider.json: Redis's declaration, its object model, its grants and the calls its
 * record serves, read as the SDK's validator reads it, the members a test below names held to the legacy declaration,
 * register row, capabilities and compatibility rows it was composed from.
 *
 * The four legacy texts are copied under tests/fixtures from Studio's tree at ee6a8a52f, as Studio held them, by a tool
 * run once: `legacy-declaration.json` is src/lib/db/engine-declarations/redis.json, byte for byte;
 * `legacy-register-row.json` is Redis's row of packages/grant-register/src/register.json; `legacy-capabilities.json` is
 * what the legacy `RedisProvider` answered from `getCapabilities()` and `getLabels()`; and `legacy-compatibility.json`
 * is the four rows of Studio's wire compatibility table (src/lib/db/compatibility.ts, `WIRE_COMPATIBLE_ENGINES`) served
 * through redis. The package imports nothing of Studio's core, so a test below that holds a member to its legacy text
 * reads it from those copies.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import { compileManifestValidator, composeObjectModel, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { engineDigests } from "@libredb/provider-sdk/digests";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { SENTINEL_NODES_PATTERN } from "../../src/connection-options";
import record from "../../src/index";
import legacyCapabilities from "../fixtures/legacy-capabilities.json" with { type: "json" };
import legacyCompatibility from "../fixtures/legacy-compatibility.json" with { type: "json" };
import legacyDeclaration from "../fixtures/legacy-declaration.json" with { type: "json" };
import legacyRow from "../fixtures/legacy-register-row.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;

describe("the manifest", () => {
  test("the manifest validates with the SDK's validator for the one engine redis", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const verdict = compileManifestValidator(schema).validate(manifestJson);
    expect(verdict).toMatchObject({ admitted: true });
    expect(manifest.engines.map((declared) => declared.id)).toEqual(["redis"]);
    expect(manifest.contract).toBe("0.1");
    expect(manifest.runtime.entry).toBe("dist/index.mjs");
  });

  test("the Monaco language is the statement language's name, the schema refresh is the legacy pattern, every write path stays open as the legacy declaration states, and no caution or credential warning is stated", () => {
    expect(legacyDeclaration.statementLanguageData).toBeNull();
    // The installed editor registers a language of its own called `redis`, and a tokenizer stated as data is drawn only
    // under an id the editor does not take, so Studio's admission refuses `redis` beside tokenizerData.
    expect([legacyDeclaration.editor.language.monacoId, engine?.editor.language.monacoId]).toEqual([
      "redis",
      "rediscli",
    ]);
    // The legacy provider answers no caution at open and Redis declares no credential warning, so the manifest states
    // neither.
    expect(engine?.cautions).toBeUndefined();
    expect(engine?.connection.credentialWarnings).toBeUndefined();
    // The schema refresh is the legacy capabilities' pattern, read without regard to case as Studio read it.
    expect(engine?.editor.schemaRefresh).toEqual({
      source: legacyCapabilities.capabilities.schemaRefreshPattern,
      flags: "i",
    });
    // Every write path stays open, as the legacy declaration states it: Redis runs what a person types.
    expect(engine?.safeguards.writePaths).toEqual(legacyDeclaration.safeguards.writePaths as never);
  });

  test("the grants equal the legacy register row, and the reasons but the two that named Studio's files or a document, but the digest of the package's own language data and its reason", () => {
    const stated = engine?.grants === undefined ? undefined : composeEngineGrant(engine.grants);
    if (stated === undefined || engine?.statementLanguageData == null) {
      throw new Error("The manifest states no grants or no language data.");
    }
    // The digest is the SHA-256 of the canonical text of the language data, as Studio's register census and its
    // providers:key command hash an engine that states no console as data.
    expect(engine.editor.language.consoleData).toBeUndefined();
    // The digests are of the manifest's own text, restated when #3253 left its none members out.
    const digests = engineDigests(engine as NonNullable<typeof engine>);
    // The register gained metadataEndpoint after the move, false for an engine whose package declares no metadata endpoint.
    // Sentinel (#2314) granted its declared fields their classes; the legacy row granted none.
    expect(stated.grants).toEqual({
      ...legacyRow.grants,
      ...digests,
      metadataEndpoint: false,
      connectionFieldClasses: engine.grants?.grants.connectionFieldClasses,
    } as never);
    expect(legacyRow.grants.connectionFieldClasses).toEqual([]);
    expect(legacyRow.grants.languageSha256).toBeNull();
    const {
      languageSha256: reviewed,
      statementRead,
      redaction,
      connectionFieldClasses: classesReason,
      ...reasons
    } = stated.reasons as Record<string, string>;
    expect(classesReason).toStartWith("The Sentinel topology, master group, node list and ACL user");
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
    // The model as a session reads it, each member it leaves out at its absent reading (#3252).
    const objects = engine?.objects && composeObjectModel(engine.objects);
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
    expect(engine?.connection.connectionString?.paste).toEqual({
      formats: ["redis://", "rediss://"],
      urlForm: {
        schemes: [
          { scheme: "redis", defaultPort: 6379, tls: "disable" },
          { scheme: "rediss", defaultPort: 6379, tls: "require" },
        ],
        user: true,
        database: true,
      },
    });
    // The default port is the one the connection declares, and every TLS mode the form names is one the connection
    // offers.
    expect(engine?.connection.defaults).toEqual({ port: 6379 });
    expect(legacyCapabilities.capabilities.defaultPort).toBe(6379);
    expect(engine?.connection.tls.modes).toEqual(expect.arrayContaining(["disable", "require"]));
  });

  test("Sentinel is a topology select: standalone draws Host and Port, Sentinel its four fields, and an absent topology reads standalone", () => {
    const connection = engine?.connection;
    if (connection === undefined) throw new Error("The manifest states no connection.");
    expect(connection.fields).toEqual([
      "topology",
      "host",
      "port",
      "masterName",
      "sentinelNodes",
      "sentinelUser",
      "sentinelPassword",
      "user",
      "password",
      "database",
    ]);
    expect(connection.declaredFields?.map(({ name, ...roles }) => [name, roles])).toEqual([
      [
        "topology",
        {
          class: "public",
          cacheKey: true,
          resolvable: true,
          fingerprint: false,
          agentIdentity: false,
          dialog: { control: { kind: "select", offerNone: false }, save: "always", icon: "server" },
        },
      ],
      [
        "masterName",
        {
          class: "identity",
          cacheKey: true,
          resolvable: true,
          fingerprint: true,
          agentIdentity: true,
          dialog: { control: { kind: "text", typing: "verbatim", monospace: true }, save: "trimmed", icon: "database" },
        },
      ],
      [
        "sentinelNodes",
        {
          class: "identity",
          cacheKey: true,
          resolvable: true,
          fingerprint: true,
          agentIdentity: true,
          dialog: { control: { kind: "text", typing: "unchecked", monospace: true }, save: "trimmed", icon: "server" },
        },
      ],
      [
        "sentinelUser",
        {
          class: "identity",
          cacheKey: true,
          resolvable: true,
          fingerprint: false,
          agentIdentity: false,
          dialog: { control: { kind: "text", typing: "unfilled" }, save: "nonEmpty", advanced: true },
        },
      ],
      [
        "sentinelPassword",
        {
          class: "secret",
          cacheKey: true,
          resolvable: true,
          fingerprint: false,
          agentIdentity: false,
          dialog: { control: { kind: "text", typing: "unfilled" }, save: "nonEmpty", icon: "shield" },
        },
      ],
    ]);
    expect(connection.dialog?.options).toEqual([
      {
        field: "topology",
        choices: [
          { value: "standalone", label: "Standalone" },
          { value: "sentinel", label: "Sentinel" },
        ],
      },
    ]);
    expect(connection.dialog?.absentValues).toEqual([{ field: "topology", value: "standalone" }]);
    expect(connection.dialog?.shownWhen).toEqual([
      ...["host", "port"].map((field) => ({ field, when: { field: "topology", equals: "standalone" } })),
      ...["masterName", "sentinelNodes", "sentinelUser", "sentinelPassword"].map((field) => ({
        field,
        when: { field: "topology", equals: "sentinel" },
      })),
    ]);
    // Required only where drawn: a hidden field is checked by no rule, so standalone connections need neither.
    expect(connection.fieldRules?.map(({ field, required }) => [field, required !== undefined])).toEqual([
      ["masterName", true],
      ["sentinelNodes", true],
    ]);
    // The identity fields are granted their class; the password is stored secret, which needs no grant.
    expect(engine?.grants?.grants.connectionFieldClasses).toEqual([
      { field: "topology", class: "public" },
      { field: "masterName", class: "identity" },
      { field: "sentinelNodes", class: "identity" },
      { field: "sentinelUser", class: "identity" },
    ]);
  });

  test("the Sentinel node list rule is the package's own canonical form: single commas, no spaces, a port on every node", () => {
    const rule = engine?.connection.fieldRules?.find(({ field }) => field === "sentinelNodes")?.format;
    if (rule === undefined) throw new Error("The manifest states no Sentinel node list format.");
    // One grammar: the dialog's rule and the provider's refusal read the same pattern.
    expect(rule.pattern.source).toBe(SENTINEL_NODES_PATTERN.source);
    expect(rule.pattern.flags).toBe("");
    const pattern = new RegExp(rule.pattern.source);
    for (const admitted of [
      "sentinel-0:26379",
      "s1.redis.svc:26379,s2.redis.svc:26379,10.0.0.7:26380",
      "[::1]:26379,[fd00::7]:5000",
    ]) {
      expect(pattern.test(admitted)).toBe(true);
    }
    const seventeen = Array.from({ length: 17 }, (_, index) => `s${index}:26379`).join(",");
    for (const refused of [
      "s1:26379, s2:26379",
      "s1:26379,,s2:26379",
      "s1",
      "s1:",
      "s1:26379,",
      " s1:26379",
      seventeen,
    ]) {
      expect(pattern.test(refused)).toBe(false);
    }
    expect(rule.sentence).toContain("sentinel-0:26379,sentinel-1:26379");
  });

  test("states the command flag its container reads its password variable after", () => {
    // The official image reads no password variable of its own: the one-click template starts
    // `redis-server --requirepass $REDIS_PASSWORD`, so the variable is the one named after this flag.
    expect(engine?.discovery?.commandPasswordFlag).toBe("--requirepass");
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    expect(compileManifestValidator(schema).validate(manifestJson)).toMatchObject({ admitted: true });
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

describe("the SQL writing", () => {
  test("the engine takes Studio's standard SQL writing by name instead of restating its record", () => {
    expect(manifest.engines.find((declared) => declared.id === "redis")?.sqlWriting).toBe("standard");
  });
});
