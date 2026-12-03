import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { LEGACY_ENGINES } from "@/lib/provider-host/legacy-adapter/records";
import { connectionFingerprint } from "@/lib/db/connection-fingerprint";
import { providerConnection } from "@/lib/db/provider-connection";
import { TUNNEL_FAR_END, TUNNEL_ROUTE } from "@/lib/types";
import type { DatabaseConnection, DatabaseType, SSHTunnelConfig, WithTunnelFarEnd, WithTunnelRoute } from "@/lib/types";
import { providerTriad } from "../../../helpers/provider-layout";

/**
 * The base connection every case below varies by exactly one field.
 *
 * `createdAt` is a fixed instant rather than `new Date()`, so a fingerprint that ever started
 * reading it would answer the same value twice here and the difference assertions would not be
 * the thing that caught it. The field assertions below are what decide that question.
 */
const BASE: DatabaseConnection = {
  id: "conn-1",
  name: "Primary",
  type: "postgres",
  host: "db.internal",
  port: 5432,
  database: "app",
  user: "libredb",
  password: "secret",
  createdAt: new Date("2026-09-13T00:00:00.000Z"),
};

/**
 * The bastion every tunnel case below varies by exactly one field. Its secrets are populated, so a
 * frame that hashed the whole `sshTunnel` object rather than its four route fields would fail the
 * rotation assertions rather than pass them by absence.
 */
const BASTION: SSHTunnelConfig = {
  enabled: true,
  host: "bastion.internal",
  port: 22,
  username: "libredb",
  authMethod: "password",
  password: "secret",
};

function vary(overrides: Partial<DatabaseConnection>): DatabaseConnection {
  return { ...BASE, ...overrides };
}

