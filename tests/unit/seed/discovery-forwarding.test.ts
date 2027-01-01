/**
 * What the CapRover exporter (`docker/discover.mjs`) forwards of a planted service of every container discovery
 * variant the published packages declare: the env keys it copies into the export and the name of the variable a
 * command line's password flag reads. Each planted service's expected `env` and `requirepassEnv` is written here and
 * compared with `toEqual`, which ignores the order of an object's keys, so the record holds while the exporter takes
 * its forwarded keys from a list of its own and after it reads them from the packages' declared `envKeys`.
 *
 * The services pass through the exporter's own scan (`scanOnce`) over a fake Docker client that answers the two
 * Engine API paths, so no socket, no file and no platform behaviour is involved. Every planted secret is generated
 * at run time.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import { readConfig, scanOnce } from "../../../docker/discover.mjs";
import { forgetServerCatalog, installServerCatalog, servedEngines } from "@/lib/db/server-catalog";
import type { DiscoveredService } from "@/lib/seed/discovery-export";
import { detectEngine, parseImageRepository } from "@/lib/seed/discovery-fingerprint";
import { declaredExporterForwarding } from "../../helpers/declared-forwarding";
import { publishedServerCatalogWithFunctions } from "../../helpers/planted-client-catalog";

const NETWORK_ID = "jolhlap6b0rctoqh21rk8sidt";
const NETWORK_NAME = "captain-overlay-network";

/** One planted service: what its spec carries, the variant it is, and what the exporter is expected to forward. */
interface Planted {
  name: string;
  image: string;
  env: string[];
  command?: string[];
  args?: string[];
  engine: string;
  label: string;
  via: "image" | "env";
  forwardedEnv: Record<string, string>;
  requirepassEnv: string | null;
}

