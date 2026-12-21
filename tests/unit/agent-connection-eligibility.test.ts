/**
 * Which connections a run may be STARTED on (#329 follow-up).
 *
 * A run persists a connection id and no credential, so the process that resumes it
 * re-resolves that id server-side. The question the rail has to answer is therefore
 * not "can I avoid shipping credentials" (that is `buildConnectionPayload`, whose own two
 * arms are pinned at the bottom of this file) but "will `seed:<id>` still reach the SAME
 * database later". The two answers coincide for a
 * managed connection and for a browser-only one, and diverge for the editable copy of
 * a seed — which is exactly what a zero-config deployment ships, and what left the
 * rail unable to start anything at all.
 *
 * The last test here is the anti-drift pin this needs: it takes the real seed
 * writers' output, puts it through the same JSON round trip the browser copy makes,
 * and asserts the payload builder's requirement still accepts it. A seed descriptor
 * that changed shape, or a rule that got stricter, fails here rather than in a
 * container.
 */

import { describe, expect, test, afterAll, beforeAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseConnection } from "@/lib/types";
import {
  buildConnectionPayload,
  connectionResolutionKey,
  hasSeedOrigin,
  resolveAgentRunConnectionId,
  type ManagedConnectionPayload,
  type ServedSeeds,
} from "@/hooks/use-connection-payload";
import { declaredFieldNames } from "@/lib/catalog/client-catalog";
import type { OwnConnectionsKnown } from "@/lib/connection-policy";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_PATH,
  plantDeclaredSample,
  plantSecondDeclaredSample,
  SECOND_SAMPLE_PATH,
} from "../helpers/planted-declared-sample";
import { DECLARED_FIELD_NAMES, DECLARING_ENGINE, declaredFieldsCatalog } from "../helpers/planted-declared-fields";
import { publishedClientCatalog } from "../helpers/planted-client-catalog";

