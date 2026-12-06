import { describe, it, expect, beforeEach, afterEach, afterAll, beforeAll } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "path";
import type { OpenContext } from "@libredb/provider-sdk/calls";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { ProviderUnavailableError } from "@/lib/db/errors";
import { clearProviderCache, getOrCreateEditorSession } from "@/lib/db/factory";
import { type EngineRecord, forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { getManagedConnections, resetCache } from "@/lib/seed";
import { resetPlaintextWarnings } from "@/lib/seed/credential-resolver";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import {
  admittedFor,
  admittedManifest,
  packageRow,
  SASL_MECHANISM_GRANTS,
  withSaslMechanismField,
} from "../../helpers/package-catalog";
import { admitSessionPackages, setHooks } from "../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";

const FIXTURES = path.resolve(__dirname, "../../fixtures/seed-connections");

describe("seed pipeline integration", () => {
  // PostgreSQL and LibreDB, the types of the seeds here, are served by their provider packages (#3177, #3182), so the
  // describe installs the catalog serving them.
  beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres", "provider-libredb")));
  afterAll(forgetServerCatalog);

  beforeEach(() => {
    resetCache();
    resetPlaintextWarnings();
  });

  afterEach(() => {
    delete process.env.SEED_CONFIG_PATH;
    delete process.env.TEST_PG_PASSWORD;
    delete process.env.TEST_ANALYTICS_PASSWORD;
    delete process.env.TEST_PG_URI;
    delete process.env.TEST_REPLICA_PASSWORD;
    delete process.env.SEED_CACHE_TTL_MS;
    delete process.env.GOOD_PASSWORD;
    delete process.env.TEST_READ_ONLY;
  });

  it("full pipeline: load -> resolve -> filter (admin)", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");
    process.env.TEST_PG_PASSWORD = "pg-secret";
    process.env.TEST_ANALYTICS_PASSWORD = "mysql-secret";
    process.env.TEST_PG_URI = "postgresql://host/db";
    process.env.TEST_REPLICA_PASSWORD = randomUUID();

    const conns = await getManagedConnections(["admin"]);
    expect(conns).toHaveLength(4);
    expect(conns[0].password).toBe("pg-secret");
    expect(conns[0].seedId).toBe("test-postgres");
    expect(conns[0].id).toBe("seed:test-postgres");
  });

  it("full pipeline: load -> resolve -> filter (user)", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");
    process.env.TEST_PG_PASSWORD = "pg-secret";
    process.env.TEST_ANALYTICS_PASSWORD = "mysql-secret";
    process.env.TEST_PG_URI = "postgresql://host/db";
    process.env.TEST_REPLICA_PASSWORD = randomUUID();

    const conns = await getManagedConnections(["user"]);
    expect(conns).toHaveLength(2);
    expect(conns.map((c) => c.seedId)).toEqual(["test-analytics", "test-replica"]);
  });

  it("partial failure: one connection skipped, others work", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "mixed-credentials.yaml");
    process.env.GOOD_PASSWORD = "good-pass";

    const conns = await getManagedConnections(["admin"]);
    expect(conns).toHaveLength(2);
    expect(conns[0].password).toBe("good-pass");
    expect(conns[1].password).toBe("hardcoded_secret");
  });

  it("returns empty array when config file missing", async () => {
    process.env.SEED_CONFIG_PATH = "/nonexistent/path.yaml";
    const conns = await getManagedConnections(["admin"]);
    expect(conns).toHaveLength(0);
  });

  it("hot-reload: cache expires, new config loaded", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");
    process.env.SEED_CACHE_TTL_MS = "1";
    process.env.TEST_PG_PASSWORD = "pg-secret";
    process.env.TEST_ANALYTICS_PASSWORD = "mysql-secret";
    process.env.TEST_PG_URI = "postgresql://host/db";
    process.env.TEST_REPLICA_PASSWORD = randomUUID();

    const conns1 = await getManagedConnections(["admin"]);
    expect(conns1).toHaveLength(4);

    await new Promise((r) => setTimeout(r, 10));

    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "minimal-config.yaml");
    resetCache();

    const conns2 = await getManagedConnections(["admin"]);
    expect(conns2).toHaveLength(1);
    expect(conns2[0].seedId).toBe("minimal-pg");
  });

  it("defaults merge: global defaults applied to connections", async () => {
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "valid-config.yaml");
    process.env.TEST_PG_PASSWORD = "pg-secret";
    process.env.TEST_ANALYTICS_PASSWORD = "mysql-secret";
    process.env.TEST_PG_URI = "postgresql://host/db";
    process.env.TEST_REPLICA_PASSWORD = randomUUID();

    const conns = await getManagedConnections(["admin"]);
    const analytics = conns.find((c) => c.seedId === "test-analytics");
    expect(analytics?.managed).toBe(false);

    const replica = conns.find((c) => c.seedId === "test-replica");
    expect(replica?.managed).toBe(true);
    expect(replica?.environment).toBe("production");
  });

  it("a seeded read-only mode written as an environment reference refuses the file, naming the file and the field", async () => {
    // The mode names no credential and no address, so no reference is resolved in it (#1089), and the
    // file is validated before anything is resolved: the refusal names the field.
    const file = path.join(FIXTURES, "readonly-reference.yaml");
    process.env.SEED_CONFIG_PATH = file;
    process.env.TEST_READ_ONLY = "true";

    const error = (await getManagedConnections(["admin"]).catch((thrown: unknown) => thrown)) as Error;
    expect(error.message).toStartWith(`Invalid seed config at ${file}: connections.0.readOnly: `);
  });

  it("a read-only mode in defaults refuses the file, naming the file and the per-connection rule", async () => {
    const file = path.join(FIXTURES, "readonly-defaults.yaml");
    process.env.SEED_CONFIG_PATH = file;

    await expect(getManagedConnections(["admin"])).rejects.toThrow(
      `Invalid seed config at ${file}: defaults.readOnly: readOnly is set per connection and never in defaults: add readOnly: true to each seed connection that must refuse writes`,
    );
  });
});

