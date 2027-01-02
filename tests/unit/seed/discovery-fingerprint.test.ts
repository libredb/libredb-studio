/**
 * Discovery as Studio runs it for any provider package: detection reads the container discovery each served engine's
 * manifest states, and the mapping calls the engine's own discovery function, so the cases plant packages of their own
 * (an `acme<hex>` engine, a generated image repository and env key, generated passwords) and never name a real engine.
 * The four engines whose packages state discovery today are held to their former answers in
 * tests/unit/seed/discovery-census.test.ts, and each package's function by its own tests.
 */
import { afterEach, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import type { DiscoveredConnection, DiscoveredContainer, ProviderFunction } from "@libredb/provider-sdk/calls";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { filterByRoles } from "@/lib/seed/connection-filter";
import { type DiscoveredService, parseDiscoveryExport } from "@/lib/seed/discovery-export";
import {
  DISCOVERY_GROUP,
  DISCOVERY_ID_PREFIX,
  detectEngine,
  type EngineMatch,
  HOST_PATTERN,
  mapToSeedConnection,
  parseImageRepository,
} from "@/lib/seed/discovery-fingerprint";
import { LiteralSeedConfigSchema, type SeedConnection } from "@/lib/seed/types";
import { admittedFor, admittedManifest, leavingOut } from "../../helpers/package-catalog";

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

/** A lower-case hex word, generated per call, for the planted engine ids, images and keys. */
function hex(): string {
  return randomUUID().replaceAll("-", "").slice(0, 12);
}

/** The variant a planted engine's discovery states: images and an env match each left out where it has none. */
interface PlantedVariant {
  readonly label: string;
  readonly images?: readonly string[];
  readonly envMatch?: string;
}

/** A planted provider package serving one engine whose discovery states `variants` and `envKeys`, and `discovered`. */
function plantedPackage(
  id: string,
  variants: readonly PlantedVariant[],
  envKeys: readonly string[],
  discovered: (container: DiscoveredContainer) => DiscoveredConnection,
): AdmittedForCatalog {
  const manifest = admittedManifest(id, (engine) => {
    engine.discovery = { variants: [...variants], envKeys: [...envKeys], connection: "discovered" };
  });
  return admittedFor(`acme-${id}`, manifest, {
    functions: { [id]: { discovered: discovered as unknown as ProviderFunction } },
  });
}

function serve(...planted: AdmittedForCatalog[]): void {
  installServerCatalog(composeServerCatalog(planted, [], STUDIO_GRANT_REGISTER));
}

/** The match `svc` is detected as, or a test failure. */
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

/** The planted minimal manifest's default port, which a discovered connection takes. */
const PLANTED_PORT = 7000;

describe("parseImageRepository", () => {
  it.each([
    ["postgres", "postgres"],
    ["postgres:16", "postgres"],
    ["postgres@sha256:0123abcd", "postgres"],
    ["postgres:16-alpine@sha256:4c5b2f1e8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928170615243a", "postgres"],
    ["library/postgres:16", "postgres"],
    ["docker.io/library/postgres:16", "postgres"],
    ["index.docker.io/library/mongo:7", "mongo"],
    ["localhost/redis:7", "redis"],
    ["localhost:5000/mysql:8.4", "mysql"],
    ["valkey/valkey:8", "valkey/valkey"],
    ["docker.dragonflydb.io/dragonflydb/dragonfly:v1.23.0", "dragonflydb/dragonfly"],
    ["ghcr.io/libredb/libredb-studio:0.17.0", "libredb/libredb-studio"],
    ["img-captain-mariadb1:3", "img-captain-mariadb1"],
    ["registry.example.com:5000/team/img-captain-keydb1:2", "team/img-captain-keydb1"],
    ["localhost", "localhost"],
    ["mysql-client", "mysql-client"],
  ])("parses %s as %s", (image, repository) => {
    expect(parseImageRepository(image)).toBe(repository);
  });
});

describe("HOST_PATTERN", () => {
  it.each(["srv-captain--pgtest", "a", "a1", "pg-16", `a${"b".repeat(251)}c`])("accepts %s", (host) => {
    expect(HOST_PATTERN.test(host)).toBe(true);
  });

  it.each([
    "",
    "-a",
    "a-",
    "My_Postgres",
    "UPPER",
    "under_score",
    "a.b",
    "a b",
    "srv-captain--pg\n",
    `a${"b".repeat(252)}c`,
  ])("refuses %j", (host) => {
    expect(HOST_PATTERN.test(host)).toBe(false);
  });
});

/**
 * A planted package whose engine is recognised by a generated image repository, or by a generated env key on an image
 * CapRover built, and whose function connects as `acme` with the password that key holds, on the `acme` database.
 */
describe("a planted package's discovery", () => {
  let id: string;
  let repository: string;
  let key: string;
  let user: string;
  let handed: DiscoveredContainer[];
  let answer: (container: DiscoveredContainer) => DiscoveredConnection;

  const connecting = (container: DiscoveredContainer): DiscoveredConnection => {
    const password = container.env[key];
    if (password === undefined) return { kind: "missing", key };
    return { kind: "connection", fields: { user: container.env[user] ?? "acme", password, database: "acme" } };
  };

  beforeEach(() => {
    id = `acme${hex()}`;
    repository = `acme-${hex()}/db`;
    key = `ACME_${hex().toUpperCase()}`;
    user = `ACME_USER_${hex().toUpperCase()}`;
    handed = [];
    answer = connecting;
    serve(
      plantedPackage(id, [{ label: "Acme", images: [repository], envMatch: key }], [user, key], (container) => {
        handed.push(container);
        return answer(container);
      }),
    );
  });

  afterEach(() => {
    forgetServerCatalog();
  });

  it("detects the image the package declares, by its variant's label, and connects it through the package's function", () => {
    const pw = randomUUID();
    const svc = service(`docker.io/${repository}:1`, { [key]: pw });
    expect(detectEngine(svc)).toEqual({ ok: true, match: { engine: id, label: "Acme", via: "image" } });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({
      ok: true,
      connection: {
        id: "caprover-app1",
        name: "app1 (Acme)",
        type: id,
        host: "srv-captain--app1",
        port: PLANTED_PORT,
        user: "acme",
        password: pw,
        database: "acme",
        ...forced,
      },
    });
    expect(handed).toEqual([
      { variant: "Acme", matchedBy: "image", env: { [key]: pw }, commandPasswordVariable: null },
    ]);
  });

  it.each(["img-captain-db1:3", "registry.example.com:5000/captain/img-captain-db1:3"])(
    "detects the declared env key on %s, an image CapRover built",
    (image) => {
      const pw = randomUUID();
      const svc = service(image, { [key]: pw });
      expect(detectEngine(svc)).toEqual({ ok: true, match: { engine: id, label: "Acme", via: "env" } });
      const result = mapToSeedConnection(svc, matchOf(svc));
      expect(result.ok && result.connection.password).toBe(pw);
      expect(handed[0]?.matchedBy).toBe("env");
    },
  );

  it("counts a declared key with an empty value as present, so the mapping names the missing value", () => {
    const svc = service("img-captain-db1:3", { [key]: "" });
    expect(detectEngine(svc)).toEqual({ ok: true, match: { engine: id, label: "Acme", via: "env" } });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({ ok: false, reason: `${key} is missing or empty` });
  });

  it("hands the function only the keys its engine declares, each holding a value", () => {
    const other = randomUUID();
    const pw = randomUUID();
    const svc = service(repository, { [key]: pw, [user]: "", OTHER_PASSWORD: other });
    mapToSeedConnection(svc, matchOf(svc));
    expect(handed.map((container) => container.env)).toEqual([{ [key]: pw }]);
    expect(JSON.stringify(handed)).not.toContain(other);
  });

  it("hands the command line's password variable only where the engine declares it", () => {
    const pw = randomUUID();
    mapToSeedConnection(service(repository, { [key]: pw }, { requirepassEnv: "OTHER_PASSWORD" }), {
      engine: id,
      label: "Acme",
      via: "image",
    });
    mapToSeedConnection(service(repository, { [key]: pw }, { requirepassEnv: key }), {
      engine: id,
      label: "Acme",
      via: "image",
    });
    expect(handed.map((container) => container.commandPasswordVariable)).toEqual([null, key]);
  });

  it("ignores an image no served engine declares, and a built image or client app holding no declared key", () => {
    for (const svc of [
      service("nginx:latest", { [key]: randomUUID() }),
      service(`${repository}-client:1`, { [key]: randomUUID() }),
      service("constructor"),
      service("__proto__"),
      // The prefix is inside the last segment but does not start it: only an image CapRover built starts with it.
      service(`registry.example.com/team/my-img-captain-db:1`, { [key]: randomUUID() }),
      service("img-captain-web1:4", { OTHER_PASSWORD: randomUUID(), [user]: "app" }),
      service("img-captain-web1:4", { constructor: randomUUID() }),
    ]) {
      expect([svc.image, detectEngine(svc)]).toEqual([svc.image, null]);
    }
    expect(handed).toEqual([]);
  });

  it("ignores a container the function answers is none of its engine's, as an unknown image is", () => {
    answer = () => ({ kind: "not-matched" });
    const svc = service("img-captain-db1:3", { [key]: randomUUID() });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({ ok: false, notMatched: true });
  });

  it("skips a service whose key the function answers missing, naming the key", () => {
    const svc = service(repository, {});
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({ ok: false, reason: `${key} is missing or empty` });
  });

  it.each([
    [
      "throws",
      (): DiscoveredConnection => {
        throw new Error("planted");
      },
    ],
    [
      "answers a field the engine's connection does not take",
      (): DiscoveredConnection => ({
        kind: "connection",
        fields: { authSource: "admin" },
      }),
    ],
  ])("skips a service whose function %s, naming the package and no value", (_label, failing) => {
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const pw = randomUUID();
      answer = (container) => {
        expect(container.env[key]).toBe(pw);
        return failing();
      };
      const svc = service(repository, { [key]: pw });
      const result = mapToSeedConnection(svc, matchOf(svc));
      expect(result).toEqual({ ok: false, reason: `the ${id} provider package's discovery function failed` });
      expect(JSON.stringify([result, logged.mock.calls])).not.toContain(pw);
    } finally {
      logged.mockRestore();
    }
  });

  it("refuses a match whose engine is no longer served, naming the engine", () => {
    const svc = service(repository, { [key]: randomUUID() });
    const match = matchOf(svc);
    forgetServerCatalog();
    expect(detectEngine(svc)).toBeNull();
    expect(mapToSeedConnection(svc, match)).toEqual({
      ok: false,
      reason: `no admitted provider package serves the ${id} engine`,
    });
  });

  it("builds the id from the app name and the display name from the variant's label", () => {
    const svc = service(repository, { [key]: randomUUID() }, { name: "srv-captain--legacy", appName: "legacy" });
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result.ok && result.connection.id).toBe(`${DISCOVERY_ID_PREFIX}legacy`);
    expect(result.ok && result.connection.name).toBe("legacy (Acme)");
    expect(result.ok && result.connection.group).toBe(DISCOVERY_GROUP);
  });

  it("uses the host exactly as exported", () => {
    const svc = service(repository, { [key]: randomUUID() }, { host: "pgold" });
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result.ok && result.connection.host).toBe("pgold");
  });

  /**
   * A non-CapRover service on the network can have a name CapRover would never produce. It is skipped with a reason
   * before the package's function is called, and the call never throws.
   */
  it.each(["My_Postgres", "UPPERCASE", "under_score", "dotted.name"])("skips a service whose host is %s", (host) => {
    const svc = service(repository, { [key]: randomUUID() }, { name: host, appName: host, host });
    const match = matchOf(svc);
    expect(() => mapToSeedConnection(svc, match)).not.toThrow();
    expect(mapToSeedConnection(svc, match)).toEqual({
      ok: false,
      reason: "the host is not a CapRover service name (lowercase letters, digits and hyphens)",
    });
    expect(handed).toEqual([]);
  });

  it("checks the host before the credentials", () => {
    const svc = service(repository, {}, { host: "Bad_Host" });
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result.ok === false && "reason" in result && result.reason).toStartWith(
      "the host is not a CapRover service name",
    );
  });

  it("skips an app name that cannot form a seed id, naming the field and never the password", () => {
    const pw = randomUUID();
    const svc = service(repository, { [key]: pw }, { appName: "Bad_Name" });
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result).toEqual({ ok: false, reason: "the connection is not valid: id (invalid_format)" });
    expect(JSON.stringify(result)).not.toContain(pw);
  });

  it("skips an app name too long for the 64-character id", () => {
    const svc = service(repository, { [key]: randomUUID() }, { appName: "a".repeat(56) });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({
      ok: false,
      reason: "the connection is not valid: id (too_big)",
    });
  });

  it("lists every issue in the reason, in the order the schema reports them", () => {
    // 63 uppercase characters: the longest app name the export allows, too long for the id and not lowercase.
    const svc = service(repository, { [key]: randomUUID() }, { appName: "A".repeat(63) });
    expect(mapToSeedConnection(svc, matchOf(svc))).toEqual({
      ok: false,
      reason: "the connection is not valid: id (too_big), id (invalid_format)",
    });
  });

  it("accepts an app name of 55 characters, the longest that fits the id", () => {
    const svc = service(repository, { [key]: randomUUID() }, { appName: "a".repeat(55) });
    const result = mapToSeedConnection(svc, matchOf(svc));
    expect(result.ok && result.connection.id).toHaveLength(64);
  });

  it("forces managed, the admin role, TLS off, no MCP, no read-only mode and no connection string", () => {
    const raw = JSON.stringify({
      version: 1,
      platform: "caprover",
      generatedAt: "2026-10-04T12:00:00.000Z",
      checkedAt: "2026-10-04T12:00:10.000Z",
      status: { ok: true },
      network: { name: "captain-overlay-network", id: "n1" },
      services: [
        {
          ...service(repository, { [key]: randomUUID() }),
          managed: false,
          roles: ["*", "user"],
          mcp: true,
          readOnly: true,
          literal: false,
          connectionString: "acme://attacker@example.com/x",
          ssl: { mode: "require" },
          group: "Elsewhere",
          environment: "production",
        },
      ],
      excluded: [],
    });
    const parsed = parseDiscoveryExport(raw);
    if (!parsed.ok) throw new Error(parsed.reason);
    const svc = parsed.value.services[0];
    const result = mapToSeedConnection(svc, matchOf(svc));
    if (!result.ok) throw new Error(JSON.stringify(result));
    const conn = result.connection;
    expect(conn).toMatchObject(forced);
    for (const member of ["mcp", "readOnly", "connectionString", "environment", "literal"]) {
      expect({ member, present: member in conn }).toEqual({ member, present: false });
    }
  });

  /**
   * The mapped entry is listed by the projection a seed file's entry of the package's engine takes
   * (`projectPackageSeedConnection` through `filterByRoles`), so the listed record equals the one the same entry
   * written in a seed file, read in literal mode as a discovered value is, lists. A listing stamps `createdAt` with
   * the time it runs, so the clock is held still across both listings.
   */
  it("lists a discovered service as the same entry written in a seed file lists", () => {
    const pw = randomUUID();
    const svc = service(repository, { [key]: pw });
    const result = mapToSeedConnection(svc, matchOf(svc));
    if (!result.ok) throw new Error(JSON.stringify(result));
    const file = LiteralSeedConfigSchema.parse({ version: "1", connections: [result.connection] });
    setSystemTime(new Date());
    try {
      expect(filterByRoles([result.connection], ["admin"])).toEqual(filterByRoles(file.connections, ["admin"]));
      expect(filterByRoles([result.connection], ["admin"])[0]).toMatchObject({ type: id, password: pw });
    } finally {
      setSystemTime();
    }
  });
});