/** The planted services, with fresh secrets on every call. */
function plantedServices(): Planted[] {
  const secret = () => randomUUID();
  const pg = secret();
  const pgfirst = secret();
  const pglast = secret();
  const pgspaced = `a=b ${secret()} c`;
  const pgha = secret();
  const pgvector = secret();
  const pgvectorcache = secret();
  const age = secret();
  const pgbuilt = secret();
  const my = secret();
  const maria = secret();
  const percona = secret();
  const perconaserver = secret();
  const mybuilt = secret();
  const mongo = secret();
  const mongobuilt = secret();
  const perconamongo = { MONGO_INITDB_ROOT_USERNAME: "admin", MONGO_INITDB_ROOT_PASSWORD: secret() };
  const redis = secret();
  const redisbuilt = secret();
  const valkey = secret();
  const keydb = secret();
  const keydbbuilt = secret();
  const dfly = secret();
  const falkor = secret();
  const falkorredis = secret();
  const redict = secret();
  const unforwarded = secret();
  const literal = secret();
  return [
    {
      name: "pg1",
      image: "postgres:16",
      env: ["POSTGRES_USER=app", `POSTGRES_PASSWORD=${pg}`, "POSTGRES_DB=appdb", "PGDATA=/var/lib/postgresql/data"],
      engine: "postgres",
      label: "PostgreSQL",
      via: "image",
      forwardedEnv: {
        POSTGRES_USER: "app",
        POSTGRES_PASSWORD: pg,
        POSTGRES_DB: "appdb",
      },
      requirepassEnv: null,
    },
    {
      name: "postgis1",
      image: "postgis/postgis:16-3.4",
      env: [`POSTGRES_PASSWORD=${pgfirst}`, `POSTGRES_PASSWORD=${pglast}`],
      engine: "postgres",
      label: "PostgreSQL",
      via: "image",
      forwardedEnv: { POSTGRES_PASSWORD: pglast },
      requirepassEnv: null,
    },
    {
      name: "timescale1",
      image: "timescale/timescaledb:latest-pg16",
      env: [`POSTGRES_PASSWORD=${pgspaced}`, "TZ=UTC"],
      engine: "postgres",
      label: "PostgreSQL",
      via: "image",
      forwardedEnv: { POSTGRES_PASSWORD: pgspaced },
      requirepassEnv: null,
    },
    {
      name: "timescaleha1",
      image: "timescale/timescaledb-ha:pg16",
      env: [
        "POSTGRES_USER=tsdb",
        `POSTGRES_PASSWORD=${pgha}`,
        "POSTGRES_DB=metrics",
        "POSTGRES_INITDB_ARGS=--data-checksums",
      ],
      engine: "postgres",
      label: "PostgreSQL",
      via: "image",
      forwardedEnv: {
        POSTGRES_USER: "tsdb",
        POSTGRES_PASSWORD: pgha,
        POSTGRES_DB: "metrics",
      },
      requirepassEnv: null,
    },
    {
      name: "pgvector1",
      image: "pgvector/pgvector:pg16",
      env: [`POSTGRES_PASSWORD=${pgvector}`, `REDIS_PASSWORD=${pgvectorcache}`],
      engine: "postgres",
      label: "PostgreSQL",
      via: "image",
      forwardedEnv: { POSTGRES_PASSWORD: pgvector, REDIS_PASSWORD: pgvectorcache },
      requirepassEnv: null,
    },
    {
      name: "age1",
      image: "apache/age:release_PG18_1.8.0",
      env: [`POSTGRES_PASSWORD=${age}`],
      engine: "postgres",
      label: "PostgreSQL",
      via: "image",
      forwardedEnv: { POSTGRES_PASSWORD: age },
      requirepassEnv: null,
    },
    {
      name: "pgbuilt1",
      image: "img-captain-pgbuilt1:3",
      env: ["POSTGRES_USER=builder", `POSTGRES_PASSWORD=${pgbuilt}`],
      engine: "postgres",
      label: "PostgreSQL",
      via: "env",
      forwardedEnv: {
        POSTGRES_USER: "builder",
        POSTGRES_PASSWORD: pgbuilt,
      },
      requirepassEnv: null,
    },
    {
      name: "mysql1",
      image: "mysql:8.4",
      env: [`MYSQL_ROOT_PASSWORD=${my}`, "MYSQL_DATABASE=shop", "MYSQL_USER=shop", `MYSQL_PASSWORD=${secret()}`],
      engine: "mysql",
      label: "MySQL",
      via: "image",
      forwardedEnv: { MYSQL_ROOT_PASSWORD: my },
      requirepassEnv: null,
    },
    {
      name: "mariadb1",
      image: "mariadb:11",
      env: [`MYSQL_ROOT_PASSWORD=${maria}`, `MARIADB_ROOT_PASSWORD=${secret()}`],
      engine: "mysql",
      label: "MariaDB",
      via: "image",
      forwardedEnv: { MYSQL_ROOT_PASSWORD: maria },
      requirepassEnv: null,
    },
    {
      name: "percona1",
      image: "percona:8.0",
      env: [`MYSQL_ROOT_PASSWORD=${percona}`],
      engine: "mysql",
      label: "Percona",
      via: "image",
      forwardedEnv: { MYSQL_ROOT_PASSWORD: percona },
      requirepassEnv: null,
    },
    {
      name: "perconaserver1",
      image: "percona/percona-server:8.0",
      env: ["MYSQL_ROOT_HOST", `MYSQL_ROOT_PASSWORD=${perconaserver}`],
      engine: "mysql",
      label: "Percona",
      via: "image",
      forwardedEnv: { MYSQL_ROOT_PASSWORD: perconaserver },
      requirepassEnv: null,
    },
    {
      name: "mysqlbuilt1",
      image: "img-captain-mysqlbuilt1:2",
      env: [`MYSQL_ROOT_PASSWORD=${mybuilt}`],
      engine: "mysql",
      label: "MySQL-compatible",
      via: "env",
      forwardedEnv: { MYSQL_ROOT_PASSWORD: mybuilt },
      requirepassEnv: null,
    },
    {
      name: "mongo1",
      image: "mongo:7",
      env: ["MONGO_INITDB_ROOT_USERNAME=admin", `MONGO_INITDB_ROOT_PASSWORD=${mongo}`, "MONGO_INITDB_DATABASE=app"],
      engine: "mongodb",
      label: "MongoDB",
      via: "image",
      forwardedEnv: {
        MONGO_INITDB_ROOT_USERNAME: "admin",
        MONGO_INITDB_ROOT_PASSWORD: mongo,
      },
      requirepassEnv: null,
    },
    {
      name: "mongobuilt1",
      image: "img-captain-mongobuilt1:1",
      env: [`MONGO_INITDB_ROOT_PASSWORD=${mongobuilt}`],
      engine: "mongodb",
      label: "MongoDB",
      via: "env",
      forwardedEnv: { MONGO_INITDB_ROOT_PASSWORD: mongobuilt },
      requirepassEnv: null,
    },
    {
      name: "perconamongo1",
      image: "percona/percona-server-mongodb:8.0",
      env: Object.entries(perconamongo).map(([name, value]) => `${name}=${value}`),
      engine: "mongodb",
      label: "Percona Server for MongoDB",
      via: "image",
      forwardedEnv: perconamongo,
      requirepassEnv: null,
    },
    {
      name: "redis1",
      image: "redis:7",
      env: [`REDIS_PASSWORD=${redis}`],
      command: ["sh", "-c", "redis-server --requirepass $REDIS_PASSWORD"],
      engine: "redis",
      label: "Redis",
      via: "image",
      forwardedEnv: { REDIS_PASSWORD: redis },
      requirepassEnv: "REDIS_PASSWORD",
    },
    {
      name: "redisbuilt1",
      image: "img-captain-redisbuilt1:4",
      env: [`REDIS_PASSWORD=${redisbuilt}`],
      args: ["--requirepass", "${REDIS_PASSWORD}"],
      engine: "redis",
      label: "Redis",
      via: "env",
      forwardedEnv: { REDIS_PASSWORD: redisbuilt },
      requirepassEnv: "REDIS_PASSWORD",
    },
    {
      name: "redisunforwarded1",
      image: "redis:7-alpine",
      env: [`SECRET_PW=${unforwarded}`],
      command: ["redis-server", "--requirepass", "$SECRET_PW"],
      engine: "redis",
      label: "Redis",
      via: "image",
      forwardedEnv: {},
      requirepassEnv: null,
    },
    {
      name: "redisliteral1",
      image: "redis:7",
      env: [],
      command: ["redis-server", "--requirepass", literal],
      engine: "redis",
      label: "Redis",
      via: "image",
      forwardedEnv: {},
      requirepassEnv: null,
    },
    {
      name: "valkey1",
      image: "valkey/valkey:8",
      env: ["VALKEY_EXTRA_FLAGS=--maxmemory 100mb", `REDIS_PASSWORD=${valkey}`],
      command: ["valkey-server", "--requirepass", '"$REDIS_PASSWORD"'],
      engine: "redis",
      label: "Valkey",
      via: "image",
      forwardedEnv: { VALKEY_EXTRA_FLAGS: "--maxmemory 100mb", REDIS_PASSWORD: valkey },
      requirepassEnv: "REDIS_PASSWORD",
    },
    {
      name: "keydb1",
      image: "eqalpha/keydb:latest",
      env: [`KEYDB_PASSWORD=${keydb}`],
      command: ["keydb-server", "--requirepass", "$KEYDB_PASSWORD"],
      engine: "redis",
      label: "KeyDB",
      via: "image",
      forwardedEnv: { KEYDB_PASSWORD: keydb },
      requirepassEnv: "KEYDB_PASSWORD",
    },
    {
      name: "keydbbuilt1",
      image: "img-captain-keydbbuilt1:1",
      env: [`KEYDB_PASSWORD=${keydbbuilt}`],
      engine: "redis",
      label: "KeyDB",
      via: "env",
      forwardedEnv: { KEYDB_PASSWORD: keydbbuilt },
      requirepassEnv: null,
    },
    {
      name: "dragonfly1",
      image: "docker.dragonflydb.io/dragonflydb/dragonfly:v1.23.0",
      env: [`DFLY_requirepass=${dfly}`, `DFLY_REQUIREPASS=${secret()}`, `dfly_requirepass=${secret()}`],
      engine: "redis",
      label: "Dragonfly",
      via: "image",
      forwardedEnv: { DFLY_requirepass: dfly },
      requirepassEnv: null,
    },
    {
      name: "falkordb1",
      image: "falkordb/falkordb:v6.4.2",
      env: [`VALKEY_ARGS=--requirepass ${falkor}`, `FALKORDB_ARGS=${secret()}`],
      engine: "redis",
      label: "FalkorDB",
      via: "image",
      forwardedEnv: { VALKEY_ARGS: `--requirepass ${falkor}` },
      requirepassEnv: null,
    },
    {
      name: "falkordb2",
      image: "falkordb/falkordb:v6.4.2",
      env: [`REDIS_ARGS=--maxmemory 1gb --requirepass ${falkorredis}`],
      engine: "redis",
      label: "FalkorDB",
      via: "image",
      forwardedEnv: { REDIS_ARGS: `--maxmemory 1gb --requirepass ${falkorredis}` },
      requirepassEnv: null,
    },
    {
      name: "redict1",
      image: "registry.redict.io/redict:7",
      env: [`REDIS_PASSWORD=${redict}`],
      command: ["redict-server", "--requirepass", "$REDIS_PASSWORD"],
      engine: "redis",
      label: "Redict",
      via: "image",
      forwardedEnv: { REDIS_PASSWORD: redict },
      requirepassEnv: "REDIS_PASSWORD",
    },
  ];
}