/**
 * Core's SASL mechanism field on a seeded connection whose engine declares it: a planted package engine (neutral ids of
 * tests/helpers/package-catalog.ts) served by a catalog composed in memory, and a seed file written at run time into a
 * scratch directory, both forgotten after.
 */
describe("the SASL mechanism of a seeded connection whose engine declares the field", () => {
  const ENGINE = "acmeseedsasl";
  const variable = `ACME_SASL_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
  const password = randomUUID();
  const directory = scratchDirectory("studio-seed-pipeline-sasl-");

  /** The seed file holding one connection of {@link ENGINE} with `saslMechanism` as written, its path. */
  const seedFile = (saslMechanism: string): string => {
    const file = path.join(directory, `seed-${randomUUID()}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "events",
            name: "Events",
            type: ENGINE,
            host: "broker.internal",
            port: 9092,
            user: "reader",
            password: `\${${variable}}`,
            saslMechanism,
            ssl: { mode: "verify-full" },
            roles: ["*"],
          },
        ],
      }),
    );
    return file;
  };

  beforeAll(() => {
    // Its row grants the mechanism identity, as Kafka's manifest grants its own.
    const pkg = admittedFor(
      "acme-seed-sasl",
      admittedManifest(ENGINE, (engine) => withSaslMechanismField(engine)),
    );
    installServerCatalog(
      composeServerCatalog(
        [pkg],
        [],
        STUDIO_GRANT_REGISTER.withPackageRows([packageRow(pkg, ENGINE, SASL_MECHANISM_GRANTS)]),
      ),
    );
  });

  beforeEach(() => {
    process.env[variable] = password;
    resetCache();
  });

  afterEach(() => {
    delete process.env[variable];
    delete process.env.SEED_CONFIG_PATH;
  });

  afterAll(() => {
    forgetServerCatalog();
    resetCache();
    removeScratch(directory);
  });

  it("a seeded connection's SASL mechanism reaches the listed connection", async () => {
    // Both halves of the round trip fail silently: zod strips a key the schema does not declare,
    // and the filter is a hand-written field list. The listed connection is where both show.
    process.env.SEED_CONFIG_PATH = seedFile("SCRAM-SHA-512");

    const conns = await getManagedConnections(["admin"]);
    expect(conns).toHaveLength(1);
    expect(conns[0].type).toBe(ENGINE as never);
    expect((conns[0] as unknown as Readonly<Record<string, unknown>>).saslMechanism).toBe("SCRAM-SHA-512");
    // The control: the credential beside it is resolved from the environment as before.
    expect(conns[0].password).toBe(password);
  });

  it("a seeded mechanism written as an environment reference refuses the file, naming the file and the field", async () => {
    // A mechanism names no credential and no address, so no reference is resolved in it, and the
    // file is validated before anything is resolved: the refusal names the field.
    const mechanismVariable = `ACME_MECHANISM_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
    const file = seedFile(`\${${mechanismVariable}}`);
    process.env.SEED_CONFIG_PATH = file;
    process.env[mechanismVariable] = "SCRAM-SHA-512";
    try {
      const error = (await getManagedConnections(["admin"]).catch((thrown: unknown) => thrown)) as Error;
      expect(error.message).toStartWith(`Invalid seed config at ${file}: connections.0.saslMechanism: `);
    } finally {
      delete process.env[mechanismVariable];
    }
  });
});

/**
 * A seed entry of an engine an admitted provider package serves, end to end: listed with the fields its declaration
 * names, resolved with the package engine's record, opened through the package's own `open` with exactly those fields
 * and the seed's id; and, with the package refused at boot, listed unavailable and refused as `PROVIDER_UNAVAILABLE`
 * naming the code (docs/providers/CONTRACT.md, clauses C-107 and C-109). The package is written into a scratch
 * providers directory and admitted by Studio's boot admission (tests/helpers/package-session-fixture.ts); the catalog and
 * the host core are forgotten after, so the cases above run as before. The password is generated at run time.
 */
describe("a provider package engine's seed", () => {
  const ENGINE = "acmeseedpipe";
  const ADMIN = { role: "admin", username: "test" } as const;
  const variable = `ACME_SEED_PASSWORD_${randomUUID().replaceAll("-", "_").toUpperCase()}`;
  const password = randomUUID();
  const providers = scratchDirectory("studio-seed-pipeline-package-");
  const seedFile = path.join(providers, "seed-connections.json");
  let engine: EngineRecord;

  beforeAll(async () => {
    engine = (await admitSessionPackages(providers, [{ name: "acme-seed-pipe", engine: ENGINE }])).get(
      ENGINE,
    ) as EngineRecord;
    installHostCore(createHostCore(), "test");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "acme",
            name: "Acme",
            type: ENGINE,
            host: "acme.internal",
            port: 7001,
            user: "reader",
            password: `\${${variable}}`,
            roles: ["admin"],
          },
        ],
      }),
    );
  });

  beforeEach(() => {
    process.env.SEED_CONFIG_PATH = seedFile;
    process.env[variable] = password;
    resetCache();
  });

  afterEach(() => {
    delete process.env[variable];
    delete process.env.SEED_CONFIG_PATH;
  });

  afterAll(async () => {
    await clearProviderCache();
    forgetHostCore();
    forgetServerCatalog();
    resetCache();
    removeScratch(providers);
  });

  it("a package engine's seed lists, resolves and opens through its package", async () => {
    const listed = await getManagedConnections(["admin"]);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      id: "seed:acme",
      name: "Acme",
      type: ENGINE,
      host: "acme.internal",
      port: 7001,
      user: "reader",
      password,
      managed: true,
      roles: ["admin"],
      seedId: "acme",
    });

    const resolved = await resolveServedConnection({ connectionId: "seed:acme" }, ADMIN);
    expect(resolved.engine).toBe(engine);
    expect(resolved.connection).toMatchObject({ id: "seed:acme", type: ENGINE, password });

    const opens: OpenContext[] = [];
    setHooks(ENGINE, {
      open: (ctx) => {
        opens.push(ctx as OpenContext);
        return Promise.resolve({ handle: { session: randomUUID() } });
      },
      close: () => Promise.resolve(),
    });
    await getOrCreateEditorSession(resolved.connection, resolved.engine, { allowExternalFileAccess: true });
    expect(opens).toHaveLength(1);
    expect(opens[0]?.connection).toEqual({ host: "acme.internal", port: 7001, user: "reader", password });
    expect(opens[0]?.seedId).toBe("acme");
    expect(opens[0]?.connectionId).toBe("seed:acme");
  });

  // Last in the describe: it replaces the admitted catalog with one that refuses the package, which afterAll forgets.
  it("a package engine's seed whose package was refused at boot is listed unavailable and refused as PROVIDER_UNAVAILABLE", async () => {
    forgetServerCatalog();
    installServerCatalog(
      composeServerCatalog(
        [],
        [{ name: "acme-seed-pipe", version: "1.0.0", engines: [ENGINE], code: "PROVIDER_DIGEST_MISMATCH" }],
        STUDIO_GRANT_REGISTER,
      ),
    );
    const listed = await getManagedConnections(["admin"]);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: "seed:acme", type: ENGINE, managed: true, seedId: "acme" });
    expect(JSON.stringify(listed)).not.toContain(password);

    const refusal = await resolveServedConnection({ connectionId: "seed:acme" }, ADMIN).catch(
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(ProviderUnavailableError);
    expect((refusal as ProviderUnavailableError).codes).toEqual(["PROVIDER_DIGEST_MISMATCH"]);
  });
});
