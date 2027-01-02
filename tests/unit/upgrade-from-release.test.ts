/**
 * Unit tests for the pure helpers of the upgrade rehearsal (tests/live/upgrade-from-release-live.ts), which live in
 * tests/live/upgrade-from-release.ts: reading the released version's own field tables from its source text or from the
 * provider manifests of its payload, building the seed and its manifest, and the oracle's comparisons over what the two
 * servers answered and logged.
 */
import { describe, expect, test } from "bun:test";
import {
  arrayOf,
  booleanOf,
  buildSeedConnections,
  bundledManifestPaths,
  collectionProblems,
  envelopeCounts,
  envelopeWarnings,
  errorMessage,
  flagOf,
  groupOf,
  isObject,
  logProblems,
  maskingPolicyProblems,
  nullableStringOf,
  objectOf,
  parseConnectionFieldRows,
  parseManifestFieldTables,
  parseSecretFieldClasses,
  parseSeedOnlyFields,
  payloadVersion,
  redact,
  resealAlreadyRetired,
  resealReport,
  secretEntries,
  sealedBeyondManifest,
  sealedPaths,
  secretHashProblems,
  storeEnvelopeState,
  storedConnectionsOf,
  stringListOf,
  stringOf,
  sha256Hex,
  singleEngineFields,
  totpCode,
  treeDiff,
  yunohostEnvironment,
} from "../live/upgrade-from-release";

const FIELDS_SOURCE = `
export function other() {}
/** Each type's connection fields as literals. */
const CONNECTION_FIELD_ROWS = {
  postgres: ["host", "port", "user", "password", "database"],
  sqlite: ["database"],
  oracle: ["host", "port", "user", "password", "database", "serviceName"],
  snowflake: [
    "host",
    "user",
    "privateKey",
    "password",
  ],
  opcua: ["host", "securityMode"],
  modbus: ["host", "registerMap"],
} as const satisfies Record<DatabaseType, readonly ConnectionField[]>;

const OPCUA_SEED_ONLY_FIELDS: SeedOnlyFields = Object.freeze({
  fields: Object.freeze([
    "securityMode",
    "agentReadRoots",
  ] as const),
  kind: "each",
});

const MODBUS_SEED_ONLY_FIELDS: SeedOnlyFields = Object.freeze({
  fields: Object.freeze(["registerMap"] as const),
  kind: "each",
});

export const SEED_ONLY_FIELDS: Readonly<Record<DatabaseType, SeedOnlyFields | null>> = Object.freeze({
  postgres: null,
  opcua: OPCUA_SEED_ONLY_FIELDS,
  modbus: MODBUS_SEED_ONLY_FIELDS,
});
`;

const SECRETS_SOURCE = `
export const CONNECTION_FIELDS: Record<keyof DatabaseConnection, FieldClass> = {
  id: "public",
  password: "secret",
  connectionString: "secret",
  ssl: "nested",
  privateKey: "secret",
  apiKeySecret: "secret",
};

export const SSL_FIELDS: Record<keyof SSLConfig, FieldClass> = {
  mode: "public",
  clientKey: "secret",
};

export const SSH_TUNNEL_FIELDS: Record<keyof SSHTunnelConfig, FieldClass> = {
  host: "public",
  password: "secret",
  passphrase: "secret",
};
`;

describe("parseConnectionFieldRows", () => {
  test("reads each type's field list from the released source, in its order", () => {
    expect(parseConnectionFieldRows(FIELDS_SOURCE)).toEqual({
      postgres: ["host", "port", "user", "password", "database"],
      sqlite: ["database"],
      oracle: ["host", "port", "user", "password", "database", "serviceName"],
      snowflake: ["host", "user", "privateKey", "password"],
      opcua: ["host", "securityMode"],
      modbus: ["host", "registerMap"],
    });
  });

  test("throws by name when the source holds no field table", () => {
    expect(() => parseConnectionFieldRows("const NOTHING = {};")).toThrow("CONNECTION_FIELD_ROWS");
  });
});

describe("parseSeedOnlyFields", () => {
  test("reads each engine's seed-only fields through the record that names them", () => {
    expect(parseSeedOnlyFields(FIELDS_SOURCE)).toEqual({
      opcua: ["securityMode", "agentReadRoots"],
      modbus: ["registerMap"],
    });
  });

  test("throws by name when a named constant is missing", () => {
    const broken = FIELDS_SOURCE.replace("const MODBUS_SEED_ONLY_FIELDS", "const GONE");
    expect(() => parseSeedOnlyFields(broken)).toThrow("MODBUS_SEED_ONLY_FIELDS");
  });
});

