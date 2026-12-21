import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, mock, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "path";

const FIXTURES = path.resolve(__dirname, "../../fixtures/seed-connections");
process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "multi-role-config.yaml");
process.env.ADMIN_PG_PASS = "admin-secret";
process.env.USER_ANALYTICS_PASS = "user-secret";
process.env.SHARED_PG_PASS = "shared-secret";
process.env.BOTH_PG_PASS = "both-secret";

// Mock auth — must be before route import
mock.module("@/lib/auth", () => ({
  getSession: mock(() => ({ role: "admin", username: "admin@test.com" })),
  readSession: mock(async () => ({
    kind: "authenticated",
    session: { role: "admin", username: "admin@test.com" },
  })),
  verifyJWT: mock(() => ({ role: "admin", username: "admin@test.com" })),
}));

import { GET } from "@/app/api/connections/managed/route";
import { getManagedConnections, resetCache } from "@/lib/seed";
import { resetDiscoveryCache } from "@/lib/seed/discovery-loader";
import { getSession } from "@/lib/auth";
import { resetSampleSeedStates, setSampleSeedState, unavailableSentence } from "@/lib/seed/samples";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_NAME,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  plantDeclaredSample,
  plantSecondDeclaredSample,
  SECOND_SAMPLE_FILE,
  SECOND_SAMPLE_NAME,
  SECOND_SAMPLE_PATH,
  SECOND_SAMPLE_SEED_ID,
} from "../../helpers/planted-declared-sample";
import { seedSamples } from "../../helpers/sample-seeding";
import { SEED_CONFIG_UNREADABLE_REASON } from "@/hooks/use-connection-payload";
import { postgresService, writeDiscoveryExport, type DiscoveryExportFixture } from "../../helpers/discovery-fixture";
import { recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import { admittedConnection, grantedSnapshot, WRITE_CREDENTIAL } from "../../helpers/governance/granted-snapshot";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { PACKAGE_STAND_IN } from "../../helpers/fake-package-provider";
import {
  servingCommittedPackages,
  servingCommittedPackagesBeside,
  servingCommittedPackagesWithFunctions,
  withCatalogInPlaceOf,
} from "../../helpers/committed-package-catalog";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import {
  admittedFor,
  admittedManifest,
  packageRow,
  withApiKeyPair,
  withEngineRecord,
  withOperatorOnlyFields,
} from "../../helpers/package-catalog";

/*
  A sample path that runs through a regular file is a path the admission cannot check on POSIX, which reports it as
  ENOTDIR, so the sample is refused target-unreadable. Windows reports the same path as absent (ENOENT), so the
  admission lets it through and its copy fails at the mkdir instead, as copy-failed. Both are a failed sample listed
  unavailable with its reason while the listing still answers, which is what the test below holds.
*/
const UNCHECKABLE_PATH_REASON = process.platform === "win32" ? "copy-failed" : "target-unreadable";

// PostgreSQL is served from its provider package (#3177), so its seeds are read against the catalog serving it, and a case
// that installs a catalog of its own installs this one again after.
// A discovered service is connected by its provider package's discovery function, so the package serves its functions.
const FILE_CATALOG = await servingCommittedPackagesWithFunctions("provider-postgres");
const fileCatalog = () => FILE_CATALOG;
beforeAll(() => installServerCatalog(fileCatalog()));
afterAll(forgetServerCatalog);

describe("control 3.39, 3.48: GET /api/connections/managed", () => {
  beforeEach(() => {
    resetCache();
    // Reset mock to default admin session
    (getSession as ReturnType<typeof mock>).mockImplementation(() => ({ role: "admin", username: "admin@test.com" }));
  });

  // One seed entry whose MCP opt-in is not a boolean fails the whole file, as any invalid field
  // does, and the failure names itself (#246).
  it("names the seed configuration when one connection's mcp is not a boolean", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-seed-mcp-"));
    const file = path.join(dir, "seed-connections.json");
    writeFileSync(
      file,
      JSON.stringify({
        version: "1",
        connections: [{ id: "shop", name: "Shop", type: "postgres", host: "shop.example", roles: ["*"], mcp: "yes" }],
      }),
    );
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
    try {
      const res = await GET();
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        error: "Failed to load managed connections",
        reason: SEED_CONFIG_UNREADABLE_REASON,
      });
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      resetCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Read roots bind what agent mode and MCP read, and a run resolves them from the file on the server, so the browser's
  // copy of a seed never holds them and a Duplicate never copies them into a connection of the user's own.
  // Held on LibreDB's package record, crafted so its grant reads the roots, the only engine a seed may declare them on.
  it("never lists a seed's read roots, managed or unmanaged", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-seed-roots-"));
    const file = path.join(dir, "seed-connections.json");
    const plant = {
      type: PACKAGE_STAND_IN.type,
      database: "plant.libredb",
      roles: ["*"],
      agentReadRoots: [`root-${randomUUID()}`, `root-${randomUUID()}`],
    };
    writeFileSync(
      file,
      JSON.stringify({
        version: "1",
        connections: [
          { ...plant, id: "plant-a", name: "Plant A" },
          { ...plant, id: "plant-b", name: "Plant B", managed: false },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
    try {
      const res = await withCatalogInPlaceOf(
        fileCatalog,
        withEngineRecord(servingCommittedPackages("provider-libredb"), PACKAGE_STAND_IN.type, (engine) => ({
          ...engine,
          grants: Object.freeze({ ...engine.grants, readRootsRequired: true }),
        })),
        () => GET(),
      );
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.connections.map((conn: { seedId: string }) => conn.seedId)).toEqual(["plant-a", "plant-b"]);
      for (const conn of data.connections) expect(conn).not.toHaveProperty("agentReadRoots");
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      resetCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // The fields an engine declares for itself with no dialog are seed-only fields a connection a browser supplies cannot
  // set, so the browser's copy never holds them and a Duplicate of an unmanaged seed never carries them inline. Held on
  // a planted package engine that declares three.
  it("never lists a seed's fields its engine declares with no dialog, managed or unmanaged", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-seed-identity-"));
    const file = path.join(dir, "seed-connections.json");
    const engineId = "acmemanagedonly";
    const fields = ["acmePolicyNote", "acmeCertificatePath", "acmeKeyPath"];
    const pkg = admittedFor(`${engineId}-pkg`, admittedManifest(engineId, withOperatorOnlyFields(fields)));
    const catalog = composeServerCatalog(
      [pkg],
      [],
      STUDIO_GRANT_REGISTER.withPackageRows([
        packageRow(pkg, engineId, {
          connectionFieldClasses: fields.map((field) => ({ field, class: "identity" as const })),
        }),
      ]),
    );
    const plant = {
      type: engineId,
      host: "planted.ornek.net",
      roles: ["*"],
      acmePolicyNote: `note-${randomUUID()}`,
      acmeCertificatePath: path.join(dir, "client.pem"),
      acmeKeyPath: path.join(dir, "client.key"),
    };
    writeFileSync(
      file,
      JSON.stringify({
        version: "1",
        connections: [
          { ...plant, id: "plant-a", name: "Plant A" },
          { ...plant, id: "plant-b", name: "Plant B", managed: false },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
    try {
      const res = await withCatalogInPlaceOf(fileCatalog, catalog, () => GET());
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.connections.map((conn: { seedId: string }) => conn.seedId)).toEqual(["plant-a", "plant-b"]);
      for (const conn of data.connections) {
        for (const field of fields) {
          expect([conn.seedId, field, field in conn]).toEqual([conn.seedId, field, false]);
        }
      }
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      resetCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Whom the operator offers a seed to is read on the server, where the file-access posture is decided from it; the
  // browser is sent only the roles its session holds, so neither copy of a seed carries the marker.
  it("never lists the server-side marker of whom a seed is offered to, which the server's record carries", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-seed-audience-"));
    const file = path.join(dir, "seed-connections.json");
    const db = { type: "postgres", host: "db.ornek.net" };
    writeFileSync(
      file,
      JSON.stringify({
        version: "1",
        connections: [
          { ...db, id: "pair", name: "Pair", roles: ["admin", "user"] },
          { ...db, id: "pair-editable", name: "Pair editable", roles: ["admin", "user"], managed: false },
          { ...db, id: "admins", name: "Admins", roles: ["admin"] },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
    try {
      // The server's records: the two seeds also offered to a user carry it, the admins' seed does not.
      const server = await getManagedConnections(["admin"]);
      expect(server.map((c) => [c.seedId, c.sharedWithNonAdminRoles === true])).toEqual([
        ["pair", true],
        ["pair-editable", true],
        ["admins", false],
      ]);
      for (const session of [
        { role: "admin", username: "admin@test.com" },
        { role: "user", username: "user@test.com" },
      ]) {
        (getSession as ReturnType<typeof mock>).mockImplementation(() => session);
        // oxlint-disable-next-line no-await-in-loop -- one session at a time.
        const res = await GET();
        expect(res.status).toBe(200);
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const data = await res.json();
        expect(data.connections.length).toBeGreaterThan(0);
        for (const conn of data.connections) expect(conn).not.toHaveProperty("sharedWithNonAdminRoles");
      }
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      resetCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns managed connections for admin role", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.connections.length).toBeGreaterThan(0);
    expect(data.cacheHint).toBe(60000);
  });

  it("filters connections by role", async () => {
    const res = await GET();
    const data = await res.json();
    const ids = data.connections.map((c: { seedId: string }) => c.seedId);
    expect(ids).toContain("admin-only");
    expect(ids).toContain("everyone");
    expect(ids).toContain("admin-and-user");
  });

  it("strips password from managed:true connections", async () => {
    const res = await GET();
    const data = await res.json();
    const managed = data.connections.find((c: { managed: boolean }) => c.managed);
    if (managed) {
      expect(managed.password).toBeUndefined();
    }
  });

  /** A catalog serving `acmekeypair`, the planted engine the fixture's API key seeds name (`withApiKeyPair`). */
  const keyPairCatalog = () => {
    const pkg = admittedFor("acmekeypair-pkg", admittedManifest("acmekeypair", withApiKeyPair));
    return servingCommittedPackagesBeside([pkg], [packageRow(pkg, "acmekeypair")], "provider-postgres");
  };

  // A managed connection is opened by id (`buildConnectionPayload` sends `seed:<id>`), so the
  // browser needs none of its credentials: every field the storage layer classifies as secret
  // stays on the server, not only the password.
  it("withholds every credential of a managed:true connection", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "managed-secrets-config.yaml");
    process.env.MANAGED_API_KEY_ID = "CANARY-MANAGED-KEY-ID";
    process.env.MANAGED_API_KEY_SECRET = "CANARY-MANAGED-KEY-SECRET";
    process.env.MANAGED_PG_PASSWORD = "CANARY-MANAGED-PG-PASSWORD";
    process.env.MANAGED_PG_URI = "postgresql://app:CANARY-MANAGED-URI-PASSWORD@pg.internal/app";
    process.env.EDITABLE_API_KEY_ID = "editable-key-id";
    process.env.EDITABLE_API_KEY_SECRET = "editable-key-secret";
    resetCache();

    try {
      const res = await withCatalogInPlaceOf(fileCatalog, keyPairCatalog(), () => GET());
      expect(res.status).toBe(200);
      const data = await res.json();
      const keys = data.connections.find((c: { seedId: string }) => c.seedId === "managed-keys");
      const mtls = data.connections.find((c: { seedId: string }) => c.seedId === "managed-mtls");
      const uri = data.connections.find((c: { seedId: string }) => c.seedId === "managed-uri");

      // Control: each is listed, and what is not a credential still reaches the browser.
      expect(keys.host).toBe("keys.internal");
      expect(mtls.user).toBe("app");
      expect(uri.type).toBe("postgres");
      expect(mtls.ssl).toEqual({
        mode: "verify-full",
        caCert: "CA-CERTIFICATE-PEM",
        clientCert: "CLIENT-CERTIFICATE-PEM",
      });

      expect("apiKeyId" in keys).toBe(false);
      expect("apiKeySecret" in keys).toBe(false);
      expect("password" in mtls).toBe(false);
      expect("connectionString" in uri).toBe(false);
      const managedBody = JSON.stringify(data.connections.filter((c: { managed: boolean }) => c.managed));
      for (const canary of [
        "CANARY-MANAGED-KEY-ID",
        "CANARY-MANAGED-KEY-SECRET",
        "CANARY-MANAGED-PG-PASSWORD",
        "CANARY-MANAGED-TLS-CLIENT-KEY",
        "CANARY-MANAGED-URI-PASSWORD",
      ]) {
        expect(managedBody).not.toContain(canary);
      }
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      delete process.env.MANAGED_API_KEY_ID;
      delete process.env.MANAGED_API_KEY_SECRET;
      delete process.env.MANAGED_PG_PASSWORD;
      delete process.env.MANAGED_PG_URI;
      delete process.env.EDITABLE_API_KEY_ID;
      delete process.env.EDITABLE_API_KEY_SECRET;
      resetCache();
    }
  });

  // The other side of the same line: an editable seed is copied into the browser to be edited,
  // so it keeps what the editor needs, the API key pair included.
  it("still hands an editable connection its API key pair", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "managed-secrets-config.yaml");
    process.env.MANAGED_API_KEY_ID = "managed-key-id";
    process.env.MANAGED_API_KEY_SECRET = "managed-key-secret";
    process.env.MANAGED_PG_PASSWORD = "managed-pg-password";
    process.env.MANAGED_PG_URI = "postgresql://app:managed-uri-password@pg.internal/app";
    process.env.EDITABLE_API_KEY_ID = "editable-key-id";
    process.env.EDITABLE_API_KEY_SECRET = "editable-key-secret";
    resetCache();

    try {
      const res = await withCatalogInPlaceOf(fileCatalog, keyPairCatalog(), () => GET());
      const data = await res.json();
      const editable = data.connections.find((c: { seedId: string }) => c.seedId === "editable-keys");

      expect(editable.managed).toBe(false);
      expect(editable.apiKeyId).toBe("editable-key-id");
      expect(editable.apiKeySecret).toBe("editable-key-secret");
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      delete process.env.MANAGED_API_KEY_ID;
      delete process.env.MANAGED_API_KEY_SECRET;
      delete process.env.MANAGED_PG_PASSWORD;
      delete process.env.MANAGED_PG_URI;
      delete process.env.EDITABLE_API_KEY_ID;
      delete process.env.EDITABLE_API_KEY_SECRET;
      resetCache();
    }
  });

  // Elasticsearch's API key pair (#3309), on seeds of the engine its own package serves, as boot admits it: a managed
  // seed hands neither half to the browser and an editable one hands both, whichever classification map stores the
  // pair as secret.
  it("hands an Elasticsearch seed's API key pair to a browser only for an editable seed", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-seed-keys-"));
    const file = path.join(dir, "seed-connections.json");
    const pairOf = () => ({ apiKeyId: `key-id-${randomUUID()}`, apiKeySecret: randomUUID() });
    const [managedPair, editablePair] = [pairOf(), pairOf()];
    const logs = { type: "elasticsearch", host: "logs.internal", port: 9200, roles: ["*"] };
    writeFileSync(
      file,
      JSON.stringify({
        version: "1",
        connections: [
          { ...logs, id: "logs-managed", name: "Logs", ...managedPair },
          { ...logs, id: "logs-editable", name: "Logs editable", managed: false, ...editablePair },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
    try {
      const keysCatalog = await servingCommittedPackagesWithFunctions("provider-postgres", "provider-elasticsearch");
      const res = await withCatalogInPlaceOf(fileCatalog, keysCatalog, () => GET());
      expect(res.status).toBe(200);
      const data = await res.json();
      const managed = data.connections.find((c: { seedId: string }) => c.seedId === "logs-managed");
      const editable = data.connections.find((c: { seedId: string }) => c.seedId === "logs-editable");
      // Control: both are listed, and what is not a credential still reaches the browser.
      expect([managed.host, editable.host]).toEqual(["logs.internal", "logs.internal"]);
      expect(["apiKeyId" in managed, "apiKeySecret" in managed]).toEqual([false, false]);
      expect(JSON.stringify(managed)).not.toContain(managedPair.apiKeyId);
      expect(JSON.stringify(managed)).not.toContain(managedPair.apiKeySecret);
      expect([editable.apiKeyId, editable.apiKeySecret]).toEqual([editablePair.apiKeyId, editablePair.apiKeySecret]);
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      resetCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns 401 when no session", async () => {
    (getSession as ReturnType<typeof mock>).mockImplementation(() => null);
    const res = await GET();
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("AUTH_REQUIRED");
  });

  it("returns empty array when config file missing", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = "/nonexistent/path.yaml";
    resetCache();
    const res = await GET();
    const data = await res.json();
    expect(data.connections).toHaveLength(0);
    process.env.SEED_CONFIG_PATH = origPath;
    resetCache();
  });

  it("includes credentials for managed:false connections", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = path.join(
      path.resolve(__dirname, "../../fixtures/seed-connections"),
      "valid-config.yaml",
    );
    process.env.TEST_PG_PASSWORD = "pg-pass";
    process.env.TEST_ANALYTICS_PASSWORD = "mysql-pass";
    process.env.TEST_PG_URI = "postgresql://host/db";
    process.env.TEST_REPLICA_PASSWORD = randomUUID();
    resetCache();

    const res = await GET();
    const data = await res.json();
    const unmanaged = data.connections.find((c: { managed: boolean }) => !c.managed);
    expect(unmanaged).toBeDefined();
    expect(unmanaged.password).toBe("mysql-pass");

    process.env.SEED_CONFIG_PATH = origPath;
    delete process.env.TEST_PG_PASSWORD;
    delete process.env.TEST_ANALYTICS_PASSWORD;
    delete process.env.TEST_PG_URI;
    delete process.env.TEST_REPLICA_PASSWORD;
    resetCache();
  });

  it("returns no pending seeds when nothing is seeding", async () => {
    const res = await GET();
    const data = await res.json();
    expect(data.pendingSeeds).toEqual([]);
  });

  // A `${vault:...}` reference stays unresolved on this path — listing reads no secret —
  // so for a `managed: false` connection the reference string, not a secret, is what
  // reaches the browser. Pinned here rather than in a new file so this suite keeps its
  // single `@/lib/auth` stub (D85).
  it("hands a ${vault:...} reference to an editable connection", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "vault-config.yaml");
    process.env.VAULT_FIXTURE_ENV_PASSWORD = "env-secret";
    resetCache();

    const res = await GET();
    expect(res.status).toBe(200);
    const data = await res.json();
    const editable = data.connections.find((c: { seedId: string }) => c.seedId === "vault-analytics");
    const locked = data.connections.find((c: { seedId: string }) => c.seedId === "vault-postgres");

    expect(editable.password).toBe("${vault:secret/data/prod/analytics#password}");
    expect(locked.password).toBeUndefined();
    expect(JSON.stringify(data)).not.toContain("vault-secret");

    process.env.SEED_CONFIG_PATH = origPath;
    delete process.env.VAULT_FIXTURE_ENV_PASSWORD;
    resetCache();
  });

  // An editable seed is copied into the browser to be edited, so the web keeps its credentials. A native client on the
  // bearer channel edits no connection and holds no database credential, so it gets none (docs/OIDC.md).
  describe("control 1.11: an editable seed with its credentials", () => {
    const CANARY = "CANARY-EDITABLE-SEED-PASSWORD";
    let dir: string;
    let origPath: string | undefined;

    beforeEach(() => {
      origPath = process.env.SEED_CONFIG_PATH;
      dir = mkdtempSync(path.join(tmpdir(), "libredb-seed-editable-"));
      const file = path.join(dir, "seed-connections.json");
      writeFileSync(
        file,
        JSON.stringify({
          version: "1",
          connections: [
            {
              id: "editable",
              name: "Editable",
              type: "postgres",
              host: "db.example.internal",
              port: 5432,
              database: "app",
              user: "app",
              password: CANARY,
              roles: ["*"],
              managed: false,
            },
          ],
        }),
      );
      process.env.SEED_CONFIG_PATH = file;
      resetCache();
    });

    afterEach(() => {
      process.env.SEED_CONFIG_PATH = origPath;
      resetCache();
      rmSync(dir, { recursive: true, force: true });
    });

    it("reach a cookie session, which edits it", async () => {
      const data = await (await GET()).json();

      expect(data.connections.find((c: { seedId: string }) => c.seedId === "editable").password).toBe(CANARY);
    });

    it("never reach a bearer session", async () => {
      (getSession as ReturnType<typeof mock>).mockImplementation(() => ({
        role: "user",
        username: "ada@example.test",
        channel: "bearer",
      }));

      const res = await GET();
      expect(res.status).toBe(200);
      const data = await res.json();

      const editable = data.connections.find((c: { seedId: string }) => c.seedId === "editable");
      expect(editable).toMatchObject({ seedId: "editable", managed: false, user: "app" });
      expect("password" in editable).toBe(false);
      expect(JSON.stringify(data)).not.toContain(CANARY);
    });
  });

  it("pendingSeeds lists both samples while they copy", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-pending-samples-"));
    // Two bundled packages' declared samples, in the planted order.
    const planted = plantDeclaredSample(path.join(dir, "artifact"));
    const second = plantSecondDeclaredSample(path.join(dir, "second-artifact"));
    process.env[PLANTED_SAMPLE_PATH] = path.join(dir, PLANTED_SAMPLE_FILE);
    process.env[SECOND_SAMPLE_PATH] = path.join(dir, SECOND_SAMPLE_FILE);
    try {
      await seedSamples({ declared: [planted.declared, second.declared], refused: new Map() }, PLANTED_FIRST_ORDER);
      setSampleSeedState(PLANTED_SAMPLE_SEED_ID, { phase: "seeding" });
      setSampleSeedState(SECOND_SAMPLE_SEED_ID, { phase: "seeding" });
      const res = await GET();
      const data = await res.json();
      expect(data.pendingSeeds).toEqual([PLANTED_SAMPLE_SEED_ID, SECOND_SAMPLE_SEED_ID]);
      expect(data.unavailableSamples).toEqual([]);
    } finally {
      resetSampleSeedStates();
      delete process.env[PLANTED_SAMPLE_PATH];
      delete process.env[SECOND_SAMPLE_PATH];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answers unavailableSamples for the session's roles", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-unavailable-samples-"));
    // Two bundled packages' declared samples: the first offered to administrators only, the second to every role.
    const planted = plantDeclaredSample(path.join(dir, "artifact"));
    const second = plantSecondDeclaredSample(path.join(dir, "second-artifact"));
    process.env[PLANTED_SAMPLE_PATH] = path.join(dir, PLANTED_SAMPLE_FILE);
    process.env[SECOND_SAMPLE_PATH] = path.join(dir, SECOND_SAMPLE_FILE);
    // Artifacts without their asset: both copies fail as asset-missing.
    rmSync(path.join(planted.declared.artifact, "sample", "data.db"));
    rmSync(path.join(second.declared.artifact, "sample", "data.db"));
    const sentence = unavailableSentence("asset-missing");
    try {
      await seedSamples({ declared: [planted.declared, second.declared], refused: new Map() }, PLANTED_FIRST_ORDER);
      const admin = await (await GET()).json();
      expect(admin.unavailableSamples).toEqual([
        { seedId: PLANTED_SAMPLE_SEED_ID, name: PLANTED_SAMPLE_NAME, reason: "asset-missing", sentence },
        { seedId: SECOND_SAMPLE_SEED_ID, name: SECOND_SAMPLE_NAME, reason: "asset-missing", sentence },
      ]);
      expect(admin.connections.map((c: { seedId: string }) => c.seedId)).not.toContain(PLANTED_SAMPLE_SEED_ID);

      (getSession as ReturnType<typeof mock>).mockImplementation(() => ({ role: "user", username: "user@test.com" }));
      const user = await (await GET()).json();
      expect(user.unavailableSamples.map((s: { seedId: string }) => s.seedId)).toEqual([SECOND_SAMPLE_SEED_ID]);
    } finally {
      resetSampleSeedStates();
      delete process.env[PLANTED_SAMPLE_PATH];
      delete process.env[SECOND_SAMPLE_PATH];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a sample whose path cannot be checked never fails the listing: the operator's connections still answer for every role", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "libredb-unreadable-sample-"));
    const blocker = path.join(dir, "a-regular-file");
    writeFileSync(blocker, "");
    const planted = plantDeclaredSample(path.join(dir, "artifact"));
    process.env[PLANTED_SAMPLE_PATH] = path.join(blocker, PLANTED_SAMPLE_FILE);
    try {
      await seedSamples(planted.packages, PLANTED_FIRST_ORDER);
      const admin = await GET();
      expect(admin.status).toBe(200);
      const adminData = await admin.json();
      expect(adminData.connections.map((c: { seedId: string }) => c.seedId)).toContain("everyone");
      expect(adminData.unavailableSamples.map((s: { reason: string }) => s.reason)).toEqual([UNCHECKABLE_PATH_REASON]);

      (getSession as ReturnType<typeof mock>).mockImplementation(() => ({ role: "user", username: "user@test.com" }));
      const user = await GET();
      expect(user.status).toBe(200);
      const userData = await user.json();
      expect(userData.connections.map((c: { seedId: string }) => c.seedId)).toContain("everyone");
      expect(userData.unavailableSamples).toEqual([]);
    } finally {
      resetSampleSeedStates();
      delete process.env[PLANTED_SAMPLE_PATH];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns 500 when config is invalid", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = path.join(
      path.resolve(__dirname, "../../fixtures/seed-connections"),
      "invalid-config.yaml",
    );
    resetCache();

    const res = await GET();
    expect(res.status).toBe(500);

    process.env.SEED_CONFIG_PATH = origPath;
    resetCache();
  });

  // B37. A 500 alone tells the browser only that this request failed, and a browser
  // that cannot tell "the server serves no seeds" from "the server could not read its
  // seed list" ends up saying the first about connections this application seeds
  // itself. So the failure NAMES itself: the seed configuration is what could not be
  // read, and that is the sentence a user is owed.
  it("names the seed configuration as the thing that failed, not just the request", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = path.join(
      path.resolve(__dirname, "../../fixtures/seed-connections"),
      "invalid-config.yaml",
    );
    resetCache();

    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Failed to load managed connections",
      reason: SEED_CONFIG_UNREADABLE_REASON,
    });

    process.env.SEED_CONFIG_PATH = origPath;
    resetCache();
  });

  // The other half of the same claim: a failure that is NOT the seed configuration must
  // not be reported as one. Without this arm the reason would be a synonym for 500 and
  // the rail would blame a config file for a broken session cookie.
  it("does not blame the seed configuration for a failure somewhere else", async () => {
    (getSession as ReturnType<typeof mock>).mockImplementation(() => {
      throw new Error("session store unreachable");
    });

    const res = await GET();
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; reason?: string };
    expect(body.error).toBe("Failed to load managed connections");
    expect(body.reason).toBeUndefined();
  });

  it("strips the literal marker from operator entries in literal mode and keeps the response shape", async () => {
    process.env.SEED_LITERAL_VALUES = "true";
    resetCache();
    try {
      const res = await GET();
      expect(res.status).toBe(200);
      const data = await res.json();

      expect(Object.keys(data).sort()).toEqual(["cacheHint", "connections", "pendingSeeds", "unavailableSamples"]);
      expect(data.connections.map((c: { seedId: string }) => c.seedId)).toEqual([
        "admin-only",
        "everyone",
        "admin-and-user",
      ]);
      expect(data.connections.filter((c: object) => "literal" in c)).toEqual([]);
    } finally {
      delete process.env.SEED_LITERAL_VALUES;
      resetCache();
    }
  });

  // Discovered connections (CapRover auto-connect spec 9.5 and 10): every role can read this route, so the
  // discovered list reaches admins only, without a password, and the server-side literal marker never leaves.
  describe("with discovered connections", () => {
    const CANARY = "CANARY-DISCOVERED-PASSWORD";
    let discovery: DiscoveryExportFixture;

    beforeEach(() => {
      discovery = writeDiscoveryExport([postgresService("pg", CANARY)]);
      process.env.SEED_DISCOVERY_PATH = discovery.path;
      resetCache();
      resetDiscoveryCache();
    });

    afterEach(() => {
      delete process.env.SEED_DISCOVERY_PATH;
      resetCache();
      resetDiscoveryCache();
      discovery.remove();
    });

    it("hands an admin the discovered connection without its password and without the literal marker", async () => {
      const res = await GET();
      expect(res.status).toBe(200);
      const data = await res.json();
      const entry = data.connections.find((c: { seedId: string }) => c.seedId === "caprover-pg");

      expect(entry).toMatchObject({
        id: "seed:caprover-pg",
        type: "postgres",
        host: "srv-captain--pg",
        port: 5432,
        user: "postgres",
        database: "appdb",
        group: "CapRover",
        managed: true,
        roles: ["admin"],
      });
      expect("password" in entry).toBe(false);
      expect("literal" in entry).toBe(false);
      expect(data.connections.filter((c: object) => "literal" in c)).toEqual([]);
      expect(JSON.stringify(data)).not.toContain(CANARY);
    });

    it("hands a standard user none of the discovered connections", async () => {
      (getSession as ReturnType<typeof mock>).mockImplementation(() => ({ role: "user", username: "user@test.com" }));

      const res = await GET();
      expect(res.status).toBe(200);
      const data = await res.json();
      const ids: string[] = data.connections.map((c: { seedId: string }) => c.seedId);

      expect(ids).toContain("everyone");
      expect(ids.filter((id) => id.startsWith("caprover-"))).toEqual([]);
      expect(JSON.stringify(data)).not.toContain(CANARY);
    });

    it("keeps the response shape: connections, cacheHint, pendingSeeds and unavailableSamples, nothing else", async () => {
      const res = await GET();
      const data = await res.json();
      expect(Object.keys(data).sort()).toEqual(["cacheHint", "connections", "pendingSeeds", "unavailableSamples"]);
      expect(data.cacheHint).toBe(60000);
      expect(data.pendingSeeds).toEqual([]);
    });
  });

  // SEED_LITERAL_VALUES through the real list: every file seed is marked, and the route still answers
  // its usual shape. The marker is removed, a managed seed keeps its password on the server, and an
  // editable seed is handed its `${NAME}` value as written, never the variable's value.
  it("lists a literal seed file without the marker, and an editable ${NAME} value as written", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "vault-config.yaml");
    process.env.VAULT_FIXTURE_ENV_PASSWORD = "env-secret";
    process.env.SEED_LITERAL_VALUES = "true";
    resetCache();

    try {
      const res = await GET();
      expect(res.status).toBe(200);
      const data = await res.json();
      const locked = data.connections.find((c: { seedId: string }) => c.seedId === "vault-postgres");
      const fromEnv = data.connections.find((c: { seedId: string }) => c.seedId === "env-postgres");

      expect("password" in locked).toBe(false);
      expect(fromEnv.password).toBe("${VAULT_FIXTURE_ENV_PASSWORD}");
      expect(data.connections.filter((c: object) => "literal" in c)).toEqual([]);
      expect(JSON.stringify(data)).not.toContain("env-secret");
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      delete process.env.VAULT_FIXTURE_ENV_PASSWORD;
      delete process.env.SEED_LITERAL_VALUES;
      resetCache();
    }
  });
});

/*
  A seed entry whose type names no provider this Studio has (FND-1) refuses only itself: the file's other entries are
  listed as before, and the entry is listed after them as a managed connection of the type it names, with only the
  fields Studio reads from it, for the roles it names. The browser reads its availability from the type.
*/
describe("a seed entry whose type names no provider (FND-1)", () => {
  const origPath = process.env.SEED_CONFIG_PATH;
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "libredb-seed-unknown-type-"));
    (getSession as ReturnType<typeof mock>).mockImplementation(() => ({ role: "admin", username: "admin@test.com" }));
  });

  afterEach(() => {
    process.env.SEED_CONFIG_PATH = origPath;
    resetCache();
    rmSync(dir, { recursive: true, force: true });
  });

  function writeSeed(connections: object[]): void {
    const file = path.join(dir, "seed-connections.json");
    writeFileSync(file, JSON.stringify({ version: "1", connections }));
    process.env.SEED_CONFIG_PATH = file;
    resetCache();
  }

  const acme = {
    id: "acme",
    name: "Acme Store",
    type: "acmefoo",
    host: "acme.example",
    password: "CANARY-7f3a",
    roles: ["*"],
    mcp: true,
  };
  const pg = { id: "pg", name: "PG", type: "postgres", host: "pg.internal", roles: ["*"] };

  it("lists a seed entry whose type names no provider as an unavailable managed connection, with only the fields Studio reads, beside the file's other entries", async () => {
    writeSeed([acme, pg]);

    const res = await GET();

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("CANARY");
    expect(text).not.toContain("acme.example");
    const data = JSON.parse(text);
    expect(data.connections.map((conn: { id: string }) => conn.id)).toEqual(["seed:pg", "seed:acme"]);
    expect(data.connections[1]).toEqual({
      id: "seed:acme",
      name: "Acme Store",
      type: "acmefoo",
      managed: true,
      roles: ["*"],
      seedId: "acme",
      createdAt: expect.any(String),
      mcp: true,
    });
  });

  it("lists it managed when the file says managed: false", async () => {
    writeSeed([{ ...acme, managed: false }, pg]);

    const data = await (await GET()).json();

    expect(data.connections.find((conn: { id: string }) => conn.id === "seed:acme")?.managed).toBe(true);
  });

  it("lists it only for the roles it names", async () => {
    writeSeed([{ ...acme, roles: ["admin"] }, pg]);
    (getSession as ReturnType<typeof mock>).mockImplementation(() => ({ role: "user", username: "user@test.com" }));

    const data = await (await GET()).json();

    expect(data.connections.map((conn: { id: string }) => conn.id)).toEqual(["seed:pg"]);
  });

  it.each([
    ["missing", undefined],
    ["not text", 5],
  ])("still fails the whole file for a type that is %s", async (_label, type) => {
    writeSeed([{ ...acme, type }, pg]);

    const res = await GET();

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: "Failed to load managed connections",
      reason: SEED_CONFIG_UNREADABLE_REASON,
    });
  });
});