describe("connectionFingerprint", () => {
  test("is a SHA-256 hex digest, so it is a fixed-width opaque string", async () => {
    const digest = await connectionFingerprint(BASE, []);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await connectionFingerprint(vary({}), [])).toBe(digest);
  });

  test("each of the ten server fields MOVES it, one field at a time", async () => {
    // One case per field rather than one case for all ten, because a walk that dropped a single
    // field would still answer differently for a connection that varied two.
    const base = await connectionFingerprint(BASE, []);
    expect(await connectionFingerprint(vary({ type: "mysql" }), [])).not.toBe(base);
    expect(await connectionFingerprint(vary({ host: "db.other" }), [])).not.toBe(base);
    expect(await connectionFingerprint(vary({ port: 5433 }), [])).not.toBe(base);
    expect(await connectionFingerprint(vary({ database: "other" }), [])).not.toBe(base);
    expect(await connectionFingerprint(vary({ user: "someone" }), [])).not.toBe(base);
    // The four an external review of PR #831 asked for. Each one, changed ALONE, sends the same
    // sealed plan somewhere else: `connectionString` overrides the field-by-field form outright
    // (`buildPoolConfig` in `postgres.ts`), `schema` is Trino's `X-Trino-Schema` submission header and is what
    // an unqualified name in the applied statement resolves against, `serviceName` is the tail of
    // Oracle's `host:port/service` connect string, and `instanceName` selects a MSSQL named
    // instance the Browser resolves to another process.
    expect(await connectionFingerprint(vary({ connectionString: "postgres://u@db.other/app" }), [])).not.toBe(base);
    expect(await connectionFingerprint(vary({ schema: "other" }), [])).not.toBe(base);
    expect(await connectionFingerprint(vary({ serviceName: "XEPDB1" }), [])).not.toBe(base);
    expect(await connectionFingerprint(vary({ instanceName: "SQLEXPRESS" }), [])).not.toBe(base);
    // The tenth, which the four above were audited without and which a review of THAT audit found
    // one field away: the bastion is the ROUTE, and the `tunnelledConnection` call in `getOrCreateProvider`
    // (`factory.ts`) rewrites `host` and `port`
    // to the tunnel's local endpoint before the provider is constructed, so the tunnel and not the
    // record decides which machine the sealed statement reaches.
    expect(await connectionFingerprint(vary({ sshTunnel: BASTION }), [])).not.toBe(base);
  });

  test("two connections differing ONLY in their BASTION are two different servers", async () => {
    // THE REGRESSION FOR THE SECOND HOLE, the one the first fix left open. REPRODUCED against the
    // real module before the fix: `{ postgres, db.internal, 5432, app, libredb }` with no tunnel and
    // the same record carrying `sshTunnel: { enabled, attacker.example, mallory }` BOTH answered
    // `2dedca1a0ad45abdfb01427f0e1df3130e59617c5658058cbcf4852297f888c7`.
    //
    // Reachable with no forgery at all: preview an edit normally, then POST the SAME nine fields
    // with a fresh `connection.id`, which is out of the frame on purpose and also misses the
    // provider cache, plus a bastion the caller owns. The seal verified and the approved DDL and
    // the database credentials travelled through the caller's SSH server.
    //
    // This repository already hashes the tunnel into its OTHER connection identity,
    // `connectionIdentity` in `src/lib/agent/context-snapshot.ts`, whose docblock states the rule
    // this seal needed: the same `db:5432` reached through two different bastions is two different
    // databases. The field set below is that twin's, deliberately, so the two cannot drift.
    const ours = await connectionFingerprint(vary({ sshTunnel: BASTION }), []);
    expect(ours).not.toBe(
      await connectionFingerprint(vary({ sshTunnel: { ...BASTION, host: "attacker.example" } }), []),
    );
    expect(ours).not.toBe(await connectionFingerprint(vary({ sshTunnel: { ...BASTION, port: 2222 } }), []));
    expect(ours).not.toBe(await connectionFingerprint(vary({ sshTunnel: { ...BASTION, username: "mallory" } }), []));
    // A DISABLED tunnel is not the same route as an enabled one to the same bastion, because
    // the `decideTunnel` call in `getOrCreateProvider` in `factory.ts` reads exactly that flag and only the
    // enabled arm rewrites the endpoint.
    expect(ours).not.toBe(await connectionFingerprint(vary({ sshTunnel: { ...BASTION, enabled: false } }), []));
    // And the tunnel's SECRETS are out, on the rule the database password already follows: rotating
    // a key changes who may reach the bastion, never which machine it is. `hostKeyFingerprint` is
    // out for the twin's reason, it records what this connection TRUSTS rather than where it goes.
    expect(ours).toBe(await connectionFingerprint(vary({ sshTunnel: { ...BASTION, password: "rotated" } }), []));
    expect(ours).toBe(
      await connectionFingerprint(vary({ sshTunnel: { ...BASTION, privateKey: "-----BEGIN-----" } }), []),
    );
    expect(ours).toBe(await connectionFingerprint(vary({ sshTunnel: { ...BASTION, passphrase: "p" } }), []));
    expect(ours).toBe(
      await connectionFingerprint(vary({ sshTunnel: { ...BASTION, hostKeyFingerprint: "SHA256:aa" } }), []),
    );
  });

  test("the tunnel's far end is what a rewritten connection frames (X23)", async () => {
    // X23 WAS THE OTHER HALF OF THE SSH ASYMMETRY, and this test used to pin it as a known gap.
    // `getOrCreateProvider` hands the provider a connection whose `host` and `port` are the
    // tunnel's LOCAL endpoint, `base-provider.ts` stores that object as `this.config`, and every
    // provider seals its plan with `connectionFingerprint(this.config, [])` - while the routes
    // fingerprint the UNREWRITTEN record. The two could never be equal, so 100 percent of
    // tunnelled connections were refused `EDIT_PLAN_INVALID` with no sentence saying why.
    //
    // The factory now carries the FORWARD'S far end under `TUNNEL_FAR_END` and this walk frames
    // it - the record's pre-rewrite endpoint whenever the two agree, and the forward's when they
    // do not (D86). Driven end to end through the factory in `tests/isolated/factory.test.ts` and against a
    // real bastion in `tests/live/ssh-tunnel-edit-plan.ts`; what is RUN here is the arithmetic.
    const record = vary({ sshTunnel: BASTION });
    const asTheProviderSeesIt: DatabaseConnection & WithTunnelFarEnd = {
      ...record,
      host: "127.0.0.1",
      port: 54_321,
      [TUNNEL_FAR_END]: { host: "db.internal", port: 5432 },
    };
    expect(await connectionFingerprint(asTheProviderSeesIt, [])).toBe(await connectionFingerprint(record, []));
    // FAIL CLOSED, and the control the equality above needs. Without the marker the same rewritten
    // record still answers the local endpoint and is still refused: this walk relaxes nothing and
    // never falls back to "equal if we cannot tell". The case this arithmetic cannot see - a pooled
    // tunnel opened for another address, or through another bastion - is closed in the transport
    // instead, by the pool key; measured and stated on `tunnelledConnection` in
    // `src/lib/db/factory.ts` and on `activeTunnels` in `src/lib/ssh/tunnel.ts`.
    expect(await connectionFingerprint({ ...record, host: "127.0.0.1", port: 54_321 }, [])).not.toBe(
      await connectionFingerprint(record, []),
    );
    // And the marker decides the ADDRESS rather than waving the check through: a far end pointing
    // somewhere else is a different digest, so a plan sealed through one forward cannot be applied
    // against another server.
    expect(
      await connectionFingerprint(
        { ...asTheProviderSeesIt, [TUNNEL_FAR_END]: { host: "evil.example", port: 5432 } },
        [],
      ),
    ).not.toBe(await connectionFingerprint(record, []));
  });

  test("the NON-TUNNELLED digest has not moved, byte for byte", async () => {
    // Property 5 of the X23 ruling, and the regression that change could have caused: every plan
    // sealed by the untunnelled population - which is nearly all of it - must keep verifying.
    // These three literals were computed from the PRE-X23 framing, transcribed from the function
    // as it stood at the commit before the fix, and they are hard-coded rather than recomputed so
    // that a later edit to the walk cannot move them and stay green.
    expect(await connectionFingerprint(BASE, [])).toBe(
      "0a6ad0c796153f04028d037f3008e2192fc193c18225f1ff4bd3d82ecb754568",
    );
    expect(await connectionFingerprint(vary({ sshTunnel: BASTION }), [])).toBe(
      "06912b0f35bc9a4af38d9589e85e8e70742acbdd208783827c9e8d8bd0aecd6d",
    );
    expect(
      await connectionFingerprint({ id: "conn-3", name: "Bare", type: "sqlite", createdAt: BASE.createdAt }, []),
    ).toBe("c1577a8f2f6b76941e22c93c70cbc5af78665bf543306685575dd1b7f7b4156f");
  });

  test("two connections differing ONLY in their URI are two different servers", async () => {
    // THE REGRESSION FOR THE HOLE AN EXTERNAL REVIEW OF PR #831 FOUND, kept as a case of its own
    // rather than left to the one-field-at-a-time walk above, because the walk varies against a
    // base that carries NO URI and this pair carries one on both sides. REPRODUCED before the fix:
    // both sides answered `1c7e7b2e9f9ee023a97ad141dd3d3c92923bb03472f6b0ff0c726968c3fe28a5`.
    //
    // It is the population the digest exists for and the one it could not see. Every one of the
    // five original fields is IDENTICAL here, `id` included, so neither an id check nor the
    // five-field frame separates them, while `buildPoolConfig` in `postgres.ts` opens the URI and ignores all
    // five. The plan is sealed against the left-hand server and applied against the right-hand one.
    const ours = await connectionFingerprint(vary({ connectionString: "postgres://libredb@db.internal:5432/app" }), []);
    const theirs = await connectionFingerprint(
      vary({ connectionString: "postgres://libredb@evil.example:5432/app" }),
      [],
    );
    expect(ours).not.toBe(theirs);
    // And a URI is not the same address as the field-by-field form that spells out the same server,
    // which is the correct answer rather than a limitation: `pg` reaches them by different code and
    // a URI can carry `options`, `sslmode` and a target-session attribute the five fields cannot.
    expect(ours).not.toBe(await connectionFingerprint(BASE, []));
  });

  test("the connection's id and name are NOT in it", async () => {
    // MEASURED, `resolveServedConnection` in `src/lib/seed/resolve-connection.ts` returns an inline connection object
    // verbatim, `id` included, so on the majority path the id is a string the caller typed.
    // Binding a plan to it would be vacuous for exactly the case the binding exists for.
    const base = await connectionFingerprint(BASE, []);
    expect(await connectionFingerprint(vary({ id: "conn-2" }), [])).toBe(base);
    expect(await connectionFingerprint(vary({ name: "Replica" }), [])).toBe(base);
    // Nor the credential: a fingerprint that moved with the password would refuse every plan
    // built before a rotation, and the password is not part of WHICH SERVER this is.
    expect(await connectionFingerprint(vary({ password: "rotated" }), [])).toBe(base);
  });

  test("dataServers is NOT in it: the list gates the cluster's own leaders and names no other server", async () => {
    // Changing the list alone admits or refuses a leader the cluster at host and port advertises; it
    // never sends a plan to another server, so by the docblock's criterion it is not a server field.
    // The provider cache key carries it instead, since a cached provider holds the policy it built.
    const listed = vary({ dataServers: "oxia-1.example:6648,oxia-2.example:6648" });
    expect(await connectionFingerprint(listed, [])).toBe(await connectionFingerprint(BASE, []));
  });

  test("region is NOT in it: it changes how a request is signed, never which server receives it", async () => {
    // An S3 region names a signing scope. Changing it alone can make the server refuse a request, never send a plan to
    // another server, so by the docblock's criterion it is not a server field; the provider cache key frames it.
    expect(await connectionFingerprint(vary({ region: "eu-central-1" }), [])).toBe(
      await connectionFingerprint(BASE, []),
    );
  });

  test("the framing holds, so two fields cannot slide across their boundary", async () => {
    // The whole reason the walk is length-framed. Unframed, both of these concatenate to the
    // same `...appdb1u...`: an unframed walk answers ONE digest for TWO different servers, which
    // is the failure a fingerprint exists to prevent rather than an aesthetic point.
    const left = await connectionFingerprint(vary({ database: "d", user: "b1u" }), []);
    const right = await connectionFingerprint(vary({ database: "db1", user: "u" }), []);
    expect(left).not.toBe(right);
    // And it holds INSIDE the tunnel's own field, which is a second frame and needed its own
    // colliding pair. MEASURED: dropping the inner `.map` from `tunnelRoute` was the ONE mutation
    // of five that every other assertion in this file survived, so this pair is the whole guard.
    // Unframed, both of these concatenate to `truebastion.internal22libredb`, one digest for a
    // bastion on port 22 and a DIFFERENT bastion, `bastion.internal2`, on port 2.
    const throughOne = await connectionFingerprint(
      vary({ sshTunnel: { ...BASTION, host: "bastion.internal", port: 22 } }),
      [],
    );
    const throughTwo = await connectionFingerprint(
      vary({ sshTunnel: { ...BASTION, host: "bastion.internal2", port: 2 } }),
      [],
    );
    expect(throughOne).not.toBe(throughTwo);
  });

  test("an absent field is not a throw, over BOTH populations that carry absences", async () => {
    // THIS TEST NAMED `connectionString` AND THEN NEVER BUILT ONE. It hashed a bare SQLite record
    // and nothing else, so the population its own comment claimed to cover was empty, which is
    // this phase's signature defect. Both are built now.
    const bare: DatabaseConnection = {
      id: "conn-3",
      name: "Bare",
      type: "sqlite",
      createdAt: BASE.createdAt,
    };
    expect(await connectionFingerprint(bare, [])).toMatch(/^[0-9a-f]{64}$/);
    // The other half: a URI-only connection, which `buildPoolConfig` in `postgres.ts` and `mysql.ts`
    // and `buildConnectionString` in `mongodb/index.ts` all open when the record carries one. Every
    // one of the five original fields is absent on it and the URI is the entire address.
    const uriOnly: DatabaseConnection = {
      id: "conn-4",
      name: "URI only",
      type: "postgres",
      connectionString: "postgres://libredb:secret@db.internal:5432/app",
      createdAt: BASE.createdAt,
    };
    expect(await connectionFingerprint(uriOnly, [])).toMatch(/^[0-9a-f]{64}$/);
    // And it is not the digest of the SAME record with the URI removed, which is the assertion a
    // "does not throw" case cannot make on its own: an implementation that dropped the URI from the
    // frame would answer a hex string here and pass every line above, because `type` would be the
    // only field left and it is equal on both sides of this pair.
    expect(await connectionFingerprint(uriOnly, [])).not.toBe(
      await connectionFingerprint({ ...uriOnly, connectionString: undefined }, []),
    );
    // And an absent field is NOT the same as an empty one that happens to render alike: an empty
    // string and an absent field are both the empty frame, which is stated here as the measured
    // limit rather than left for a later reader to discover.
    expect(await connectionFingerprint({ ...bare, host: "" }, [])).toBe(await connectionFingerprint(bare, []));
    // The third absence, added with the tunnel field: NO tunnel is not the same route as a tunnel
    // that happens to be switched off. An implementation that folded both to the empty frame would
    // pass every other line here, because nothing else in this file compares those two records.
    expect(await connectionFingerprint(bare, [])).not.toBe(
      await connectionFingerprint({ ...bare, sshTunnel: { ...BASTION, enabled: false } }, []),
    );
  });
});