/** The planted services in the shape GET /v1.44/services?status=true answers, each attached under its alias. */
function servicesAnswer(planted: readonly Planted[]) {
  return planted.map((entry, index) => ({
    ID: `svc${String(index).padStart(4, "0")}`,
    Spec: {
      Name: entry.name,
      TaskTemplate: {
        ContainerSpec: { Image: entry.image, Env: entry.env, Command: entry.command, Args: entry.args },
        Networks: [{ Target: NETWORK_ID, Aliases: [`srv-captain--${entry.name}`] }],
      },
    },
    ServiceStatus: { RunningTasks: 1, DesiredTasks: 1 },
  }));
}

/** A Docker client that answers the network listing and the service listing, and fails any other path. */
function fakeClient(planted: readonly Planted[]) {
  return {
    async get(path: string): Promise<unknown> {
      if (path.startsWith("/v1.44/networks?filters=")) return [{ Id: NETWORK_ID, Name: NETWORK_NAME, Scope: "swarm" }];
      if (path === "/v1.44/services?status=true") return servicesAnswer(planted);
      throw new Error(`unexpected GET ${path}`);
    },
  };
}

/** The services the exporter's scan exports for `planted`. */
async function exported(planted: readonly Planted[]): Promise<DiscoveredService[]> {
  const result = await scanOnce({ client: fakeClient(planted), config: readConfig({}, declaredExporterForwarding()) });
  if (!result.ok || !("services" in result)) throw new Error(`the scan failed: ${JSON.stringify(result.status)}`);
  return result.services as DiscoveredService[];
}