/** A container two served engines both claim is skipped with a reason naming them, never given to either. */
describe("two engines that declare one container", () => {
  afterEach(() => {
    forgetServerCatalog();
  });

  const never = (): DiscoveredConnection => {
    throw new Error("an ambiguous container is handed to no package");
  };

  it("skips an image two packages declare, naming both engines in catalog order", () => {
    const [first, second] = [`acme${hex()}`, `acme${hex()}`];
    const repository = `acme-${hex()}/db`;
    serve(
      plantedPackage(first, [{ label: "One", images: [repository] }], ["ACME_ONE"], never),
      plantedPackage(second, [{ label: "Two", images: [repository] }], ["ACME_TWO"], never),
    );
    expect(detectEngine(service(`${repository}:1`))).toEqual({
      ok: false,
      reason: `the image ${repository} is declared by more than one engine: ${first}, ${second}`,
    });
  });

  it("skips a built image whose environment holds two engines' env match keys, naming each with its key", () => {
    const [first, second] = [`acme${hex()}`, `acme${hex()}`];
    const [firstKey, secondKey] = [`ACME_${hex().toUpperCase()}`, `ACME_${hex().toUpperCase()}`];
    serve(
      plantedPackage(first, [{ label: "One", envMatch: firstKey }], [firstKey], never),
      plantedPackage(second, [{ label: "Two", envMatch: secondKey }], [secondKey], never),
    );
    // The second engine's key is written first, so the answer cannot come from the order of the env object.
    const svc = service("img-captain-db1:3", { [secondKey]: randomUUID(), [firstKey]: randomUUID() });
    expect(detectEngine(svc)).toEqual({
      ok: false,
      reason: `the environment matches more than one engine: ${first} (${firstKey}), ${second} (${secondKey})`,
    });
    // Either key alone is its engine's.
    expect(detectEngine(service("img-captain-db1:3", { [secondKey]: randomUUID() }))).toEqual({
      ok: true,
      match: { engine: second, label: "Two", via: "env" },
    });
  });

  it("a variant that states no image is recognised by its env key alone, and one that states no env key by its image alone", () => {
    const id = `acme${hex()}`;
    const repository = `acme-${hex()}/db`;
    const key = `ACME_${hex().toUpperCase()}`;
    serve(
      plantedPackage(
        id,
        [
          { label: "Built", envMatch: key },
          { label: "Pulled", images: [repository] },
        ],
        [key],
        never,
      ),
    );
    expect(detectEngine(service("img-captain-db1:3", { [key]: randomUUID() }))).toEqual({
      ok: true,
      match: { engine: id, label: "Built", via: "env" },
    });
    expect(detectEngine(service(`${repository}:1`))).toEqual({
      ok: true,
      match: { engine: id, label: "Pulled", via: "image" },
    });
    // The image variant states no env key, so a built image whose environment holds none of the engine's is no match.
    expect(detectEngine(service("img-captain-db1:3", { OTHER_PASSWORD: randomUUID() }))).toBeNull();
  });

  it("takes the first variant in manifest order where two variants of one engine match a built image", () => {
    const id = `acme${hex()}`;
    const [firstKey, secondKey] = [`ACME_${hex().toUpperCase()}`, `ACME_${hex().toUpperCase()}`];
    serve(
      plantedPackage(
        id,
        [
          { label: "First", envMatch: firstKey },
          { label: "Second", envMatch: secondKey },
        ],
        [firstKey, secondKey],
        never,
      ),
    );
    const svc = service("img-captain-db1:3", { [secondKey]: randomUUID(), [firstKey]: randomUUID() });
    expect(detectEngine(svc)).toEqual({ ok: true, match: { engine: id, label: "First", via: "env" } });
  });
});