/*
  Governance mode (docs/GOVERNANCE.md): the list is the session's grants in the governance snapshot, for its identity
  provider subject and whatever its role, each record carrying the credential of its grant level on the server only.
  The browser gets no credential and neither server-only marker, and asks again every 10 seconds, so a grant made or
  revoked reaches the list quickly. While the snapshot cannot be served the route answers 503, never an empty list a
  browser would read as "nothing granted".
*/
describe("control 0.8: GET /api/connections/managed under governance", () => {
  const T = Date.parse("2026-10-15T08:00:00.000Z");
  const TLS_KEY = "CANARY-GOVERNED-TLS-CLIENT-KEY";
  const URI = "postgresql://writer:CANARY-GOVERNED-URI-PASSWORD@orders.db.example.internal/orders";
  const ORDERS = admittedConnection("orders", {
    name: "Orders",
    write: true,
    extra: {
      connectionString: URI,
      ssl: { mode: "verify-full", caCert: "CA-PEM", clientCert: "CERT-PEM", clientKey: TLS_KEY },
    },
  });
  const BILLING = admittedConnection("billing", { name: "Billing" });
  const CRM = admittedConnection("crm", { name: "CRM" });
  const SESSION = { role: "admin", username: "admin@test.com", idpSubject: "admin-subject" };

  beforeEach(() => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    setSystemTime(new Date(T));
    resetGovernanceState();
    (getSession as ReturnType<typeof mock>).mockImplementation(() => SESSION);
  });

  afterEach(() => {
    delete process.env.GOVERNANCE_SOURCE;
    setSystemTime();
    resetGovernanceState();
  });

  it("governance lists only the subject's grants with their access, no secret, literal or grantLevel field and cacheHint 10000", async () => {
    process.env.SEED_CACHE_TTL_MS = "60000";
    recordGovernanceSnapshot(
      grantedSnapshot(
        [ORDERS, BILLING, CRM],
        [
          { subject: SESSION.idpSubject, connection: ORDERS, level: "write" },
          { subject: SESSION.idpSubject, connection: BILLING, level: "read" },
          { subject: "another-subject", connection: CRM, level: "write" },
        ],
      ),
    );

    try {
      const res = await GET();
      expect(res.status).toBe(200);
      const data = await res.json();

      expect(Object.keys(data).sort()).toEqual(["cacheHint", "connections", "pendingSeeds", "unavailableSamples"]);
      expect(data.cacheHint).toBe(10000);
      expect(data.pendingSeeds).toEqual([]);
      // By name, the admin's own two and not the connection granted to another subject.
      expect(data.connections.map((c: { id: string }) => c.id)).toEqual(["seed:billing", "seed:orders"]);
      expect(data.connections[1]).toEqual({
        id: "seed:orders",
        seedId: "orders",
        name: "Orders",
        type: "postgres",
        host: "orders.db.example.internal",
        port: 5432,
        database: "orders",
        environment: "production",
        user: WRITE_CREDENTIAL.user,
        ssl: { mode: "verify-full", caCert: "CA-PEM", clientCert: "CERT-PEM" },
        queryTimeout: 60000,
        managed: true,
        roles: ["*"],
        createdAt: "2026-10-15T08:00:00.000Z",
        access: "write",
      });
      expect(data.connections[0].access).toBe("read");
      for (const connection of data.connections) {
        for (const field of ["password", "connectionString", "literal", "grantLevel"]) {
          expect(field in connection).toBe(false);
        }
      }
      const body = JSON.stringify(data);
      for (const canary of [TLS_KEY, "CANARY-GOVERNED-URI-PASSWORD", WRITE_CREDENTIAL.password, "crm"]) {
        expect(body).not.toContain(canary);
      }
    } finally {
      delete process.env.SEED_CACHE_TTL_MS;
    }
  });

  it("governance answers 503 GOVERNANCE_UNAVAILABLE while the snapshot is unavailable", async () => {
    // Older than GOVERNANCE_MAX_STALENESS_MS, 120000 by default.
    recordGovernanceSnapshot(
      grantedSnapshot([BILLING], [{ subject: SESSION.idpSubject, connection: BILLING, level: "read" }], T - 120_000),
    );

    const res = await GET();

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "Connection access is unavailable while this server cannot read its governance source",
      code: "GOVERNANCE_UNAVAILABLE",
    });
  });

  it("governance answers 503 before the first load as well", async () => {
    const res = await GET();

    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("GOVERNANCE_UNAVAILABLE");
  });

  it("governance lists nothing for a session without an identity provider subject, whatever its role", async () => {
    recordGovernanceSnapshot(
      grantedSnapshot([BILLING], [{ subject: SESSION.idpSubject, connection: BILLING, level: "read" }]),
    );
    (getSession as ReturnType<typeof mock>).mockImplementation(() => ({ role: "admin", username: "admin@test.com" }));

    const res = await GET();

    expect(res.status).toBe(200);
    expect((await res.json()).connections).toEqual([]);
  });

  // Under governance no seed configuration is read, so no failure here may be reported as one (B37).
  it("governance does not blame the seed configuration for a broken snapshot", async () => {
    // A write grant on a connection without a write credential: only a broken snapshot holds one.
    recordGovernanceSnapshot(
      grantedSnapshot([BILLING], [{ subject: SESSION.idpSubject, connection: BILLING, level: "write" }]),
    );

    const res = await GET();

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to load managed connections" });
  });
});