describe("parseSecretFieldClasses", () => {
  test("reads the secret keys of the connection, its TLS settings and its SSH tunnel", () => {
    expect(parseSecretFieldClasses(SECRETS_SOURCE)).toEqual({
      connection: ["password", "connectionString", "privateKey", "apiKeySecret"],
      ssl: ["clientKey"],
      sshTunnel: ["password", "passphrase"],
    });
  });

  test("throws by name when a table is missing", () => {
    expect(() => parseSecretFieldClasses(SECRETS_SOURCE.replace("SSL_FIELDS", "OTHER"))).toThrow("SSL_FIELDS");
  });
});

describe("the readers of an answer", () => {
  test("isObject holds only for an object that is not null and not a list", () => {
    expect(isObject({ a: 1 })).toBe(true);
    expect(isObject(null)).toBe(false);
    expect(isObject([1])).toBe(false);
    expect(isObject("x")).toBe(false);
  });

  test("objectOf answers an object and throws naming what it read otherwise", () => {
    expect(objectOf({ a: 1 }, "the body")).toEqual({ a: 1 });
    expect(() => objectOf([], "the body")).toThrow("the body is not an object");
  });

  test("stringOf answers a string and throws naming what it read otherwise", () => {
    expect(stringOf("x", "the token")).toBe("x");
    expect(() => stringOf(undefined, "the token")).toThrow("the token is not a string");
    expect(() => stringOf(3, "the token")).toThrow("the token is not a string");
  });

  test("nullableStringOf answers null for null, a string for a string, and throws otherwise", () => {
    expect(nullableStringOf(null, "totp_secret")).toBeNull();
    expect(nullableStringOf("s", "totp_secret")).toBe("s");
    expect(() => nullableStringOf(undefined, "totp_secret")).toThrow("totp_secret is not a string");
  });

  test("booleanOf answers a boolean and throws naming what it read otherwise", () => {
    expect(booleanOf(false, "disabled")).toBe(false);
    expect(() => booleanOf(0, "disabled")).toThrow("disabled is not a boolean");
  });

  test("flagOf answers a stored 0 or 1 as a boolean and throws naming what it read otherwise", () => {
    expect(flagOf(0, "disabled")).toBe(false);
    expect(flagOf(1, "disabled")).toBe(true);
    expect(() => flagOf(true, "disabled")).toThrow("disabled is not a stored flag, 0 or 1");
    expect(() => flagOf(2, "disabled")).toThrow("disabled is not a stored flag, 0 or 1");
  });

  test("arrayOf answers a list and throws naming what it read otherwise", () => {
    expect(arrayOf([1, "a"], "the rows")).toEqual([1, "a"]);
    expect(() => arrayOf({}, "the rows")).toThrow("the rows is not a list");
  });

  test("stringListOf answers a list of strings and names the first item that is not one", () => {
    expect(stringListOf(["a", "b"], "fields")).toEqual(["a", "b"]);
    expect(() => stringListOf(["a", 2], "fields")).toThrow("fields[1] is not a string");
  });

  test("storedConnectionsOf answers each connection with its id, and names the first without a string id or type", () => {
    expect(storedConnectionsOf([{ id: "a", type: "postgres", host: "h" }, { id: "b" }], "connections")).toEqual([
      { id: "a", type: "postgres", host: "h" },
      { id: "b" },
    ]);
    expect(() => storedConnectionsOf([{ id: "a" }, { name: "b" }], "connections")).toThrow(
      "connections[1].id is not a string",
    );
    expect(() => storedConnectionsOf([{ id: "a", type: 3 }], "connections")).toThrow(
      "connections[0].type is not a string",
    );
    expect(() => storedConnectionsOf({}, "connections")).toThrow("connections is not a list");
  });

  test("groupOf answers a capture group and throws naming the match when the group did not take part", () => {
    const match = /(a)(b)?/.exec("a");
    expect(match).not.toBeNull();
    if (match === null) return;
    expect(groupOf(match, 1)).toBe("a");
    expect(() => groupOf(match, 2)).toThrow("group 2 of a");
  });

  test("errorMessage answers an Error's message and the text of anything else thrown", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("plain")).toBe("plain");
  });
});