/** A seed descriptor as `GET /api/connections/managed` serializes it. */
function descriptor(overrides: Partial<ManagedConnectionPayload> = {}): ManagedConnectionPayload {
  return {
    id: "seed:sales",
    seedId: "sales",
    name: "Sales",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    database: "sales",
    user: "reader",
    password: "s3cret",
    managed: false,
    createdAt: "1970-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** The copy `use-connection-manager` persists for an editable (managed:false) seed. */
function browserCopy(from: ManagedConnectionPayload, edits: Partial<DatabaseConnection> = {}): DatabaseConnection {
  const serialized = JSON.parse(JSON.stringify(from)) as ManagedConnectionPayload;
  return { ...serialized, createdAt: new Date(serialized.createdAt), managed: false, ...edits };
}

/** A seed list the server actually served — the ONLY thing an empty one may mean. */
function loaded(...seeds: ManagedConnectionPayload[]): ServedSeeds {
  return { loaded: true, seeds };
}

/**
 * What the browser knows of the server's own-connections answer, for the seed connections below, which never read it:
 * the server offers a user's own connections, so a seed copy that answers no id is not one for want of that.
 */
const OWN_OFFERED: OwnConnectionsKnown = { state: "answered", availability: { available: true, unmet: [] } };

/** The id a run may be started on, dropping the reason the tests below do not read. */
function startableId(conn: DatabaseConnection, servedSeeds: ServedSeeds): string | null {
  return resolveAgentRunConnectionId(conn, servedSeeds, [], OWN_OFFERED).id;
}

describe("which connection a run may be started on", () => {
  test("a managed connection is startable by id without consulting any descriptor", () => {
    const managed: DatabaseConnection = {
      id: "seed:sales",
      seedId: "sales",
      name: "Sales",
      type: "postgres",
      managed: true,
      createdAt: new Date(0),
    };

    expect(startableId(managed, loaded())).toBe("seed:sales");
  });

  describe("a user's own connection, one with no seed origin", () => {
    const userConn = (id: string): DatabaseConnection => ({
      id,
      name: "Local scratch",
      type: "postgres",
      host: "localhost",
      createdAt: new Date(0),
    });
    const served = loaded(descriptor());

    test("a user connection gets its own: id while the server offers it", () => {
      expect(
        resolveAgentRunConnectionId(userConn("c1"), served, [], {
          state: "answered",
          availability: { available: true, unmet: [] },
        }),
      ).toEqual({ id: "own:c1" });
    });

    test("while unavailable it names every unmet condition", () => {
      expect(
        resolveAgentRunConnectionId(userConn("c1"), served, [], {
          state: "answered",
          availability: { available: false, unmet: ["STORAGE_LOCAL", "SWITCH_OFF"] },
        }),
      ).toEqual({ id: null, reason: "own-connections-unavailable", unmet: ["STORAGE_LOCAL", "SWITCH_OFF"] });
    });

    test("a policy that could not be read names that", () => {
      expect(resolveAgentRunConnectionId(userConn("c1"), served, [], { state: "unread" })).toEqual({
        id: null,
        reason: "own-connections-unavailable",
        unmet: ["POLICY_UNREAD"],
      });
    });

    // A stored record keeps a null seedId through JSON, and an empty one reads the same: neither is a seed's copy.
    test.each([null, ""])("a stored record with seedId %j has no seed origin and gets its own: id", (seedId) => {
      const stored = { ...userConn("c1"), seedId } as unknown as DatabaseConnection;
      expect(hasSeedOrigin(stored)).toBe(false);
      expect(
        resolveAgentRunConnectionId(stored, served, [], {
          state: "answered",
          availability: { available: true, unmet: [] },
        }),
      ).toEqual({ id: "own:c1" });
    });

    test("a record with a seedId has a seed origin", () => {
      expect(hasSeedOrigin({ ...userConn("seed:b"), seedId: "b" })).toBe(true);
    });

    test("before the first policy read answers there is no id and nothing to name yet", () => {
      expect(resolveAgentRunConnectionId(userConn("c1"), served, [], { state: "pending" })).toEqual({
        id: null,
        reason: "own-connections-pending",
      });
    });
  });

  test("an untouched copy of an editable seed is startable by id", () => {
    const server = descriptor();

    expect(startableId(browserCopy(server), loaded(server))).toBe("seed:sales");
  });

  test("a copy whose seed the server no longer serves is not startable", () => {
    const server = descriptor();

    expect(startableId(browserCopy(server), loaded(descriptor({ seedId: "other" })))).toBeNull();
  });

  // The whole reason the rule is not just "has a seedId": the server would resolve
  // `seed:sales` to ITS descriptor, so a run started here would investigate a
  // different database than the one the user is looking at, and say nothing.
  test("a copy edited to reach a different database is not startable", () => {
    const server = descriptor();

    expect(startableId(browserCopy(server, { database: "somewhere-else" }), loaded(server))).toBeNull();
  });

  test("a Trino copy with a different session schema is not startable by the seed id", () => {
    const server = descriptor({ type: "trino", database: "memory", schema: "default" });
    expect(startableId(browserCopy(server), loaded(server))).toBe("seed:sales");
    expect(startableId(browserCopy(server, { schema: "other" }), loaded(server))).toBeNull();
  });

  test("a copy given different credentials is not startable", () => {
    const server = descriptor();

    expect(startableId(browserCopy(server, { password: "different" }), loaded(server))).toBeNull();
  });

  test("a Kafka copy that authenticates by another SASL mechanism is not startable by the seed id", () => {
    // A broker keeps a SCRAM credential per mechanism, so the same user and password under another
    // mechanism are another principal's secret (#1088). Kafka declares the mechanism for itself, and every field an
    // engine declares is a resolution field, so the page hands the engine's declared names in.
    const declared = ["saslMechanism"];
    const startable = (conn: DatabaseConnection, served: ServedSeeds) =>
      resolveAgentRunConnectionId(conn, served, declared, OWN_OFFERED).id;
    const server = descriptor({
      type: "kafka",
      port: 9092,
      database: undefined,
      saslMechanism: "SCRAM-SHA-512",
    } as never);
    expect(startable(browserCopy(server), loaded(server))).toBe("seed:sales");
    expect(startable(browserCopy(server, { saslMechanism: "SCRAM-SHA-256" } as never), loaded(server))).toBeNull();
    expect(startable(browserCopy(server, { saslMechanism: undefined } as never), loaded(server))).toBeNull();
  });

  test("a copy naming another warehouse, or none, is not startable by the seed id (X21)", () => {
    // Which compute a statement runs on, and which warehouse it resumes and bills: two copies differing only here reach
    // different compute, so it is a resolution field.
    const server = descriptor({ type: "databend", port: 443, warehouse: "small-xy2t" });
    expect(startableId(browserCopy(server), loaded(server))).toBe("seed:sales");
    expect(startableId(browserCopy(server, { warehouse: "large-ab12" }), loaded(server))).toBeNull();
    expect(startableId(browserCopy(server, { warehouse: undefined }), loaded(server))).toBeNull();
  });

  test("an S3 copy naming another region, or none, is not startable by the seed id, since S3 declares the region for itself (#3309)", () => {
    // The scope every S3 request is signed for: a server with a region of its own refuses another one, so the
    // region is a resolution field, on the warehouse reasoning, read as a field S3's package declares.
    const declared = declaredFieldNames(publishedClientCatalog(), "s3");
    expect(declared).toContain("region");
    const server = descriptor({ type: "s3", region: "eu-central-1" } as Partial<ManagedConnectionPayload>);
    const startableS3 = (edits: Record<string, unknown>) =>
      resolveAgentRunConnectionId(
        browserCopy(server, edits as Partial<DatabaseConnection>),
        loaded(server),
        declared,
        OWN_OFFERED,
      ).id;
    expect(startableS3({})).toBe("seed:sales");
    expect(startableS3({ region: "us-east-1" })).toBeNull();
    expect(startableS3({ region: undefined })).toBeNull();
  });

  test("a Kubernetes copy listing other namespaces is startable by the seed id, and one naming another TLS server name is not, since Kubernetes declares both for itself and the namespace list as cosmetic (#3309)", () => {
    // The namespace list changes only which namespaces the tree draws; the TLS server name picks which cluster answers
    // behind one host and port. The page's catalog leaves the cosmetic field out of the names a key reads.
    const declared = declaredFieldNames(publishedClientCatalog(), "kubernetes");
    expect(declared).toEqual(["tlsServerName"]);
    const server = descriptor({
      type: "kubernetes",
      port: 6443,
      namespaces: "shop",
      tlsServerName: "api.cluster.internal",
    } as Partial<ManagedConnectionPayload>);
    const startableKubernetes = (edits: Record<string, unknown>) =>
      resolveAgentRunConnectionId(
        browserCopy(server, edits as Partial<DatabaseConnection>),
        loaded(server),
        declared,
        OWN_OFFERED,
      ).id;
    expect(startableKubernetes({})).toBe("seed:sales");
    expect(startableKubernetes({ namespaces: "shop billing" })).toBe("seed:sales");
    expect(startableKubernetes({ namespaces: undefined })).toBe("seed:sales");
    expect(startableKubernetes({ tlsServerName: "other.cluster.internal" })).toBeNull();
    expect(startableKubernetes({ tlsServerName: undefined })).toBeNull();
  });

  // The field a hand-written comparison forgets: it changes which role the agent
  // executes as, which is the whole point of the least-privilege profile (#328).
  test("a copy carrying its own agent credentials is not startable", () => {
    const server = descriptor();
    const copy = browserCopy(server, { agentUser: "agent_ro", agentPassword: "pw" });

    expect(startableId(copy, loaded(server))).toBeNull();
  });

  test("presentation-only edits leave a copy startable", () => {
    const server = descriptor();
    const renamed = browserCopy(server, {
      name: "My sales DB",
      color: "#ff0000",
      group: "work",
      environment: "development",
      createdAt: new Date("2026-08-12T00:00:00.000Z"),
    });

    expect(startableId(renamed, loaded(server))).toBe("seed:sales");
  });

  // #1089. The mode says what a connection may DO, not which database it reaches or as whom, so a
  // copy differing only in it still reaches the seed's database with the seed's credentials, and a run
  // started on the seed's id runs under the seed's own mode.
  test("a copy differing only in its read-only mode is startable by the seed id", () => {
    const server = descriptor();

    expect(startableId(browserCopy(server, { readOnly: true }), loaded(server))).toBe("seed:sales");
    expect(startableId(browserCopy(server, { readOnly: false }), loaded(server))).toBe("seed:sales");
  });

  // B37. A seed list that was never read is not an empty seed list. Deciding
  // "browser-only" from it states a conclusion about the SERVER's copy that nothing
  // measured — and it is wrong for exactly the connections this application seeds itself.
  test("a seed copy is not judged browser-only while the served list is unread", () => {
    const copy = browserCopy(descriptor());

    expect(resolveAgentRunConnectionId(copy, { loaded: false }, [], OWN_OFFERED)).toEqual({
      id: null,
      reason: "seed-config-unreadable",
    });
  });

  // The control: a served list that is genuinely empty HAS been measured, so the
  // browser-only verdict is the honest one there.
  test("a seed copy the server does not serve is browser-only, empty list and all", () => {
    const copy = browserCopy(descriptor());

    expect(resolveAgentRunConnectionId(copy, loaded(), [], OWN_OFFERED)).toEqual({ id: null, reason: "browser-only" });
  });

  // An unread list changes nothing for a MANAGED connection: it only exists in the list
  // because the server served it, and its id is the server's own.
  test("a managed connection stays startable while the served list is unread", () => {
    const managed: DatabaseConnection = {
      id: "seed:sales",
      seedId: "sales",
      name: "Sales",
      type: "postgres",
      managed: true,
      createdAt: new Date(0),
    };

    expect(resolveAgentRunConnectionId(managed, { loaded: false }, [], OWN_OFFERED)).toEqual({ id: "seed:sales" });
  });

  describe("nested transport settings", () => {
    const withSsl = descriptor({ ssl: { mode: "require", rejectUnauthorized: true } });

    test("an identical TLS block leaves a copy startable", () => {
      expect(startableId(browserCopy(withSsl), loaded(withSsl))).toBe("seed:sales");
    });

    test("a changed TLS field makes a copy unstartable", () => {
      const relaxed = browserCopy(withSsl, { ssl: { mode: "require", rejectUnauthorized: false } });

      expect(startableId(relaxed, loaded(withSsl))).toBeNull();
    });

    test("adding a TLS block the descriptor does not have makes a copy unstartable", () => {
      const server = descriptor();
      const added = browserCopy(server, { ssl: { mode: "disable" } });

      expect(startableId(added, loaded(server))).toBeNull();
    });

    test("dropping the descriptor's TLS block makes a copy unstartable", () => {
      const dropped = browserCopy(withSsl);
      delete (dropped as { ssl?: unknown }).ssl;

      expect(startableId(dropped, loaded(withSsl))).toBeNull();
    });

    test("a changed SSH tunnel makes a copy unstartable", () => {
      const tunnelled = descriptor({
        sshTunnel: { enabled: true, host: "bastion", port: 22, username: "ops", authMethod: "password" },
      });
      const rerouted = browserCopy(tunnelled, {
        sshTunnel: { enabled: true, host: "other-bastion", port: 22, username: "ops", authMethod: "password" },
      });

      expect(startableId(rerouted, loaded(tunnelled))).toBeNull();
    });
  });
});

/**
 * The reason this test exists: the two connections a default deployment ships are the ONLY
 * ones most installations have, so if the eligibility rule rejects them the whole
 * agent surface is unreachable out of the box. Nothing else in the suite compares
 * the seed writers' real output against the rule that consumes it.
 */
describe("the connections a default deployment ships", () => {
  let builders: { seedId: string; build: () => { seedId: string } }[] = [];
  // Two samples bundled packages declare, as SQLite's and LibreDB's packages do (tests/helpers/planted-declared-sample.ts):
  // a default deployment ships both.
  const artifact = mkdtempSync(path.join(tmpdir(), "libredb-eligibility-artifact-"));
  const secondArtifact = mkdtempSync(path.join(tmpdir(), "libredb-eligibility-second-artifact-"));

  beforeAll(async () => {
    process.env[PLANTED_SAMPLE_PATH] = "/tmp/libredb-eligibility-sample.db";
    process.env[SECOND_SAMPLE_PATH] = "/tmp/libredb-eligibility-second-sample.db";
    const { sampleAdmissions, sampleConnection } = await import("@/lib/seed/samples");
    const packages = {
      declared: [plantDeclaredSample(artifact).declared, plantSecondDeclaredSample(secondArtifact).declared],
      refused: new Map(),
    };
    builders = sampleAdmissions(packages, PLANTED_FIRST_ORDER).map(({ type, spec, target }) => ({
      seedId: spec.seedId,
      build: () => sampleConnection(type, spec, target),
    }));
  });

  afterAll(() => {
    delete process.env[PLANTED_SAMPLE_PATH];
    delete process.env[SECOND_SAMPLE_PATH];
    rmSync(artifact, { recursive: true, force: true });
    rmSync(secondArtifact, { recursive: true, force: true });
  });

  test("both built-in samples can start a run", () => {
    expect(builders).toHaveLength(2);

    for (const { seedId, build } of builders) {
      const served = JSON.parse(JSON.stringify(build())) as ManagedConnectionPayload;
      const stored = browserCopy(served);

      expect(startableId(stored, loaded(served))).toBe(`seed:${seedId}`);
    }
  });
});

/**
 * `buildConnectionPayload` — the other question, and the reason it belongs beside this
 * one: both decide what a request body may say about a connection, and they disagree
 * on purpose. The managed arm is a credential boundary, not a formatting choice: a
 * seed travels as a bare `seed:<id>` reference so nothing about how to authenticate
 * leaves the server's own configuration, and a browser-held connection has to travel
 * whole because the server has no other way to reach it.
 *
 * Pinned here rather than in a file of its own because this is the process that
 * measures this module: a test that only loads it records no line data for it at all.
 */
describe("what a request body says about a connection", () => {
  const plain = (overrides: Partial<DatabaseConnection> = {}): DatabaseConnection => ({
    id: "conn-1",
    name: "Sales",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    user: "reader",
    password: "secret",
    database: "sales",
    createdAt: new Date(0),
    ...overrides,
  });

  test("a managed connection travels as a seed reference, carrying no credential", () => {
    const payload = buildConnectionPayload(plain({ managed: true, seedId: "sales" }));

    expect(payload).toEqual({ connectionId: "seed:sales" });
    // The point of the arm, asserted rather than assumed: nothing about how to
    // authenticate is in the body at all.
    expect(JSON.stringify(payload)).not.toContain("secret");
  });

  test("a browser-held connection travels whole, because the server cannot rebuild it", () => {
    const conn = plain();

    expect(buildConnectionPayload(conn)).toEqual({ connection: conn });
  });

  test("a seedId without `managed` is not a seed reference: the copy may point elsewhere", () => {
    const conn = plain({ seedId: "sales" });

    expect(buildConnectionPayload(conn)).toEqual({ connection: conn });
  });

  test("`managed` with no seedId has no id to reference, so it travels whole", () => {
    const conn = plain({ managed: true });

    expect(buildConnectionPayload(conn)).toEqual({ connection: conn });
  });
});

describe("which database a connection would be read from", () => {
  /** The smallest connection the type allows, so each test varies one field and nothing else. */
  const base: DatabaseConnection = {
    id: "c1",
    name: "Sales",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    database: "sales",
    user: "reader",
    createdAt: new Date(0),
  };

  test("a field that cannot move the database does not move the key", () => {
    // Each of these is classified `cosmetic` in CONNECTION_RELEVANCE, and the reason the
    // key exists is that a panel keyed on the connection OBJECT re-read whenever a parent
    // rebuilt it. `queryTimeout` is the one that got past a hand-written list and destroyed
    // a snapshot whose read was still in flight.
    const same = connectionResolutionKey(base, []);

    expect(connectionResolutionKey({ ...base, name: "Sales (prod)" }, [])).toBe(same);
    expect(connectionResolutionKey({ ...base, queryTimeout: 60_000 }, [])).toBe(same);
    expect(connectionResolutionKey({ ...base, id: "c2" }, [])).toBe(same);
    expect(connectionResolutionKey({ ...base, createdAt: new Date(1) }, [])).toBe(same);
    expect(connectionResolutionKey({ ...base, color: "red", group: "prod", environment: "production" }, [])).toBe(same);
  });

  test("the read-only mode does not move the key (#1089)", () => {
    // What a connection may do is not which database a read reaches: a panel keyed on this must not
    // read again because the mode was switched.
    const same = connectionResolutionKey(base, []);

    expect(connectionResolutionKey({ ...base, readOnly: true }, [])).toBe(same);
    expect(connectionResolutionKey({ ...base, readOnly: false }, [])).toBe(same);
  });

  test("a field that moves the database moves the key", () => {
    const same = connectionResolutionKey(base, []);

    expect(connectionResolutionKey({ ...base, host: "elsewhere" }, [])).not.toBe(same);
    expect(connectionResolutionKey({ ...base, database: "other" }, [])).not.toBe(same);
    expect(connectionResolutionKey({ ...base, user: "someone-else" }, [])).not.toBe(same);
    expect(connectionResolutionKey({ ...base, port: 5433 }, [])).not.toBe(same);
  });

  test("a register map moves the key, because the panels keyed on it hold the previous map's tree", () => {
    // Modbus's map is NOT a target and NOT a credential, so the summary criterion - which database,
    // and as whom - does not reach it: the same device answers, to the same nobody, either way. The
    // reason it is `resolution` is what READS this key. `use-provider-metadata` makes it part of
    // `readKey`, `use-connection-pulse` keys the pulse on it and `SchemaDiff` keys its snapshot on
    // it, so a map that changed while the key did not would leave the previous map's points drawn.
    //
    // And the map DEFINES the names rather than filtering them, which is why Kubernetes' namespace
    // list is `cosmetic` and this is not: `volts` is one address under one document and another
    // under the next, so the two are not two views of one answer.
    // Modbus declares the map for itself, so the key reads it among the engine's declared names, as the browser
    // passes them from the engine's catalog entry.
    const declared = ["registerMap"];
    const modbus = (registerMap?: string) =>
      ({ ...base, type: "modbus", ...(registerMap === undefined ? {} : { registerMap }) }) as DatabaseConnection;
    const same = connectionResolutionKey(modbus(), declared);
    const one = JSON.stringify([{ name: "volts", unitId: 1, table: "holding_register", address: 100, type: "uint16" }]);
    // The same NAME over a different address is what the key has to separate, so the two documents
    // are made the SAME LENGTH and the test MEASURES that rather than claiming it: any byte of
    // difference moves the key on its own, because the key carries the whole document, and a case
    // whose two maps differ in length would pass without ever reaching the address. `unit` is the
    // padding - a unit of measure a coil can carry - chosen to bring this document to the other's
    // eighty-six bytes.
    const other = JSON.stringify([
      { name: "volts", unitId: 3, table: "coil", address: 5, type: "bool", unit: "on/off" },
    ]);
    expect(Buffer.byteLength(other, "utf8")).toBe(Buffer.byteLength(one, "utf8"));

    expect(connectionResolutionKey(modbus(one), declared)).not.toBe(same);
    expect(connectionResolutionKey(modbus(other), declared)).not.toBe(connectionResolutionKey(modbus(one), declared));
  });

  test("a container present on one side only is a difference, and so is a field inside it", () => {
    // The nested tables are read the same way as the top one, and an absent container is
    // not an empty one: adding SSL changes where and as whom the connection connects.
    const plain = connectionResolutionKey(base, []);
    const withSsl = connectionResolutionKey({ ...base, ssl: { mode: "require" } }, []);

    expect(withSsl).not.toBe(plain);
    expect(connectionResolutionKey({ ...base, ssl: { mode: "disable" } }, [])).not.toBe(withSsl);

    const tunnel: DatabaseConnection = {
      ...base,
      sshTunnel: { enabled: true, host: "bastion", port: 22, username: "ops", authMethod: "password" },
    };
    expect(connectionResolutionKey(tunnel, [])).not.toBe(plain);
    // ...but the fingerprint is classified cosmetic: pinning the bastion we were already
    // going to use does not repoint anything.
    expect(
      connectionResolutionKey({ ...tunnel, sshTunnel: { ...tunnel.sshTunnel!, hostKeyFingerprint: "ab:cd" } }, []),
    ).toBe(connectionResolutionKey(tunnel, []));
  });

  test("insertion order does not change the key", () => {
    // Two builders producing the same connection in a different order must key the same,
    // or the panel reads again for a difference that is not one.
    const reordered: DatabaseConnection = {
      createdAt: base.createdAt,
      user: base.user,
      database: base.database,
      port: base.port,
      host: base.host,
      type: base.type,
      name: base.name,
      id: base.id,
    };

    expect(connectionResolutionKey(reordered, [])).toBe(connectionResolutionKey(base, []));
  });
});

describe("a field an engine declares for itself decides where a connection reaches", () => {
  const CATALOG = declaredFieldsCatalog();
  const DECLARED = declaredFieldNames(CATALOG, DECLARING_ENGINE);
  const declaring = {
    id: "c1",
    name: "Declared",
    type: DECLARING_ENGINE,
    host: "db.internal",
    port: 7000,
    createdAt: new Date(0),
    tenantRegion: "eu",
    viewNote: "a view",
  } as unknown as DatabaseConnection;
  const withFields = (fields: Record<string, unknown>) =>
    ({ ...declaring, ...fields }) as unknown as DatabaseConnection;

  test("a declared resolution field decides the resolution key and whether a copy resolves to its seed", () => {
    // The page's catalog names the engine's declared fields, in declaration order; every one decides where a
    // connection reaches until an engine can declare one that does not.
    expect(DECLARED).toEqual([...DECLARED_FIELD_NAMES]);
    const same = connectionResolutionKey(declaring, DECLARED);
    expect(connectionResolutionKey(withFields({ tenantRegion: "us" }), DECLARED)).not.toBe(same);
    expect(connectionResolutionKey(withFields({ viewNote: "another view" }), DECLARED)).not.toBe(same);
    expect(connectionResolutionKey(withFields({ routeMap: "a -> b" }), DECLARED)).not.toBe(same);
    // A cosmetic core field still moves nothing, and key order follows the declaration, not the object.
    expect(connectionResolutionKey(withFields({ name: "Renamed" }), DECLARED)).toBe(same);
    const { tenantRegion, ...rest } = declaring as unknown as Record<string, unknown>;
    expect(connectionResolutionKey({ tenantRegion, ...rest } as unknown as DatabaseConnection, DECLARED)).toBe(same);

    // An editable copy of a seed of the engine resolves to the seed while every declared field matches it.
    const seed = descriptor({ type: DECLARING_ENGINE, host: "db.internal", port: 7000, routeMap: "a -> b" } as never);
    const seeds = loaded(seed);
    expect(resolveAgentRunConnectionId(browserCopy(seed), seeds, DECLARED, OWN_OFFERED)).toEqual({ id: "seed:sales" });
    expect(
      resolveAgentRunConnectionId(browserCopy(seed, { routeMap: "c -> d" } as never), seeds, DECLARED, OWN_OFFERED),
    ).toEqual({
      id: null,
      reason: "browser-only",
    });
    expect(
      resolveAgentRunConnectionId(browserCopy(seed, { viewNote: "noted" } as never), seeds, DECLARED, OWN_OFFERED),
    ).toEqual({
      id: null,
      reason: "browser-only",
    });
  });

  test("a connection with no declared field keys on core's three groups, and a type the page does not serve names none", () => {
    // With no declared field the key is core's three groups, as it was before any engine could declare one.
    const postgres = { ...declaring, type: "postgres", database: "sales" } as DatabaseConnection;
    expect(JSON.parse(connectionResolutionKey(postgres, []))).toHaveLength(3);
    // A type the page does not serve names no declared field, so its key reads core's fields only.
    expect(declaredFieldNames(CATALOG, "acmegone")).toEqual([]);
  });
});
