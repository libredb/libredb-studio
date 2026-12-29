import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { connectionIdentity } from "@/lib/agent/context-snapshot";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { UnknownProviderError } from "@/lib/db/errors";
import { providerCacheKey, providerOwner } from "@/lib/db/provider-cache-key";
import {
  CONNECTION_FIELDS,
  type FieldClass,
  SECRET_FIELD_MAPS,
  SSH_TUNNEL_FIELDS,
  SSL_FIELDS,
} from "@/lib/storage/secret-fields";
import { type DatabaseConnection, LITERAL_SEED_FILE, OPERATOR_SEED, type WithLiteralSeedFile } from "@/lib/types";
import { PACKAGE_STAND_IN } from "../../../helpers/fake-package-provider";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy, shapeOfRefusal } from "../../../helpers/outside-the-union";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import {
  admittedFor,
  admittedManifest,
  craftedCatalog,
  packageRow,
  withDeclaredFields,
} from "../../../helpers/package-catalog";
import {
  DECLARED_FIELD_GRANTS,
  DECLARING_ENGINE,
  withPlantedDeclaredFields,
} from "../../../helpers/planted-declared-fields";
import { forgetServerCatalog, installServerCatalog, type ServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../../helpers/committed-package-catalog";

// PostgreSQL and LibreDB are served from their provider packages (#3177, #3182), as boot admits them: each case reads
// its engine from the package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres", "provider-libredb")));
afterAll(forgetServerCatalog);

/** Runs `read` with `catalog` installed in place of this file's catalog, which is installed again after. */
const inPlaceOfFileCatalog = <T>(catalog: ServerCatalog, read: () => T | Promise<T>): Promise<T> =>
  withCatalogInPlaceOf(() => servingCommittedPackages("provider-postgres", "provider-libredb"), catalog, read);

/**
 * The read-only mode in the provider cache key, and in nothing else (#1089).
 *
 * A provider opened read-only refuses every write, so the cache may not hand a read-only caller a
 * pool opened read-write, nor the reverse: the mode is the key's fourth length-framed part. It is part
 * of no identity digest, because the fingerprint says which server a plan is sealed to and the run
 * identity which database a reading came from, and the mode changes neither: the fingerprint's
 * digests are pinned byte for byte in connection-fingerprint.test.ts, and a run's stored identity is
 * compared on every follow-up.
 */
const base: DatabaseConnection = {
  id: "cluster",
  name: "Cluster",
  type: "postgres",
  host: "db.internal",
  port: 5432,
  database: "app",
  user: "app",
  password: "app-password",
  createdAt: new Date(0),
};

describe("providerCacheKey frames the read-only mode (#1089)", () => {
  test("false and an absent readOnly are one mode, so they answer one key", async () => {
    expect(await providerCacheKey({ ...base, readOnly: false })).toBe(await providerCacheKey(base));
  });

  test("readOnly: true answers a key neither of the other two shares", async () => {
    const readOnly = await providerCacheKey({ ...base, readOnly: true });

    expect(readOnly).not.toBe(await providerCacheKey(base));
    expect(readOnly).not.toBe(await providerCacheKey({ ...base, readOnly: false }));
  });

  test("the mode is the fourth length-framed part, after the id, the server and the credentials", async () => {
    expect((await providerCacheKey({ ...base, readOnly: true })).endsWith("9:read-only")).toBe(true);
    expect((await providerCacheKey(base)).endsWith("10:read-write")).toBe(true);
  });
});

/**
 * The file-access posture is framed for an engine whose record grants its read (non-admin DuckDB file access). No legacy
 * record grants it since DuckDB moved into its provider package, so LibreDB's installed record is crafted to (`READS`),
 * and every other record reads none.
 */
describe("control 3.17: providerCacheKey frames the file-access posture of an engine that reads one, and only its", () => {
  const store: DatabaseConnection = {
    id: "store",
    name: "Store",
    type: "libredb",
    database: "/srv/data/store.libredb",
    createdAt: new Date(0),
  };
  const READS = craftedCatalog({ libredb: { readsFileAccessPosture: true } });

  test("a non-admin (deny) handle keys apart from an admin (allow) one, so they never share a handle", async () => {
    await inPlaceOfFileCatalog(READS, async () => {
      const deny = await providerCacheKey(store, false);
      const allow = await providerCacheKey(store, true);

      expect(deny).not.toBe(allow);
    });
  });

  test("only the deny posture adds bytes: allow and an absent posture are the key as it was before this field", async () => {
    await inPlaceOfFileCatalog(READS, async () => {
      const bare = await providerCacheKey(store);
      expect(await providerCacheKey(store, true)).toBe(bare);
      expect((await providerCacheKey(store, false)).endsWith("24:libredb-deny-file-access")).toBe(true);
    });
  });

  test("a confined administrator keys apart from another denied caller, and the mark alone adds nothing", async () => {
    await inPlaceOfFileCatalog(READS, async () => {
      const denied = await providerCacheKey(store, false);
      const administrator = await providerCacheKey(store, false, undefined, true);
      expect(administrator).toBe(`${denied}22:confined-administrator`);
      expect(await providerCacheKey(store, true, undefined, true)).toBe(await providerCacheKey(store, true));
    });
    expect(await providerCacheKey(base, false, undefined, true)).toBe(await providerCacheKey(base));
  });

  test("the posture segment follows the mode, length-framed like every other part", async () => {
    await inPlaceOfFileCatalog(READS, async () => {
      expect((await providerCacheKey(store, false)).endsWith("10:read-write24:libredb-deny-file-access")).toBe(true);
    });
  });

  test("a connection of an engine that reads no posture keys byte-identically whatever the posture", async () => {
    const baseline = await providerCacheKey(base);
    expect(await providerCacheKey(base, true)).toBe(baseline);
    expect(await providerCacheKey(base, false)).toBe(baseline);
    // LibreDB's own record reads none either.
    expect(await providerCacheKey(store, false)).toBe(await providerCacheKey(store));
  });
});

describe("the read-only mode is part of no identity digest (#1089)", () => {
  test("the server a plan is sealed to does not move with it", async () => {
    expect(await connectionFingerprint({ ...base, readOnly: true }, [])).toBe(await connectionFingerprint(base, []));
  });

  test("the database a reading came from does not move with it", () => {
    expect(connectionIdentity({ ...base, readOnly: true }, [])).toBe(connectionIdentity(base, []));
  });
});

// The key frames the field whatever the engine, as the warehouse below; Db2's package took the last legacy engine
// that takes it.
describe("providerCacheKey frames the consent to a cleartext password (#786)", () => {
  test("a connection whose consent was taken back is not handed the provider opened under it", async () => {
    const consented = await providerCacheKey({ ...base, allowInsecureAuth: true });

    expect(consented).not.toBe(await providerCacheKey(base));
    expect(await providerCacheKey({ ...base, allowInsecureAuth: false })).toBe(await providerCacheKey(base));
  });
});

describe("providerCacheKey frames the warehouse a statement runs on", () => {
  const warehoused: DatabaseConnection = { ...base, port: 443 };

  test("two connections differing only in the warehouse answer different keys", async () => {
    const analytics = await providerCacheKey({ ...warehoused, warehouse: "analytics" });
    expect(analytics).not.toBe(await providerCacheKey({ ...warehoused, warehouse: "etl" }));
    expect(analytics).not.toBe(await providerCacheKey(warehoused));
    expect(await providerCacheKey({ ...warehoused, warehouse: "" })).toBe(await providerCacheKey(warehoused));
  });
});

/**
 * Elasticsearch's API key pair, which its package declares as two secret fields of its own (#3309): Studio frames every
 * field it stores as secret in the provider cache key, and neither in the agent identity.
 */
describe("providerCacheKey frames the Elasticsearch API key pair its package declares (#3309)", () => {
  const SEARCH = servingCommittedPackages("provider-elasticsearch");
  const search = { ...base, type: "elasticsearch", port: 9200 } as DatabaseConnection;
  const paired = (apiKeyId: string, apiKeySecret: string) =>
    ({ ...search, apiKeyId, apiKeySecret }) as DatabaseConnection;

  test("two connections differing only in either half, or in having a pair at all, answer different keys", async () => {
    const [one, bare, otherId, otherSecret, again] = await inPlaceOfFileCatalog(SEARCH, async () => {
      expect(SEARCH.engines.get("elasticsearch")?.connection.cacheKeyFields).toEqual(["apiKeyId", "apiKeySecret"]);
      return [
        await providerCacheKey(paired("key-one", "secret-one")),
        await providerCacheKey(search),
        await providerCacheKey(paired("key-two", "secret-one")),
        await providerCacheKey(paired("key-one", "secret-two")),
        await providerCacheKey(paired("key-one", "secret-one")),
      ];
    });

    expect(one).not.toBe(bare);
    expect(one).not.toBe(otherId);
    expect(one).not.toBe(otherSecret);
    expect(again).toBe(one);
  });

  test("an edit of the API key id alone keeps the agent identity and still moves the provider cache key (A6)", async () => {
    // The agent identity framed the key id at a place of its own until Elasticsearch declared it secret (#3309); Studio
    // frames no field it stores as secret in the agent identity, so a held inventory read under one key id is served
    // under another. The provider cache key still frames both halves, so no provider opened with another key is handed
    // out.
    const fields = SEARCH.engines.get("elasticsearch")?.connection.agentIdentityFields;
    expect(fields).toEqual([]);
    const identity = (connection: DatabaseConnection) => connectionIdentity(connection, fields ?? []);
    expect(identity(paired("key-one", "secret-one"))).toBe(identity(paired("key-two", "secret-one")));
    expect(identity(paired("key-one", "secret-one"))).toBe(identity(search));
    const [one, other] = await inPlaceOfFileCatalog(SEARCH, async () => [
      await providerCacheKey(paired("key-one", "secret-one")),
      await providerCacheKey(paired("key-two", "secret-one")),
    ]);
    expect(one).not.toBe(other);
  });
});

const ssl: NonNullable<DatabaseConnection["ssl"]> = {
  mode: "verify-full",
  caCert: "ca",
  clientCert: "cert",
  clientKey: "key",
  rejectUnauthorized: true,
};
const tunnel: NonNullable<DatabaseConnection["sshTunnel"]> = {
  enabled: true,
  host: "bastion.internal",
  port: 22,
  username: "ops",
  authMethod: "password",
};

/**
 * Every field the connection store classifies as `secret` moves the key, so the next field classified
 * secret cannot be added without the cache key seeing it.
 *
 * `credentialDigest` is a hand-kept list, and the API key pair was once left out of it.
 * The maps in `src/lib/storage/secret-fields.ts` fail typecheck when a field goes unclassified,
 * so walking them here turns a forgotten field into a red test. A field may be framed by
 * `credentialDigest` or by the fingerprint (`connectionString` is); the walk asks the whole key.
 * A public field that decides identity is outside this walk, so it is added to `credentialDigest` by
 * hand and gets a row in the table of the next block.
 */
describe("providerCacheKey frames every field the connection store classifies as secret", () => {
  /** Where a field of each map sits on a connection: at its root, in `ssl`, or in `sshTunnel`. */
  const placements = new Map<Readonly<Record<string, FieldClass>>, (key: string, value: string) => DatabaseConnection>([
    [CONNECTION_FIELDS, (key, value) => ({ ...base, [key]: value }) as DatabaseConnection],
    [SSL_FIELDS, (key, value) => ({ ...base, ssl: { ...ssl, [key]: value } })],
    [SSH_TUNNEL_FIELDS, (key, value) => ({ ...base, sshTunnel: { ...tunnel, [key]: value } })],
  ]);
  const placementOf = (map: Readonly<Record<string, FieldClass>>) => {
    const place = placements.get(map);
    if (place === undefined) throw new Error("a classification map has no placement in this test");
    return place;
  };
  const secretFields = SECRET_FIELD_MAPS.flatMap((map) =>
    Object.keys(map)
      .filter((key) => map[key] === "secret")
      .map((key) => ({ map, key })),
  );

  test("every classification map has a placement here", () => {
    expect(SECRET_FIELD_MAPS.filter((map) => !placements.has(map))).toEqual([]);
  });

  test("the walk reaches the secrets of all three maps", () => {
    const keys = secretFields.map(({ key }) => key);
    for (const known of ["password", "connectionString", "agentPassword", "clientKey", "privateKey"]) {
      expect(keys).toContain(known);
    }
  });

  test("changing any one of them alone changes the key", async () => {
    const unframed: string[] = [];
    for (const { map, key } of secretFields) {
      const place = placementOf(map);
      if ((await providerCacheKey(place(key, "one"))) === (await providerCacheKey(place(key, "two")))) {
        unframed.push(key);
      }
    }
    expect(unframed).toEqual([]);
  });

  test("the comparison can see two equal keys: a field framed nowhere leaves the key where it was", async () => {
    const place = placementOf(CONNECTION_FIELDS);
    expect(await providerCacheKey(place("color", "one"))).toBe(await providerCacheKey(place("color", "two")));
  });
});

/**
 * The public fields `credentialDigest` frames, each moved alone. The walk above reaches only the
 * fields classified `secret`, so these rows are kept by hand, as the digest's own list is: a field
 * added to the digest gets a row here, and a row whose field the digest drops turns red.
 */
describe("providerCacheKey frames every public field that decides who a connection opens as", () => {
  const rows: [string, DatabaseConnection, DatabaseConnection][] = [
    ["agentUser", { ...base, agentUser: "reader" }, { ...base, agentUser: "writer" }],
    ["ssl.mode", { ...base, ssl: { ...ssl, mode: "require" } }, { ...base, ssl }],
    ["ssl.caCert", { ...base, ssl: { ...ssl, caCert: "other-ca" } }, { ...base, ssl }],
    ["ssl.clientCert", { ...base, ssl: { ...ssl, clientCert: "other-cert" } }, { ...base, ssl }],
    ["ssl.rejectUnauthorized", { ...base, ssl: { ...ssl, rejectUnauthorized: false } }, { ...base, ssl }],
    ["allowInsecureAuth", { ...base, allowInsecureAuth: true }, base],
    ["warehouse", { ...base, warehouse: "analytics" }, { ...base, warehouse: "etl" }],
    [
      "agentReadRoots",
      { ...base, agentReadRoots: ["nsu=urn:plant;s=A"] },
      { ...base, agentReadRoots: ["nsu=urn:plant;s=B"] },
    ],
    ["agentReadRoots present", { ...base, agentReadRoots: ["nsu=urn:plant;s=A"] }, base],
    [
      "agentReadRoots split",
      { ...base, agentReadRoots: ["nsu=urn:p;s=A", "B"] },
      { ...base, agentReadRoots: ["nsu=urn:p;s=A\u0000B"] },
    ],
    ["role", { ...base, role: "STUDIO_RO" }, { ...base, role: "STUDIO_RW" }],
    ["managed", { ...base, managed: true }, base],
    [
      "sshTunnel.authMethod",
      { ...base, sshTunnel: { ...tunnel, authMethod: "privateKey" } },
      { ...base, sshTunnel: tunnel },
    ],
    [
      "sshTunnel.hostKeyFingerprint",
      { ...base, sshTunnel: { ...tunnel, hostKeyFingerprint: "SHA256:one" } },
      { ...base, sshTunnel: { ...tunnel, hostKeyFingerprint: "SHA256:two" } },
    ],
  ];

  test.each(rows)("%s", async (_field, one, two) => {
    expect(await providerCacheKey(one)).not.toBe(await providerCacheKey(two));
  });
});

/**
 * The five fields core framed in fixed places until their engines declared them for themselves (#3309): Snowflake's
 * sign-in method, BigQuery's location, S3's region, Kubernetes' namespace list and MongoDB's authentication database.
 * Each package declares its field with the cache key role, so each still moves its engine's key, framed among the
 * declared fields, and its former fixed place keeps the empty text.
 */
describe("providerCacheKey frames the sign-in method, the location, the region, the namespace list and the authentication database their engines declare (#3309)", () => {
  const MOVED = servingCommittedPackages(
    "provider-snowflake",
    "provider-bigquery",
    "provider-s3",
    "provider-kubernetes",
    "provider-mongodb",
  );
  const rows: [string, string, string, string][] = [
    ["snowflake", "authMethod", "keypair", "pat"],
    ["bigquery", "location", "EU", "US"],
    ["s3", "region", "eu-central-1", "us-east-1"],
    // Kubernetes' namespace list (#3309): a cached provider holds the list it was opened with, so a connection whose
    // list changed must not be handed one that draws the old list.
    ["kubernetes", "namespaces", "shop", "web"],
    // MongoDB looks the user up in the database its authentication database names, so the same user against two of
    // them signs in as two principals.
    ["mongodb", "authSource", "admin", "app"],
  ];

  test.each(rows)(
    "%s's %s moves the key, and the record without it keys apart from both",
    async (type, field, one, two) => {
      const record = (value?: string) =>
        ({ ...base, type, ...(value === undefined ? {} : { [field]: value }) }) as DatabaseConnection;
      const keys = await inPlaceOfFileCatalog(MOVED, async () => {
        expect(MOVED.engines.get(type)?.connection.cacheKeyFields).toContain(field);
        return [
          await providerCacheKey(record(one)),
          await providerCacheKey(record(two)),
          await providerCacheKey(record()),
        ];
      });
      expect(new Set(keys).size).toBe(3);
    },
  );

  test("an empty S3 region and an absent one answer the same key, because both mean us-east-1", async () => {
    const s3 = { ...base, type: "s3" } as DatabaseConnection;
    const [empty, absent] = await inPlaceOfFileCatalog(MOVED, async () => [
      await providerCacheKey({ ...s3, region: "" } as DatabaseConnection),
      await providerCacheKey(s3),
    ]);
    expect(empty).toBe(absent);
  });
});

/**
 * The operator's grant. `managed: true` decides whom an empty credential signs in as: BigQuery and Firestore sign a
 * keyless connection in with the server's own identity only under it. A seed demoted to `managed: false` keeps its id,
 * server and empty credential, so without the grant in the key it was handed the provider opened as the server
 * (BigQuery's and Firestore's provider packages hold the server identity gate in their own tests).
 */
describe("control 3.40: providerCacheKey frames the operator's managed grant", () => {
  const today =
    "7:cluster64:e2db789313b86b9d6312f61cf097d28ccb162834df6429c22d049c2d64f138c564:a955208a182148bc3f483b9983aab19b4d188b568948e46de77efd445e57d7c210:read-write";

  test("two records that differ only in managed answer different keys", async () => {
    expect(await providerCacheKey({ ...base, managed: true })).not.toBe(
      await providerCacheKey({ ...base, managed: false }),
    );
  });

  test("a record without managed and one with managed: false keep today's key, byte for byte", async () => {
    expect(await providerCacheKey(base)).toBe(today);
    expect(await providerCacheKey({ ...base, managed: false })).toBe(today);
  });

  // BigQuery's and Firestore's moves took the keyless Google seeds this case named; the framing reads no engine, so a
  // bundled engine's keyless seed holds it.
  test("a governed-shape keyless seed and its demoted copy never share an entry", async () => {
    const seeded: DatabaseConnection = {
      id: "seed:pg",
      name: "Demo Postgres",
      type: "postgres",
      database: "demo",
      password: "",
      managed: true,
      createdAt: new Date(0),
    };
    const demoted: DatabaseConnection = { ...seeded, managed: false };
    expect(await providerCacheKey(seeded)).not.toBe(await providerCacheKey(demoted));
    expect(await providerCacheKey(seeded, undefined, "alice-subject")).not.toBe(
      await providerCacheKey(demoted, undefined, "alice-subject"),
    );
  });
});

/**
 * The literal-mode marker. A seed-file row read in literal mode (SEED_LITERAL_VALUES) carries LITERAL_SEED_FILE, and
 * such a row is not server-written, so it never signs in with the server's own identity. The operator loader reads
 * the mode on every call, so the same record can arrive with and without the marker; a provider opened without it must
 * never be handed to the record carrying it. Framed last and only when set, so every other key stays byte for byte.
 */
describe("control 3.40: providerCacheKey frames the literal-mode seed-file marker", () => {
  const seeded: DatabaseConnection & WithLiteralSeedFile = {
    id: "seed:pg",
    name: "Demo Postgres",
    type: "postgres",
    database: "demo",
    password: "",
    managed: true,
    createdAt: new Date(0),
  };
  const today =
    "7:seed:pg64:be264923070ec120ecf0c798409432a76a4596a3b73001d95f7c4fd6e8ef46d464:e418ef0ce22bc6e06582a93c1f496129e56c82f0f40e5891a880559a71b3ff6e10:read-write";

  test("the same record with and without the marker answers different keys", async () => {
    expect(await providerCacheKey({ ...seeded, [LITERAL_SEED_FILE]: true })).not.toBe(await providerCacheKey(seeded));
    expect(await providerCacheKey({ ...seeded, [LITERAL_SEED_FILE]: true }, undefined, "alice-subject")).not.toBe(
      await providerCacheKey(seeded, undefined, "alice-subject"),
    );
  });

  test("the operator's mark, whose open reaches private hosts, answers a key of its own", async () => {
    const marked = await providerCacheKey({ ...seeded, [OPERATOR_SEED]: true });
    expect(marked).not.toBe(await providerCacheKey(seeded));
    expect(marked).not.toBe(await providerCacheKey({ ...seeded, [LITERAL_SEED_FILE]: true }));
  });

  test("a record without the marker keeps today's key, byte for byte", async () => {
    expect(await providerCacheKey(seeded)).toBe(today);
  });
});

/**
 * The owner of a per-user provider (docs/GOVERNANCE.md#per-user-providers). Under governance every user of a connection
 * gets a provider of their own, so the key frames the user's identity provider subject as one more length-framed part.
 * Without an owner the key is today's, byte for byte, which is what keeps an install without governance exactly as it
 * was. An engine granted a single-writer file, one handle per file, leaves the owner out, because a provider per
 * user would be a second handle on the file.
 */
describe("control 0.9: providerCacheKey frames the owner of a per-user provider", () => {
  const libredb: DatabaseConnection = {
    id: "store",
    name: "Store",
    type: "libredb",
    database: "/srv/data/store.libredb",
    createdAt: new Date(0),
  };
  /** A connection of the legacy stand-in, whose record a case crafts to read the file-access posture. */
  const posture: DatabaseConnection = {
    id: "local",
    name: "Local",
    type: PACKAGE_STAND_IN.type,
    host: "db.example.test",
    database: "app",
    createdAt: new Date(0),
  };

  test("an owner appends a framed segment, no owner is byte-identical, and libredb ignores the owner", async () => {
    // The key this connection answered before owners existed, pinned byte for byte.
    const today =
      "7:cluster64:e2db789313b86b9d6312f61cf097d28ccb162834df6429c22d049c2d64f138c564:a955208a182148bc3f483b9983aab19b4d188b568948e46de77efd445e57d7c210:read-write";
    expect(await providerCacheKey(base)).toBe(today);
    expect(await providerCacheKey(base, undefined, undefined)).toBe(today);

    // The owner is the last part, framed like every other one, so two subjects never answer one key.
    expect(await providerCacheKey(base, undefined, "alice-subject")).toBe(`${today}19:owner:alice-subject`);
    expect(await providerCacheKey(base, true, "f:ldap-1:bob")).toBe(`${today}18:owner:f:ldap-1:bob`);
    // After the file-access posture, on an engine whose record reads one and keeps no single-writer file: the legacy
    // stand-in, the embedded store since PostgreSQL's move into its provider package (#3177), crafted so.
    const crafted = craftedCatalog({
      [PACKAGE_STAND_IN.type]: { readsFileAccessPosture: true, singleWriterFile: false },
    });
    await inPlaceOfFileCatalog(crafted, async () => {
      const denied = await providerCacheKey(posture, false);
      expect(denied.endsWith("-deny-file-access")).toBe(true);
      expect(await providerCacheKey(posture, false, "alice-subject")).toBe(`${denied}19:owner:alice-subject`);
    });

    for (const connection of [libredb]) {
      for (const posture of [true, false]) {
        expect(await providerCacheKey(connection, posture, "alice-subject")).toBe(
          await providerCacheKey(connection, posture),
        );
      }
    }
  });
});

describe("providerCacheKey frames each field a package engine declares that the key frames", () => {
  /** The planted declaring engine's catalog, its register row granting three of its declared fields a looser class. */
  const declaringCatalog = () => {
    const pkg = admittedFor("acme-cache-declared", admittedManifest(DECLARING_ENGINE, withPlantedDeclaredFields));
    return composeServerCatalog(
      [pkg],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, DECLARING_ENGINE, DECLARED_FIELD_GRANTS)]),
    );
  };
  const declaring = {
    id: "declared",
    name: "Declared",
    type: DECLARING_ENGINE,
    host: "db.internal",
    port: 7000,
    createdAt: new Date(0),
  } as unknown as DatabaseConnection;
  const keyOf = (fields: Record<string, unknown>) =>
    providerCacheKey({ ...declaring, ...fields } as unknown as DatabaseConnection);

  test("a declared field stored as secret or stating cacheKey true splits the key, and a granted readable one stating false does not", async () => {
    await inPlaceOfFileCatalog(declaringCatalog(), async () => {
      const phrase = randomUUID();
      const none = await keyOf({});
      // tenantPhrase is declared secret; planNote is declared identity and never granted, so it is stored as secret
      // and framed although its declaration states cacheKey false.
      expect(await keyOf({ tenantPhrase: phrase })).not.toBe(none);
      expect(await keyOf({ tenantPhrase: phrase })).not.toBe(await keyOf({ tenantPhrase: randomUUID() }));
      expect(await keyOf({ planNote: phrase })).not.toBe(none);
      // tenantRegion is granted identity and states cacheKey true: readable, and framed.
      expect(await keyOf({ tenantRegion: "us" })).not.toBe(none);
      expect(await keyOf({ tenantRegion: "us" })).not.toBe(await keyOf({ tenantRegion: "eu" }));
      // Framed by name, so one value in either field answers two keys.
      expect(await keyOf({ planNote: phrase })).not.toBe(await keyOf({ tenantPhrase: phrase }));
      expect(await keyOf({ tenantRegion: phrase })).not.toBe(await keyOf({ tenantPhrase: phrase }));
      // A value that is not text is framed as what it is, never read as no value.
      expect(await keyOf({ tenantPhrase: 7 })).not.toBe(none);
      expect(await keyOf({ tenantPhrase: 7 })).not.toBe(await keyOf({ tenantPhrase: "7" }));
      // An empty or null value is no value: the key without one.
      expect(await keyOf({ tenantPhrase: "" })).toBe(none);
      expect(await keyOf({ tenantRegion: null })).toBe(none);
      // Granted public fields that state cacheKey false decide no provider.
      expect(await keyOf({ viewNote: randomUUID(), routeMap: "a -> b" })).toBe(none);
    });
  });

  test("the engine record holds the fields its key frames, in declaration order", () => {
    const engine = declaringCatalog().engines.get(DECLARING_ENGINE);
    expect(engine?.connection.cacheKeyFields).toEqual(["tenantRegion", "tenantPhrase", "planNote"]);
    expect(Object.isFrozen(engine?.connection.cacheKeyFields)).toBe(true);
  });

  test("a connection that sets no declared cache-key field keeps its key byte for byte, and a declared one is framed in the mechanism's place", async () => {
    await inPlaceOfFileCatalog(declaringCatalog(), async () => {
      const connection = { ...declaring, tenantRegion: "us" } as unknown as DatabaseConnection;
      // The credential digest's eleventh of its 27 fixed parts holds each declared key field the connection sets,
      // <name>=<JSON value> length-framed; every other part is empty here, and no optional part follows.
      const piece = 'tenantRegion="us"';
      const slot = `${piece.length}:${piece}`;
      const framed = `${"0:".repeat(10)}${slot.length}:${slot}${"0:".repeat(16)}`;
      const digest = createHash("sha256").update(framed, "utf8").digest("hex");
      const server = await connectionFingerprint(connection, []);
      const frame = (value: string) => `${value.length}:${value}`;
      expect(await providerCacheKey(connection)).toBe(
        `${frame("declared")}${frame(server)}${frame(digest)}${frame("read-write")}`,
      );
      // No declared key field set: the slot is empty, as it is for every engine that declares none.
      const none = createHash("sha256").update("0:".repeat(27), "utf8").digest("hex");
      expect(await providerCacheKey(declaring)).toBe(
        `${frame("declared")}${frame(await connectionFingerprint(declaring, []))}${frame(none)}${frame("read-write")}`,
      );
    });
  });

  test("the key frames the engine's declared fingerprint fields through the server part", async () => {
    const pkg = admittedFor(
      "acme-cache-lanes",
      admittedManifest(
        "acmelanes",
        withDeclaredFields([{ name: "brokerLane", class: "identity", cacheKey: false, fingerprint: true }]),
      ),
    );
    const granted = { connectionFieldClasses: [{ field: "brokerLane", class: "identity" }] } as const;
    const catalog = composeServerCatalog(
      [pkg],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, "acmelanes", granted)]),
    );
    await inPlaceOfFileCatalog(catalog, async () => {
      const lane = { ...declaring, type: "acmelanes", brokerLane: "east" } as unknown as DatabaseConnection;
      const none = createHash("sha256").update("0:".repeat(27), "utf8").digest("hex");
      const frame = (value: string) => `${value.length}:${value}`;
      // The server part is the fingerprint with the engine's fingerprint fields; the credential part frames nothing,
      // since the field states cacheKey false and Studio grants it identity.
      expect(await providerCacheKey(lane)).toBe(
        `${frame("declared")}${frame(await connectionFingerprint(lane, ["brokerLane"]))}${frame(none)}${frame("read-write")}`,
      );
      expect(await connectionFingerprint(lane, ["brokerLane"])).not.toBe(await connectionFingerprint(lane, []));
    });
  });

  test("a connection that sets no declared secret keeps the key it had, byte for byte", async () => {
    // The pinned key of `base`, which the owner case above pins too: PostgreSQL declares no field of its own.
    expect(await providerCacheKey(base)).toBe(
      "7:cluster64:e2db789313b86b9d6312f61cf097d28ccb162834df6429c22d049c2d64f138c564:a955208a182148bc3f483b9983aab19b4d188b568948e46de77efd445e57d7c210:read-write",
    );
    // A declared name on a connection of an engine that does not declare it is no field of that engine.
    expect(await providerCacheKey({ ...base, tenantPhrase: randomUUID() } as DatabaseConnection)).toBe(
      await providerCacheKey(base),
    );
  });
});