describe("payloadVersion", () => {
  test("reads the version of a payload's package.json, which names the released tag", () => {
    expect(payloadVersion(JSON.stringify({ name: "@libredb/studio", version: "2.0.0" }))).toBe("2.0.0");
  });

  test("throws by name when the package.json states no version", () => {
    expect(() => payloadVersion(JSON.stringify({ name: "@libredb/studio" }))).toThrow("version");
  });
});

describe("bundledManifestPaths", () => {
  test("names the manifest of each package the providers lock lists, under its name and version", () => {
    const lock = JSON.stringify({
      lockVersion: 2,
      entries: [
        { name: "@libredb/provider-postgres", version: "0.1.0", engines: ["postgres"] },
        { name: "@libredb/provider-redis", version: "0.2.1", engines: ["redis"] },
      ],
    });
    expect(bundledManifestPaths(lock)).toEqual([
      "@libredb/provider-postgres/0.1.0/libredb-provider.json",
      "@libredb/provider-redis/0.2.1/libredb-provider.json",
    ]);
  });

  test("throws by name when the lock lists no package", () => {
    expect(() => bundledManifestPaths(JSON.stringify({ lockVersion: 2, entries: [] }))).toThrow("entries");
    expect(() => bundledManifestPaths(JSON.stringify({ lockVersion: 2 }))).toThrow("entries");
  });
});

describe("parseManifestFieldTables", () => {
  const core = { connection: ["password", "connectionString"], ssl: ["clientKey"], sshTunnel: ["password"] };
  const manifests = [
    {
      engines: [
        { id: "postgres", connection: { fields: ["host", "port", "user", "password", "database"] } },
        { id: "redshift", connection: { fields: ["host", "password"] } },
      ],
    },
    {
      engines: [
        {
          id: "elasticsearch",
          connection: {
            fields: ["host", "apiKeyId", "apiKeySecret"],
            declaredFields: [
              { name: "apiKeyId", class: "secret" },
              { name: "apiKeySecret", class: "secret" },
            ],
            seedOnly: { fields: ["apiKeyId", "apiKeySecret"], scope: "each" },
          },
        },
        {
          id: "redis",
          connection: {
            fields: ["topology", "host", "sentinelPassword"],
            declaredFields: [
              { name: "topology", class: "public" },
              { name: "sentinelPassword", class: "secret" },
            ],
          },
        },
      ],
    },
  ];

  test("reads each engine's fields and seed-only fields, and adds each declared secret to the core secret keys", () => {
    expect(parseManifestFieldTables(manifests, core)).toEqual({
      fieldRows: {
        postgres: ["host", "port", "user", "password", "database"],
        redshift: ["host", "password"],
        elasticsearch: ["host", "apiKeyId", "apiKeySecret"],
        redis: ["topology", "host", "sentinelPassword"],
      },
      seedOnly: { elasticsearch: ["apiKeyId", "apiKeySecret"] },
      secrets: {
        connection: ["password", "connectionString", "apiKeyId", "apiKeySecret", "sentinelPassword"],
        ssl: ["clientKey"],
        sshTunnel: ["password"],
      },
    });
  });

  test("throws by name on a manifest with no engines and on an engine with no connection fields", () => {
    expect(() => parseManifestFieldTables([{ contract: "x" }], core)).toThrow("engines");
    expect(() => parseManifestFieldTables([{ engines: [{ id: "kafka", connection: {} }] }], core)).toThrow("kafka");
  });

  test("throws by name when two manifests declare the same engine", () => {
    expect(() => parseManifestFieldTables([manifests[0], manifests[0]], core)).toThrow("postgres");
  });
});

describe("storeEnvelopeState", () => {
  test("a store with no storage_meta table, or no credential_envelope row, still accepts version 1", () => {
    expect(storeEnvelopeState(null)).toBe("v1-accepted");
    expect(storeEnvelopeState({ other: "x" })).toBe("v1-accepted");
  });

  test("a store whose credential_envelope row is v2 has retired version 1", () => {
    expect(storeEnvelopeState({ credential_envelope: "v2" })).toBe("v1-retired");
  });

  test("throws by name on any other credential_envelope value", () => {
    expect(() => storeEnvelopeState({ credential_envelope: "v3" })).toThrow("credential_envelope");
  });
});

describe("singleEngineFields", () => {
  test("names each field exactly one engine declares, with that engine", () => {
    expect(
      singleEngineFields({
        postgres: ["host", "password"],
        oracle: ["host", "password", "serviceName"],
        opcua: ["securityMode"],
      }),
    ).toEqual({ serviceName: "oracle", securityMode: "opcua" });
  });
});

