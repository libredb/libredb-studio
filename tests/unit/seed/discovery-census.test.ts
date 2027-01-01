/**
 * The census of CapRover discovery over the published packages: the image, env and mapping rows Studio's own tables
 * held before the provider packages stated their container discovery, written here as test data, each answered as
 * before through the published server catalog with every package's function table
 * (`publishedServerCatalogWithFunctions`). Two answers changed on purpose and are held as changed: a built image whose
 * environment holds the env match keys of two engines is skipped, naming both, where the first row of Studio's table
 * used to win; and the keys Studio reads are now the packages' declared `envKeys`, held equal to the keys the exporter
 * forwards in both directions, so neither forwards a key the other does not take.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import { forgetServerCatalog, installServerCatalog, servedEngines } from "@/lib/db/server-catalog";
import type { DiscoveredService } from "@/lib/seed/discovery-export";
import { detectEngine, type EngineMatch, mapToSeedConnection } from "@/lib/seed/discovery-fingerprint";
import type { SeedConnection } from "@/lib/seed/types";
import { declaredExporterForwarding } from "../../helpers/declared-forwarding";
import { publishedServerCatalogWithFunctions } from "../../helpers/planted-client-catalog";

function service(
  image: string,
  env: Record<string, string> = {},
  overrides: Partial<DiscoveredService> = {},
): DiscoveredService {
  return {
    id: "svc0001",
    name: "app1",
    appName: "app1",
    host: "srv-captain--app1",
    image,
    env,
    requirepassEnv: null,
    tasks: { running: 1, desired: 1 },
    ...overrides,
  };
}

function matchOf(svc: DiscoveredService): EngineMatch {
  const detected = detectEngine(svc);
  if (detected === null || !detected.ok) throw new Error(`expected ${svc.image} to be detected`);
  return detected.match;
}

const forced: Pick<SeedConnection, "group" | "ssl" | "managed" | "roles"> = {
  group: "CapRover",
  ssl: { mode: "disable" },
  managed: true,
  roles: ["admin"],
};

beforeAll(async () => {
  installServerCatalog(await publishedServerCatalogWithFunctions());
});

afterAll(() => {
  forgetServerCatalog();
});

describe("detection by image repository", () => {
  it.each([
    ["postgres:16", "postgres", "PostgreSQL"],
    ["docker.io/library/postgres:16", "postgres", "PostgreSQL"],
    ["postgis/postgis:16-3.4", "postgres", "PostgreSQL"],
    ["timescale/timescaledb:latest-pg16", "postgres", "PostgreSQL"],
    ["timescale/timescaledb-ha:pg16", "postgres", "PostgreSQL"],
    ["pgvector/pgvector:pg16", "postgres", "PostgreSQL"],
    ["apache/age:release_PG18_1.8.0", "postgres", "PostgreSQL"],
    ["mysql:8.4", "mysql", "MySQL"],
    ["mariadb:11", "mysql", "MariaDB"],
    ["percona:8.0", "mysql", "Percona"],
    ["percona/percona-server:8.0", "mysql", "Percona"],
    ["mongo:7", "mongodb", "MongoDB"],
    ["redis:7", "redis", "Redis"],
    ["valkey/valkey:8", "redis", "Valkey"],
    ["eqalpha/keydb:latest", "redis", "KeyDB"],
    ["docker.dragonflydb.io/dragonflydb/dragonfly:v1.23.0", "redis", "Dragonfly"],
  ])("detects %s as %s (%s)", (image, engine, label) => {
    expect(detectEngine(service(image))).toEqual({ ok: true, match: { engine, label, via: "image" } });
  });

  it.each([
    "nginx:latest",
    "ghcr.io/libredb/libredb-studio:0.17.0",
    "bitnami/postgresql:16",
    "my-postgres:1",
    "img-captain-app/web:1",
    "registry.example.com/team/my-img-captain-pg:1",
  ])("ignores %s", (image) => {
    expect(detectEngine(service(image, { POSTGRES_PASSWORD: randomUUID() }))).toBeNull();
  });

  it("ignores a client app that carries a database key on an image CapRover did not build", () => {
    const odoo = service("odoo:17", {
      POSTGRES_USER: "odoo",
      POSTGRES_PASSWORD: randomUUID(),
      REDIS_PASSWORD: randomUUID(),
    });
    expect(detectEngine(odoo)).toBeNull();
  });
});

describe("detection by env on an image CapRover built", () => {
  const BUILT = ["img-captain-db1:3", "registry.example.com:5000/captain/img-captain-db1:3"];

  it.each(
    BUILT.flatMap((image) => [
      [image, "MYSQL_ROOT_PASSWORD", "mysql", "MySQL-compatible"],
      [image, "KEYDB_PASSWORD", "redis", "KeyDB"],
      [image, "POSTGRES_PASSWORD", "postgres", "PostgreSQL"],
      [image, "MONGO_INITDB_ROOT_PASSWORD", "mongodb", "MongoDB"],
    ]),
  )("detects %s holding %s as %s (%s)", (image, key, engine, label) => {
    expect(detectEngine(service(image, { [key]: randomUUID() }))).toEqual({
      ok: true,
      match: { engine, label, via: "env" },
    });
  });

  it.each(BUILT)("connects REDIS_PASSWORD on %s as Redis where the command line names it", (image) => {
    const pw = randomUUID();
    const svc = service(image, { REDIS_PASSWORD: pw }, { requirepassEnv: "REDIS_PASSWORD" });
    expect(matchOf(svc)).toEqual({ engine: "redis", label: "Redis", via: "env" });
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result.ok && result.connection.password).toBe(pw);
  });

  it("ignores REDIS_PASSWORD with no command line naming it, which the redis image itself ignores", () => {
    const svc = service("img-captain-db1:3", { REDIS_PASSWORD: randomUUID() });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({ ok: false, notMatched: true });
  });

  it("ignores a built image with none of the keys", () => {
    expect(detectEngine(service("img-captain-web1:4", { POSTGRES_USER: "u", POSTGRES_DB: "d" }))).toBeNull();
    const svc = service("img-captain-db1:3", { POSTGRES_USER: "u" }, { requirepassEnv: "REDIS_PASSWORD" });
    expect(detectEngine(svc)).toBeNull();
  });

  it("takes KeyDB before Redis, both the Redis package's variants, in its manifest's order", () => {
    // The loser is written first, so the answer cannot come from the order of the env object.
    const svc = service(
      "img-captain-db1:3",
      { REDIS_PASSWORD: randomUUID(), KEYDB_PASSWORD: randomUUID() },
      { requirepassEnv: "REDIS_PASSWORD" },
    );
    expect(matchOf(svc).label).toBe("KeyDB");
  });

  // Studio's table used to take MySQL, then KeyDB, then PostgreSQL, then MongoDB; two engines are now skipped, named in
  // the published catalog's order.
  it.each([
    ["MYSQL_ROOT_PASSWORD", "KEYDB_PASSWORD", "mysql (MYSQL_ROOT_PASSWORD), redis (KEYDB_PASSWORD)"],
    ["KEYDB_PASSWORD", "POSTGRES_PASSWORD", "postgres (POSTGRES_PASSWORD), redis (KEYDB_PASSWORD)"],
    [
      "POSTGRES_PASSWORD",
      "MONGO_INITDB_ROOT_PASSWORD",
      "mongodb (MONGO_INITDB_ROOT_PASSWORD), postgres (POSTGRES_PASSWORD)",
    ],
  ])("skips a built image holding %s and %s, naming both engines", (first, second, named) => {
    const svc = service("img-captain-db1:3", { [second]: randomUUID(), [first]: randomUUID() });
    expect(detectEngine(svc)).toEqual({ ok: false, reason: `the environment matches more than one engine: ${named}` });
  });

  it("counts a key with an empty value as present, so the mapping names the missing value", () => {
    const svc = service("img-captain-db1:3", { MYSQL_ROOT_PASSWORD: "" });
    expect(matchOf(svc).engine).toBe("mysql");
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({
      ok: false,
      reason: "MYSQL_ROOT_PASSWORD is missing or empty",
    });
  });
});

describe("the mapping of each engine", () => {
  it("maps PostgreSQL from all three keys", () => {
    const pw = randomUUID();
    const svc = service("postgres:16", { POSTGRES_USER: "app", POSTGRES_PASSWORD: pw, POSTGRES_DB: "appdb" });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({
      ok: true,
      connection: {
        id: "caprover-app1",
        name: "app1 (PostgreSQL)",
        type: "postgres",
        host: "srv-captain--app1",
        port: 5432,
        user: "app",
        password: pw,
        database: "appdb",
        ...forced,
      },
    });
  });

  it.each([
    ["no user or database", {}, "postgres", "postgres"],
    ["a custom user and an empty database", { POSTGRES_USER: "app", POSTGRES_DB: "" }, "app", "app"],
    ["an empty user", { POSTGRES_USER: "" }, "postgres", "postgres"],
  ])("defaults PostgreSQL's user to postgres and its database to the user, for %s", (_label, env, user, database) => {
    const svc = service("postgres:16", { POSTGRES_PASSWORD: randomUUID(), ...env });
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result.ok && [result.connection.user, result.connection.database]).toEqual([user, database]);
  });

  it.each([
    ["postgres:16", { POSTGRES_USER: "app" }, "POSTGRES_PASSWORD"],
    ["postgres:16", { POSTGRES_USER: "app", POSTGRES_PASSWORD: "" }, "POSTGRES_PASSWORD"],
    ["mysql:8.4", {}, "MYSQL_ROOT_PASSWORD"],
    ["mongo:7", { MONGO_INITDB_ROOT_PASSWORD: "x" }, "MONGO_INITDB_ROOT_USERNAME"],
    ["mongo:7", { MONGO_INITDB_ROOT_USERNAME: "root" }, "MONGO_INITDB_ROOT_PASSWORD"],
  ])("skips %s holding %j, naming %s", (image, env, key) => {
    const svc = service(image, env);
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({ ok: false, reason: `${key} is missing or empty` });
  });

  it.each([
    ["mysql:8.4", "MySQL"],
    ["mariadb:11", "MariaDB"],
    ["percona:8.0", "Percona"],
    ["img-captain-db1:3", "MySQL-compatible"],
  ])("maps %s as root on the mysql schema", (image, label) => {
    const pw = randomUUID();
    const svc = service(image, { MYSQL_ROOT_PASSWORD: pw });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({
      ok: true,
      connection: {
        id: "caprover-app1",
        name: `app1 (${label})`,
        type: "mysql",
        host: "srv-captain--app1",
        port: 3306,
        user: "root",
        password: pw,
        database: "mysql",
        ...forced,
      },
    });
  });

  it("maps MongoDB with authSource admin and no database", () => {
    const pw = randomUUID();
    const svc = service("mongo:7", { MONGO_INITDB_ROOT_USERNAME: "root", MONGO_INITDB_ROOT_PASSWORD: pw });
    const result = mapToSeedConnection(svc, matchOf(svc));
    // MongoDB's authentication database is a field its package declares for itself (#3309), which the seed
    // connection's type names none of.
    expect(result as unknown).toEqual({
      ok: true,
      connection: {
        id: "caprover-app1",
        name: "app1 (MongoDB)",
        type: "mongodb",
        host: "srv-captain--app1",
        port: 27017,
        user: "root",
        password: pw,
        authSource: "admin",
        ...forced,
      },
    });
    expect(result.ok && "database" in result.connection).toBe(false);
  });

  it("maps Redis with the password of the env var its command line names", () => {
    const pw = randomUUID();
    const svc = service("redis:7", { REDIS_PASSWORD: pw }, { requirepassEnv: "REDIS_PASSWORD" });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({
      ok: true,
      connection: {
        id: "caprover-app1",
        name: "app1 (Redis)",
        type: "redis",
        host: "srv-captain--app1",
        port: 6379,
        password: pw,
        database: "0",
        ...forced,
      },
    });
  });

  it.each([
    ["no command line naming it", service("redis:7", { REDIS_PASSWORD: randomUUID() })],
    ["the named variable absent", service("redis:7", {}, { requirepassEnv: "REDIS_PASSWORD" })],
    [
      "a named variable Redis does not declare",
      service("redis:7", { OTHER: randomUUID() }, { requirepassEnv: "OTHER" }),
    ],
    ["no VALKEY_EXTRA_FLAGS", service("valkey/valkey:8")],
    ["flags without --requirepass", service("valkey/valkey:8", { VALKEY_EXTRA_FLAGS: "--maxmemory 1gb" })],
    ["no KEYDB_PASSWORD", service("eqalpha/keydb:latest")],
    [
      "only an uppercase DFLY_REQUIREPASS",
      service("dragonflydb/dragonfly:v1.23.0", { DFLY_REQUIREPASS: randomUUID() }),
    ],
  ])("maps a Redis-family image with %s without a password", (_label, svc) => {
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result.ok && result.connection).toMatchObject({ type: "redis", port: 6379, database: "0" });
    expect(result.ok && "password" in result.connection).toBe(false);
    expect(result.ok && "user" in result.connection).toBe(false);
  });

  it.each([
    [
      "valkey/valkey:8",
      "Valkey",
      (pw: string) => ({ VALKEY_EXTRA_FLAGS: `--requirepass '${pw}' --maxmemory 1gb` }),
      (pw: string) => `'${pw}'`,
    ],
    ["eqalpha/keydb:latest", "KeyDB", (pw: string) => ({ KEYDB_PASSWORD: pw }), (pw: string) => pw],
    ["img-captain-db1:3", "KeyDB", (pw: string) => ({ KEYDB_PASSWORD: pw }), (pw: string) => pw],
    [
      "docker.dragonflydb.io/dragonflydb/dragonfly:v1.23.0",
      "Dragonfly",
      (pw: string) => ({ DFLY_requirepass: pw }),
      (pw: string) => pw,
    ],
  ])("maps %s as %s with its password, as written", (image, label, env, password) => {
    const pw = randomUUID();
    const svc = service(image, env(pw));
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result.ok && result.connection).toMatchObject({
      name: `app1 (${label})`,
      type: "redis",
      port: 6379,
      password: password(pw),
      database: "0",
    });
  });
});

describe("the env keys discovery reads", () => {
  /** Every env key a published package's discovery declares. */
  function declaredKeys(): string[] {
    return [...servedEngines().values()].flatMap(
      (record) =>
        record.source.package?.manifest.engines.find((engine) => engine.id === record.id)?.discovery?.envKeys ?? [],
    );
  }

  it("are each forwarded by the exporter, and the exporter forwards no key a package does not declare", () => {
    const declared = declaredKeys();
    const forwarded = declaredExporterForwarding().envKeys;
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.filter((key) => !forwarded.includes(key))).toEqual([]);
    expect(forwarded.filter((key) => !declared.includes(key))).toEqual([]);
  });

  it("keep Dragonfly's mixed-case key exactly", () => {
    expect(declaredKeys()).toContain("DFLY_requirepass");
    expect(declaredKeys()).not.toContain("DFLY_REQUIREPASS");
  });
});