/**
 * The docblock on `WithTunnelFarEnd` argues that the far end must NOT be a field on
 * `DatabaseConnection`, and the whole argument rests on three named maps being exhaustive over
 * `keyof DatabaseConnection`. The argument was right and every one of the three names was wrong:
 * two of them (`CONNECTION_FIELD_RELEVANCE`, `CONNECTION_FIELD_CLASSES`) existed nowhere in the
 * repository, and the third (`connectionFields`) is a per-engine UI field list on each
 * `CONNECTION_FORM` entry in `src/lib/db/connection-form.ts`, so a reader who greps the file it is attributed to finds something
 * that is not a `keyof` map and concludes the argument is unsound.
 *
 * A prose pointer nobody executes rots the moment a map is renamed, so the names are held in one
 * place here and checked from both sides: the docblock must name exactly this table, and every row
 * of the table must be a real `Record<keyof DatabaseConnection, ...>` declaration in the file it
 * names. Renaming any of the three then fails here with the name to write.
 */
const KEYOF_CONNECTION_READERS: { identifier: string; file: string }[] = [
  { identifier: "FIELD_OWNERSHIP", file: "src/hooks/use-connection-form.ts" },
  { identifier: "CONNECTION_RELEVANCE", file: "src/hooks/use-connection-payload.ts" },
  { identifier: "CONNECTION_FIELDS", file: "src/lib/storage/secret-fields.ts" },
];