const SECRETS = parseSecretFieldClasses(SECRETS_SOURCE);

describe("secretEntries", () => {
  test("names each non-empty secret value of a connection by its path", () => {
    expect(
      secretEntries(
        {
          id: "a",
          password: "p",
          connectionString: "",
          ssl: { mode: "require", clientKey: "k" },
          sshTunnel: { host: "h", password: "s", passphrase: "f" },
        },
        SECRETS,
      ),
    ).toEqual([
      { path: "password", value: "p" },
      { path: "ssl.clientKey", value: "k" },
      { path: "sshTunnel.password", value: "s" },
      { path: "sshTunnel.passphrase", value: "f" },
    ]);
  });
});

describe("buildSeedConnections", () => {
  let counter = 0;
  const mint = (): string => {
    counter += 1;
    return `marker-${counter}`;
  };
  const rows = parseConnectionFieldRows(FIELDS_SOURCE);
  const seedOnly = parseSeedOnlyFields(FIELDS_SOURCE);
  const seed = buildSeedConnections({
    fieldRows: rows,
    seedOnly,
    secrets: SECRETS,
    mint,
    createdAt: "2026-12-09T00:00:00.000Z",
    files: { sqlite: "/data/upgrade.sqlite" },
  });

  test("writes one record per type of the released version, each carrying every field the type declares", () => {
    const byType = new Map(
      seed.connections
        .filter((c) => c.id.startsWith("upgrade-type-"))
        .map((c) => [stringOf(c.type, `${c.id} type`), c]),
    );
    expect([...byType.keys()].sort()).toEqual(["opcua", "modbus", "oracle", "postgres", "snowflake", "sqlite"].sort());
    for (const [type, connection] of byType) {
      for (const field of rows[type] ?? []) expect(connection).toHaveProperty(field);
      for (const field of seedOnly[type] ?? []) expect(connection).toHaveProperty(field);
    }
    expect(byType.get("sqlite")?.database).toBe("/data/upgrade.sqlite");
    expect(byType.get("opcua")?.agentReadRoots).toEqual(["Objects"]);
  });

  test("writes a record for each stored credential kind", () => {
    const ids = seed.connections.map((c) => c.id);
    for (const kind of ["ssl", "ssh-password", "ssh-key", "agent", "connection-string", "other-engines-fields"]) {
      expect(ids).toContain(`upgrade-kind-${kind}`);
    }
    const ssl = seed.connections.find((c) => c.id === "upgrade-kind-ssl");
    expect(ssl?.ssl).toMatchObject({ mode: "verify-full" });
    expect(seed.connections.find((c) => c.id === "upgrade-kind-connection-string")?.connectionString).toMatch(
      /^postgres:\/\/seed_user:marker-\d+@/,
    );
  });

  test("the PostgreSQL record of other engines' fields carries every single-engine and seed-only field postgres does not declare", () => {
    const other = seed.connections.find((c) => c.id === "upgrade-kind-other-engines-fields");
    for (const field of Object.keys(singleEngineFields(rows))) expect(other).toHaveProperty(field);
    for (const field of Object.values(seedOnly).flat()) expect(other).toHaveProperty(field);
    expect(other?.type).toBe("postgres");
  });

  test("the manifest holds the SHA-256 of every secret value sent, and no plaintext", () => {
    const expected = seed.connections.flatMap((c) =>
      secretEntries(c, SECRETS).map((entry) => ({ id: c.id, path: entry.path, sha256: sha256Hex(entry.value) })),
    );
    expect(seed.manifest).toEqual(expected);
    expect(seed.manifest.length).toBeGreaterThan(0);
    expect(JSON.stringify(seed.manifest)).not.toContain("marker-");
  });

  test("every secret value is a minted marker, never a fixed text", () => {
    for (const connection of seed.connections) {
      for (const entry of secretEntries(connection, SECRETS)) expect(entry.value).toContain("marker-");
    }
  });
});