describe("a type outside the union is refused by name, never read as another engine's row (FND-1)", () => {
  const typed = (value: unknown): DatabaseConnection => ({ ...base, type: value as string });

  /** The shape of the `UnknownProviderError` `call` rejects with, or "returned" when it settles with a key. */
  const refusalRejectedBy = async (call: () => Promise<unknown>) => {
    try {
      await call();
    } catch (error) {
      if (error instanceof UnknownProviderError) return shapeOfRefusal(error);
      throw error;
    }
    return "returned";
  };

  test.each(OUTSIDE_THE_UNION)("providerOwner refuses %s", (_label, value) => {
    expect(refusalThrownBy(() => providerOwner(typed(value), "alice-subject"))).toEqual(refusalOf(value));
  });

  /** Each value outside the union under each file-access posture a caller can pass. */
  const underEachPosture = OUTSIDE_THE_UNION.flatMap(([label, value]) =>
    [undefined, true, false].map((posture) => [label, value, posture] as const),
  );

  test.each(underEachPosture)(
    "providerCacheKey refuses %s with posture %s before it frames anything",
    async (_label, value, posture) => {
      expect(await refusalRejectedBy(() => providerCacheKey(typed(value), posture, "alice-subject"))).toEqual(
        refusalOf(value),
      );
    },
  );

  test("a type id keeps its owner and its key", async () => {
    expect(providerOwner(base, "alice-subject")).toBe("alice-subject");
    expect(await refusalRejectedBy(() => providerCacheKey(base, false, "alice-subject"))).toBe("returned");
  });
});

describe("control 3.17: the handle of an engine that reads the posture", () => {
  test("a denied caller of an engine that reads the posture cannot reuse an administrator's handle", async () => {
    const connection: DatabaseConnection = {
      id: "posture",
      name: "Posture",
      type: PACKAGE_STAND_IN.type,
      host: "db.example.test",
      database: "app",
      createdAt: new Date(0),
    };
    const segment = `${connection.type}-deny-file-access`;
    await inPlaceOfFileCatalog(craftedCatalog({ [connection.type]: { readsFileAccessPosture: true } }), async () => {
      expect(await providerCacheKey(connection, false)).not.toBe(await providerCacheKey(connection, true));
      expect((await providerCacheKey(connection, false)).endsWith(`${segment.length}:${segment}`)).toBe(true);
    });
    // Studio's own row of the stand-in reads no posture, so both callers share one key.
    expect(await providerCacheKey(connection, false)).toBe(await providerCacheKey(connection, true));
  });
});