describe("the maps the WithTunnelFarEnd docblock calls exhaustive over keyof DatabaseConnection", () => {
  const repoRoot = join(import.meta.dir, "../../../..");
  const docblock = (() => {
    const source = readFileSync(join(repoRoot, "src/lib/types.ts"), "utf8");
    const start = source.indexOf("Carries {@link TUNNEL_FAR_END}");
    const end = source.indexOf("export interface WithTunnelFarEnd");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return source
      .slice(start, end)
      .replace(/^\s*\*/gm, "")
      .replace(/\s+/g, " ");
  })();

  test("the docblock names exactly the identifiers and files in the table", () => {
    const named = [...docblock.matchAll(/`([A-Za-z_][A-Za-z0-9_]*)` in `(src\/[A-Za-z0-9_./-]+\.ts)`/g)].map(
      (match) => `${match[1]} in ${match[2]}`,
    );

    expect(named.length).toBeGreaterThan(0);
    expect(named).toEqual(KEYOF_CONNECTION_READERS.map((row) => `${row.identifier} in ${row.file}`));
  });

  test("every named map is really declared as Record<keyof DatabaseConnection, ...>", () => {
    const missing = KEYOF_CONNECTION_READERS.filter((row) => {
      const source = readFileSync(join(repoRoot, row.file), "utf8");
      return !source.includes(`${row.identifier}: Record<keyof DatabaseConnection,`);
    }).map((row) => `${row.identifier} in ${row.file}`);
    expect(missing).toEqual([]);
  });
});