describe("sha256Hex", () => {
  test("is the hex SHA-256 of the UTF-8 text", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("secretHashProblems", () => {
  const manifest = [
    { id: "a", path: "password", sha256: sha256Hex("p") },
    { id: "a", path: "ssl.clientKey", sha256: sha256Hex("k") },
  ];

  test("answers nothing when every secret reads back to its recorded digest", () => {
    expect(secretHashProblems([{ id: "a", password: "p", ssl: { clientKey: "k" } }], manifest)).toEqual([]);
  });

  test("names a missing connection, a missing value and a changed value, never the value", () => {
    expect(secretHashProblems([], manifest)).toEqual(["connection a is missing"]);
    expect(secretHashProblems([{ id: "a", password: "changed" }], manifest)).toEqual([
      "a password does not hash to the recorded digest",
      "a ssl.clientKey is missing",
    ]);
  });
});

describe("collectionProblems", () => {
  test("answers nothing for equal data", () => {
    const data = { connections: [{ id: "a", n: 1 }], dismissed_seeds: ["x"], active_connection_id: "a" };
    expect(collectionProblems(data, structuredClone(data))).toEqual([]);
  });

  test("names a dropped item by id, a count change and a changed field", () => {
    const before = { connections: [{ id: "a" }, { id: "b", host: "h" }], masking_config: { enabled: true } };
    const after = { connections: [{ id: "b", host: "g" }], masking_config: { enabled: false } };
    expect(collectionProblems(before, after)).toEqual([
      "connections: 2 item(s) before, 1 after",
      "connections: id a is missing",
      'connections[b].host: expected "h", got "g"',
      "masking_config.enabled: expected true, got false",
    ]);
  });

  test("names a collection the second answer lacks", () => {
    expect(collectionProblems({ history: [{ id: "h" }] }, {})).toEqual(["history: missing"]);
  });

  test("compares lists of plain values as sets of ids", () => {
    expect(collectionProblems({ favorite_connections: ["a", "b"] }, { favorite_connections: ["a"] })).toEqual([
      "favorite_connections: 2 item(s) before, 1 after",
      "favorite_connections: id b is missing",
    ]);
  });
});

describe("maskingPolicyProblems", () => {
  const rule = { id: "own", name: "own", columnPatterns: ["^secret_"], enabled: true };
  const released = { enabled: true, patterns: [rule], roleSettings: { user: { canReveal: false } } };

  test("answers nothing for the released rules, with built-in ones beside them", () => {
    const policy = { ...structuredClone(released), patterns: [{ id: "builtin-email" }, structuredClone(rule)] };
    expect(maskingPolicyProblems(released, policy)).toEqual([]);
  });

  test("names a rule the policy lacks", () => {
    expect(maskingPolicyProblems(released, { ...released, patterns: [{ id: "builtin-email" }] })).toEqual([
      "masking policy: rule own is missing",
    ]);
  });

  test("names masking switched off, a changed rule and a changed role setting", () => {
    const policy = {
      enabled: false,
      patterns: [{ ...rule, enabled: false }],
      roleSettings: { user: { canReveal: true } },
    };
    expect(maskingPolicyProblems(released, policy)).toEqual([
      "masking policy.enabled: expected true, got false",
      "masking policy.patterns[own].enabled: expected true, got false",
      "masking policy.roleSettings.user.canReveal: expected false, got true",
    ]);
  });
});

describe("envelopeCounts", () => {
  test("counts version 1 and version 2 envelopes anywhere in a value", () => {
    expect(envelopeCounts([{ a: "v1:x:y", b: { c: "v2:x:y" } }, "v1:q:r", "plain", 3, null])).toEqual({
      v1: 2,
      v2: 1,
    });
  });
});

describe("sealedPaths", () => {
  test("names each envelope of a connection by its dotted path, nested objects included", () => {
    expect(
      sealedPaths({
        id: "a",
        password: "v2:x:y",
        host: "h",
        ssl: { clientKey: "v1:x:y", mode: "require" },
        list: ["v2:q"],
      }),
    ).toEqual(["password", "ssl.clientKey"]);
  });
});

describe("sealedBeyondManifest", () => {
  test("names each envelope of a list that the manifest does not name, by connection id and path", () => {
    const manifest = [{ id: "a", path: "password", sha256: "d" }];
    expect(
      sealedBeyondManifest(
        [
          { id: "a", password: "v2:x", region: "v2:y", host: "h" },
          { id: "b", ssl: { clientKey: "v1:z" } },
        ],
        manifest,
      ),
    ).toEqual(["a region", "b ssl.clientKey"]);
  });
});

describe("envelopeWarnings", () => {
  test("counts the line of a store that accepts version 1 and the line of a store that retired it", () => {
    const log = [
      "WARN Stored credentials still accept the version 1 envelope and unsealed values. Once every server runs",
      "WARN This store refuses version 1 envelopes and unsealed values because its storage_meta row credential_envelope records version 1 as retired",
      "WARN This store refuses version 1 envelopes and unsealed values because its storage_meta row credential_envelope records version 1 as retired",
    ].join("\n");
    expect(envelopeWarnings(log)).toEqual({ v1Accepted: 1, retiredInStore: 2 });
    expect(envelopeWarnings("info started")).toEqual({ v1Accepted: 0, retiredInStore: 0 });
  });
});

describe("logProblems", () => {
  test("names each decryption failure line and each refusal reason", () => {
    const log = [
      "info started",
      "WARN Stored connection secrets could not be decrypted: 1 field(s) were omitted: a password (engine-unserved).",
      "a line about (mixed) values",
    ].join("\n");
    expect(logProblems(log)).toEqual([
      "WARN Stored connection secrets could not be decrypted: 1 field(s) were omitted: a password (engine-unserved).",
      "a line about (mixed) values",
    ]);
  });

  test("answers nothing for a clean log", () => {
    expect(logProblems("Stored credentials still accept the version 1 envelope and unsealed values.")).toEqual([]);
  });
});

describe("resealReport", () => {
  test("reads the backup, the re-sealed count and the kept count of the re-seal line", () => {
    const log =
      "[WARN] STORAGE_ENCRYPTION_RESEAL: backed up the store to /d/s.db.pre-reseal-1, re-sealed 12 value(s) and kept 3 already sealed for their place; version 1 is retired. {}\n";
    expect(resealReport(log)).toEqual({ backup: "/d/s.db.pre-reseal-1", resealed: 12, kept: 3, leftLines: [] });
  });

  test("names each left line, and answers null without a re-seal line", () => {
    const log = "STORAGE_ENCRYPTION_RESEAL: left 2 value(s) as they were, because x\n";
    expect(resealReport(log)).toBeNull();
    expect(
      resealReport(
        `STORAGE_ENCRYPTION_RESEAL: backed up the store to b, re-sealed 1 value(s) and kept 0 already sealed for their place; version 1 is retired.\n${log}`,
      )?.leftLines,
    ).toEqual(["STORAGE_ENCRYPTION_RESEAL: left 2 value(s) as they were, because x"]);
  });
});

describe("resealAlreadyRetired", () => {
  test("is true only for the line of a re-seal asked of a store that retired version 1 already", () => {
    expect(
      resealAlreadyRetired(
        "[WARN] STORAGE_ENCRYPTION_RESEAL: this store retired version 1 already, so no stored credential was read or re-sealed and nothing was backed up. {}",
      ),
    ).toBe(true);
    expect(
      resealAlreadyRetired(
        "STORAGE_ENCRYPTION_RESEAL: backed up the store to b, re-sealed 1 value(s) and kept 0 already sealed for their place; version 1 is retired.",
      ),
    ).toBe(false);
  });
});

describe("totpCode", () => {
  test("computes the RFC 6238 SHA-1 code, cut to six digits", () => {
    // RFC 6238 appendix B: the ASCII secret 12345678901234567890 at T=59 answers 94287082.
    expect(totpCode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59)).toBe("287082");
    expect(totpCode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 1111111109)).toBe("081804");
  });
});

describe("treeDiff", () => {
  test("names each changed, added and removed file", () => {
    const before = new Map([
      ["a", "1"],
      ["b", "2"],
      ["c", "3"],
    ]);
    const after = new Map([
      ["a", "1"],
      ["b", "9"],
      ["d", "4"],
    ]);
    expect(treeDiff(before, after)).toEqual({ changed: ["b"], added: ["d"], removed: ["c"] });
  });
});

describe("redact", () => {
  test("replaces every occurrence of each value, longest first", () => {
    expect(redact("x abc abcd abc", ["abc", "abcd", ""])).toBe("x <redacted> <redacted> <redacted>");
  });
});

describe("yunohostEnvironment", () => {
  const envFile = [
    "NODE_ENV=production",
    "",
    "# a comment",
    "PORT=__PORT__",
    "STORAGE_SQLITE_PATH=__DATA_DIR__/libredb-storage.db",
  ].join("\n");

  test("reads each assignment with its placeholders filled", () => {
    expect(yunohostEnvironment(envFile, { PORT: "3313", DATA_DIR: "/d" })).toEqual({
      NODE_ENV: "production",
      PORT: "3313",
      STORAGE_SQLITE_PATH: "/d/libredb-storage.db",
    });
  });

  test("throws by name on a placeholder it was not given", () => {
    expect(() => yunohostEnvironment(envFile, { PORT: "1" })).toThrow("__DATA_DIR__");
  });
});