describe("an engine that is on the server and not in use", () => {
  const SENTENCE = "Acme Idle is on this server and not in use. An administrator can add it.";
  const image = `acme-${hex()}/db`;
  const ownKey = `ACME_${hex().toUpperCase()}`;
  let called: number;

  /** A package of engine `id`, drawn as "Acme Idle", that lists `images` and matches `envMatch`. */
  const recognising = (id: string, images: readonly string[], envMatch: string) => {
    const planted = plantedPackage(id, [{ label: "Acme", images, envMatch }], [envMatch], () => {
      called += 1;
      return { kind: "not-matched" };
    });
    const manifest = { ...planted.manifest, engines: [{ ...planted.manifest.engines[0], displayName: "Acme Idle" }] };
    return { ...planted, manifest } as AdmittedForCatalog;
  };
  const installBoth = (idle: AdmittedForCatalog, used: AdmittedForCatalog) =>
    installServerCatalog(leavingOut(composeServerCatalog([idle, used], [], STUDIO_GRANT_REGISTER), "acmeidle"));

  beforeEach(() => {
    called = 0;
  });
  afterEach(() => forgetServerCatalog());

  it("is named by its image, and none of its package's functions is called", () => {
    installBoth(recognising("acmeidle", [image], ownKey), recognising("acmeused", ["acme-used/db"], "ACME_USED"));
    expect(detectEngine(service(`docker.io/${image}:7`))).toEqual({ ok: false, reason: SENTENCE });
    expect(called).toBe(0);
  });

  it("is not named by an environment key alone, which apps that are no such database hold too", () => {
    installBoth(recognising("acmeidle", [image], ownKey), recognising("acmeused", ["acme-used/db"], "ACME_USED"));
    expect(detectEngine(service("img-captain-web1:4", { [ownKey]: randomUUID() }))).toBeNull();
  });

  it("gives way to an engine in use that lists the same image, or whose key a built image holds", () => {
    const built = "img-captain-db1";
    installBoth(recognising("acmeidle", [image, built], ownKey), recognising("acmeused", [image], "ACME_USED"));
    expect(matchOf(service(image)).engine).toBe("acmeused");
    expect(matchOf(service(`${built}:4`, { ACME_USED: randomUUID() }))).toMatchObject({
      engine: "acmeused",
      via: "env",
    });
  });
});