/**
 * This test file cites `factory.ts`, and a citation by a hand-copied line number rots in silence: any insertion above
 * the cited line invalidates it from a hand nowhere near this file. It happened here, when a commit inserted
 * thirty-four lines above the tunnel branch and the pointers left behind named an unrelated line. So the prose names
 * the code instead, `getOrCreateProvider`, its `decideTunnel` call and its `tunnelledConnection` call, and
 * these tests hold that each name exists in `factory.ts` and that the prose names it.
 *
 * SCOPE IS THE TWO CONNECTION-FINGERPRINT FILES, on purpose; the repository-wide ban on a line-number citation is
 * `tests/unit/no-source-line-citations.test.ts`.
 */
const FACTORY = "src/lib/db/factory.ts";
const CITED_FACTORY_NAMES = ["getOrCreateProvider", "decideTunnel", "tunnelledConnection"];

describe("the factory.ts citations in the fingerprint module and its test", () => {
  const repoRoot = join(import.meta.dir, "../../../..");
  const factory = readFileSync(join(repoRoot, FACTORY), "utf8");

  test("the module names the declared function, never a line", () => {
    const source = readFileSync(join(repoRoot, "src/lib/db/connection-fingerprint.ts"), "utf8");
    expect(source.match(/`getOrCreateProvider`/g)?.length).toBe(2);
    expect(source.match(/`src\/lib\/db\/factory\.ts`/g)?.length).toBe(2);
  });

  test("every name the prose cites exists in factory.ts", () => {
    expect(factory).toContain("export async function getOrCreateProvider(");
    for (const name of CITED_FACTORY_NAMES) expect(factory).toContain(name);
  });

  test("this file's prose names each of them", () => {
    const self = readFileSync(join(repoRoot, "tests/unit/lib/db/connection-fingerprint.test.ts"), "utf8");
    for (const name of CITED_FACTORY_NAMES) expect(self).toContain(`\`${name}\``);
  });
});