beforeAll(async () => {
  installServerCatalog(await publishedServerCatalogWithFunctions());
});

afterAll(() => {
  forgetServerCatalog();
});

describe("CapRover forwarding", () => {
  it("the exporter forwards the recorded keys and command variable of a planted service of every engine's variants", async () => {
    const planted = plantedServices();
    const services = await exported(planted);
    expect(services.map((service) => service.name)).toEqual(planted.map((entry) => entry.name).sort());
    const forwarded = Object.fromEntries(
      services.map((service) => [service.name, { env: service.env, requirepassEnv: service.requirepassEnv }]),
    );
    expect(forwarded).toEqual(
      Object.fromEntries(
        planted.map((entry) => [entry.name, { env: entry.forwardedEnv, requirepassEnv: entry.requirepassEnv }]),
      ),
    );
    const byName = new Map(services.map((service) => [service.name, service]));
    for (const entry of planted) {
      const service = byName.get(entry.name);
      if (service === undefined) throw new Error(`${entry.name} was not exported`);
      expect({ name: entry.name, detected: detectEngine(service) }).toEqual({
        name: entry.name,
        detected: { ok: true, match: { engine: entry.engine, label: entry.label, via: entry.via } },
      });
    }
  });

  it("the planted services hold every image and every env match of every variant the served packages declare", () => {
    const declared = [...servedEngines().values()].flatMap((record) =>
      (
        record.source.package?.manifest.engines.find((engine) => engine.id === record.id)?.discovery?.variants ?? []
      ).flatMap((variant) =>
        (variant.images ?? absentReading("engines[].discovery.variants[].images"))
          .map((image) => `${record.id} ${variant.label} image ${image}`)
          .concat(
            (variant.envMatch ?? absentReading("engines[].discovery.variants[].envMatch")) === null
              ? []
              : [`${record.id} ${variant.label} env`],
          ),
      ),
    );
    expect(declared.length).toBeGreaterThan(0);
    const planted = new Set(
      plantedServices().map((entry) =>
        entry.via === "image"
          ? `${entry.engine} ${entry.label} image ${parseImageRepository(entry.image)}`
          : `${entry.engine} ${entry.label} env`,
      ),
    );
    expect(declared.filter((variant) => !planted.has(variant))).toEqual([]);
  });
});