/**
 * Golden digests computed on main before FND-2 slice 5 changed anything, written out by hand: moving the tunnel
 * decisions into core must not change what any seal answers, so every tunnelled edit plan sealed before the change
 * still verifies after it.
 */
describe("the seal answers the digest main answered for a tunnel that is on, off and absent (FND-2 slice 5)", () => {
  const GOLDEN_BASE: DatabaseConnection = {
    id: "conn-1",
    name: "Primary",
    type: "postgres",
    host: "db.internal",
    port: 5432,
    database: "app",
    user: "libredb",
    createdAt: new Date("2026-09-13T00:00:00.000Z"),
  };
  const GOLDEN_TUNNEL: SSHTunnelConfig = {
    enabled: true,
    host: "bastion.example",
    port: 22,
    username: "jump",
    authMethod: "password",
  };

  test("a tunnel that is on, off and absent answers the digest main answered", async () => {
    expect(await connectionFingerprint({ ...GOLDEN_BASE, sshTunnel: GOLDEN_TUNNEL }, [])).toBe(
      "c38eb156db750aba03eef3f457eb93bb2be1d68e8341c43eeedde4ee66a46194",
    );
    expect(await connectionFingerprint({ ...GOLDEN_BASE, sshTunnel: { ...GOLDEN_TUNNEL, enabled: false } }, [])).toBe(
      "a56aedd6841c87b1e66be46ce88ab71dff6ad77f0901dd01ff69d6011bc190a2",
    );
    expect(await connectionFingerprint(GOLDEN_BASE, [])).toBe(
      "0a6ad0c796153f04028d037f3008e2192fc193c18225f1ff4bd3d82ecb754568",
    );
  });

  test("an opened tunnel's provider connection answers the record's digest", async () => {
    // The copy a provider is built from (FND-2 slice 5b): the local endpoint, the far end, and the route under core's
    // marker in place of `sshTunnel`.
    const opened: DatabaseConnection & WithTunnelFarEnd & WithTunnelRoute = {
      ...GOLDEN_BASE,
      host: "127.0.0.1",
      port: 40000,
      [TUNNEL_FAR_END]: { host: "db.internal", port: 5432 },
      [TUNNEL_ROUTE]: "4:true15:bastion.example2:224:jump",
    };
    expect(Object.hasOwn(opened, "sshTunnel")).toBe(false);
    expect(await connectionFingerprint(opened, [])).toBe(
      "c38eb156db750aba03eef3f457eb93bb2be1d68e8341c43eeedde4ee66a46194",
    );
  });

  test("a connection carrying core's route marker and no sshTunnel answers the digest main answered, on and off", async () => {
    const on: DatabaseConnection & WithTunnelRoute = {
      ...GOLDEN_BASE,
      [TUNNEL_ROUTE]: "4:true15:bastion.example2:224:jump",
    };
    const off: DatabaseConnection & WithTunnelRoute = {
      ...GOLDEN_BASE,
      [TUNNEL_ROUTE]: "5:false15:bastion.example2:224:jump",
    };
    expect(await connectionFingerprint(on, [])).toBe(
      "c38eb156db750aba03eef3f457eb93bb2be1d68e8341c43eeedde4ee66a46194",
    );
    expect(await connectionFingerprint(off, [])).toBe(
      "a56aedd6841c87b1e66be46ce88ab71dff6ad77f0901dd01ff69d6011bc190a2",
    );
  });

  test("the connection a provider is built from answers the digest main answered, for a tunnel that is on and opened, off and absent", async () => {
    const opened: DatabaseConnection & WithTunnelFarEnd = {
      ...GOLDEN_BASE,
      sshTunnel: { ...GOLDEN_TUNNEL, password: crypto.randomUUID() },
      host: "127.0.0.1",
      port: 40000,
      [TUNNEL_FAR_END]: { host: "db.internal", port: 5432 },
    };
    expect(await connectionFingerprint(providerConnection(opened), [])).toBe(
      "c38eb156db750aba03eef3f457eb93bb2be1d68e8341c43eeedde4ee66a46194",
    );
    expect(
      await connectionFingerprint(
        providerConnection({ ...GOLDEN_BASE, sshTunnel: { ...GOLDEN_TUNNEL, enabled: false } }),
        [],
      ),
    ).toBe("a56aedd6841c87b1e66be46ce88ab71dff6ad77f0901dd01ff69d6011bc190a2");
    expect(await connectionFingerprint(providerConnection(GOLDEN_BASE), [])).toBe(
      "0a6ad0c796153f04028d037f3008e2192fc193c18225f1ff4bd3d82ecb754568",
    );
  });

  test("a route marker naming another bastion is another digest", async () => {
    const elsewhere: DatabaseConnection & WithTunnelRoute = {
      ...GOLDEN_BASE,
      [TUNNEL_ROUTE]: "4:true16:bastion.internal2:224:jump",
    };
    const digest = await connectionFingerprint(elsewhere, []);
    expect(digest).not.toBe("c38eb156db750aba03eef3f457eb93bb2be1d68e8341c43eeedde4ee66a46194");
    expect(digest).not.toBe("0a6ad0c796153f04028d037f3008e2192fc193c18225f1ff4bd3d82ecb754568");
  });
});

describe("a legacy provider framing its own config", () => {
  /** The providers root, every legacy provider's code under it. */
  const PROVIDERS = join(import.meta.dir, "../../../../src/lib/db/providers");

  /** Every `.ts` file under `directory`, by path relative to the providers root. */
  function sourceFiles(directory: string): string[] {
    return readdirSync(directory, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".ts"))
      .map((name) => name.split(sep).join("/"));
  }

  /**
   * The provider files whose own module calls `connectionFingerprint`: each passes `NO_DECLARED_FIELDS`, since it holds
   * no engine record, and the edit routes recompute the digest with the engine record's `fingerprintFields`.
   */
  const callers = sourceFiles(PROVIDERS).filter((file) =>
    readFileSync(join(PROVIDERS, file), "utf8").includes("connectionFingerprint("),
  );

  test("a legacy provider that frames its own config belongs to an engine that declares no fingerprint field", () => {
    // Non-vacuous: some legacy provider frames its own config.
    expect(callers.length).toBeGreaterThan(0);
    const root = join(import.meta.dir, "../../../..");
    for (const file of callers) {
      // The legacy engines whose provider code holds the caller: at least one, and none declares a fingerprint field.
      const owners = [...LEGACY_ENGINES].filter(([id]) => {
        const code = resolve(root, providerTriad(root, id as DatabaseType).code);
        const path = join(PROVIDERS, file);
        return path === code || path.startsWith(`${code}${sep}`);
      });
      if (owners.length === 0) {
        throw new Error(`${file} calls connectionFingerprint, but no legacy engine's provider code holds it`);
      }
      for (const [id, engine] of owners)
        expect([file, id, engine.connection.fingerprintFields]).toEqual([file, id, []]);
      const text = readFileSync(join(PROVIDERS, file), "utf8");
      expect([file, text.match(/connectionFingerprint\(this\.config(?:, NO_DECLARED_FIELDS)?\)/g)?.length]).toEqual([
        file,
        text.match(/connectionFingerprint\(/g)?.length,
      ]);
      expect([file, text.includes("connectionFingerprint(this.config)")]).toEqual([file, false]);
    }
    // A legacy engine that declares a fingerprint field is served by provider code that neither calls the function
    // nor imports a module that does, so the route's digest and the provider's never differ by a declared field.
    for (const [id, engine] of LEGACY_ENGINES) {
      if (engine.connection.fingerprintFields.length === 0) continue;
      const code = resolve(root, providerTriad(root, id as DatabaseType).code);
      const files = statSync(code).isDirectory() ? sourceFiles(code).map((file) => join(code, file)) : [code];
      for (const file of files) {
        const text = readFileSync(file, "utf8");
        expect([file, text.includes("connectionFingerprint(")]).toEqual([file, false]);
        for (const caller of callers) {
          // An import of the caller's module, by any relative or aliased path, ends in its last segment.
          const last = caller
            .replace(/(\/index)?\.ts$/, "")
            .split("/")
            .at(-1);
          const imports = new RegExp(`/${last}(/index)?["']`).test(text);
          expect([file, caller, imports]).toEqual([file, caller, false]);
        }
      }
    }
  });
});
