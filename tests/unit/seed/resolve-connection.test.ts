import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "path";
import { type DatabaseConnection, LITERAL_SEED_FILE } from "@/lib/types";
import type { ManagedConnection } from "@/lib/seed/types";
import { postgresService, writeDiscoveryExport, type DiscoveryExportFixture } from "../../helpers/discovery-fixture";
import { randomUUID } from "node:crypto";
import { withEgressFlag } from "../../helpers/egress-flag";
import { PACKAGE_STAND_IN } from "../../helpers/fake-package-provider";
import { admittedFor, admittedManifest, packageRow, withOperatorOnlyFields } from "../../helpers/package-catalog";
import {
  admittedConnection,
  grantedSnapshot,
  READ_CREDENTIAL,
  WRITE_CREDENTIAL,
} from "../../helpers/governance/granted-snapshot";

const FIXTURES = path.resolve(__dirname, "../../fixtures/seed-connections");
process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "multi-role-config.yaml");
process.env.ADMIN_PG_PASS = "admin-secret";
process.env.USER_ANALYTICS_PASS = "user-secret";
process.env.SHARED_PG_PASS = "shared-secret";
process.env.BOTH_PG_PASS = "both-secret";

import * as seedIndex from "@/lib/seed";
import { getManagedConnections, resetCache } from "@/lib/seed";
import { type ConnectionBody, resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import type { Principal } from "@/lib/governance/visible";
import { packageOpenContext } from "@/lib/provider-host/open-context";
import { UnknownProviderError } from "@/lib/db/errors";
import { ABSENT_TYPE_SENTENCE, MALFORMED_TYPE_SENTENCE, unknownTypeSentence } from "@/lib/db/type-id-sentences";
import { resetDiscoveryCache } from "@/lib/seed/discovery-loader";
import * as vaultClient from "@/lib/seed/vault-client";
import { logger } from "@/lib/logger";
import { resetLiteralModeNotices, resetPlaintextWarnings } from "@/lib/seed/credential-resolver";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { recordGovernanceFailure, recordGovernanceSnapshot, resetGovernanceState } from "@/lib/governance/state";
import {
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
  servedEngineRecord,
} from "@/lib/db/server-catalog";
import {
  servingCommittedPackagesBeside,
  servingCommittedPackagesWithFunctions,
  withCatalogInPlaceOf,
} from "../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
// A discovered service is connected by its provider package's discovery function, so the package serves its functions.
const SERVED = await servingCommittedPackagesWithFunctions("provider-postgres");
beforeAll(() => installServerCatalog(SERVED));
afterAll(forgetServerCatalog);

/** Runs `read` with `catalog` installed in place of this file's PostgreSQL catalog, which is installed again after. */
const inPlaceOfFileCatalog = <T>(catalog: ServerCatalog, read: () => T | Promise<T>): Promise<T> =>
  withCatalogInPlaceOf(() => SERVED, catalog, read);

/** Whether the open of the connection `body` names refuses private hosts while DB_HTTP_BLOCK_PRIVATE_HOSTS is on. */
const privateHostsBlocked = (body: ConnectionBody, session: Principal): Promise<boolean> =>
  withEgressFlag("true", async () => {
    const { connection, engine } = await resolveServedConnection(body, session);
    const { signal } = new AbortController();
    const context = packageOpenContext({ connection, engine, execution: {}, deadline: Date.now() + 1000, signal });
    return context.egress.blocksPrivateHosts;
  });

describe("control 3.39, 3.48: resolve-connection", () => {
  beforeEach(() => {
    resetCache();
  });

  it("returns connection object as-is when no connectionId", async () => {
    const conn: DatabaseConnection = {
      id: "user-conn",
      name: "User DB",
      type: "postgres",
      host: "localhost",
      createdAt: new Date(),
    };
    const { connection: result } = await resolveServedConnection(
      { connection: conn },
      { role: "user", username: "test" },
    );
    expect(result.id).toBe("user-conn");
  });

  it("strips a client's managed claim from an inline connection", async () => {
    const conn = {
      id: "user-pg",
      name: "User PG",
      type: "postgres",
      host: "localhost",
      database: "p",
      managed: true,
      createdAt: new Date(),
    } as DatabaseConnection;
    const { connection: result } = await resolveServedConnection(
      { connection: conn },
      { role: "user", username: "test" },
    );
    expect(result.managed).toBe(false);
    expect(result.database).toBe("p");
  });

  /*
   * The `seed:` namespace belongs to the operator's config, and an inline `connection` used to
   * be handed back verbatim, id included (GHSA-3wh2-8x78-jfw4 root cause 2). So a `user` account
   * could post a connection object CLAIMING `seed:admin-only` and skip the role filter that the
   * `connectionId` path applies two tests above. The provider cache then keyed on that claimed id
   * and handed back the admin's live pool; that half is closed in `src/lib/db/provider-cache-key.ts`,
   * and this is the other half - the claim itself is refused, so the namespace stays the
   * operator's and an audit line saying `seed:admin-only` means it really was.
   */
  it("refuses an inline connection that claims a seed id the role may not reach", async () => {
    const forged: DatabaseConnection = {
      id: "seed:admin-only",
      name: "Not really the admin's",
      type: "postgres",
      host: "attacker.example.com",
      password: "guess",
      createdAt: new Date(),
    };

    await expect(
      resolveServedConnection({ connection: forged }, { role: "user", username: "test" }),
    ).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  /*
   * Two namespaces name a connection by id: the operator's `seed:` and a user's own stored `own:` (#3632). Any other id
   * names nothing the server can read, so it is malformed, whatever its spelling.
   */
  it.each([["user-conn"], ["OWN:c1"], ["own"], ["Seed:x"]])("refuses a connectionId of %p", async (connectionId) => {
    await expect(resolveServedConnection({ connectionId }, { role: "user", username: "test" })).rejects.toMatchObject({
      message: "Invalid connection ID format",
      statusCode: 400,
    });
  });

  /*
   * An empty `connectionId` is falsy but not nullish, so `connectionId ?? claimedSeedId` once kept
   * it and dropped the claim: the inline record then came back verbatim, its `seed:` id included,
   * and the namespace check above never ran. A present id must be a non-empty string.
   */
  it.each([[""], [0], [false], [{}]])(
    "refuses a connectionId of %p next to an inline seed claim",
    async (connectionId) => {
      const forged: DatabaseConnection = {
        id: "seed:admin-only",
        name: "Not really the admin's",
        type: "postgres",
        host: "attacker.example.com",
        password: "guess",
        createdAt: new Date(),
      };

      await expect(
        resolveServedConnection(
          { connection: forged, connectionId: connectionId as unknown as string },
          { role: "user", username: "test" },
        ),
      ).rejects.toMatchObject({ statusCode: 400 });
    },
  );

  /*
   * A present `connection.id` that is not a string threw the runtime's own TypeError from the seed
   * namespace check, and every route that resolves a connection answered 500 quoting it.
   */
  it.each([[5], [["seed:x"]], [{}]])("refuses an inline connection whose id is %p", async (id) => {
    const inline = {
      id,
      name: "Not a string id",
      type: "postgres",
      host: "db.example.com",
      createdAt: new Date(),
    } as unknown as DatabaseConnection;

    await expect(
      resolveServedConnection({ connection: inline }, { role: "user", username: "test" }),
    ).rejects.toMatchObject({
      name: "SeedConnectionError",
      message: "Invalid connection ID format",
      statusCode: 400,
    });
  });

  /*
   * An inline record whose id is null claims no namespace: it reaches the inline path as before the `own:` claim, where
   * a route refuses the missing id itself (#1539), rather than throwing the runtime's own TypeError from the claim check.
   */
  it("resolves an inline connection whose id is null on the inline path", async () => {
    const inline = {
      id: null,
      name: "Null id",
      type: "postgres",
      host: "db.example.com",
      createdAt: new Date(),
    } as unknown as DatabaseConnection;

    const { connection } = await resolveServedConnection({ connection: inline }, { role: "user", username: "test" });
    expect(connection.id).toBeNull();
    expect([connection.host, connection.managed]).toEqual(["db.example.com", false]);
  });

  /*
   * An inline record whose `type` is missing or empty names no provider, one whose `type` is present and not text is
   * not a type id, and one whose `type` is a string that is not exactly a type id names none either (FND-1): each is
   * refused by naming the type, with the one refusal the factory raises, before any route reads a per-engine table or builds a provider.
   */
  it.each([
    ["no type", {}, { reason: "absent", message: ABSENT_TYPE_SENTENCE }],
    ["an empty type", { type: "" }, { reason: "absent", message: ABSENT_TYPE_SENTENCE }],
    ["a type that is a number", { type: 5 }, { reason: "malformed", message: MALFORMED_TYPE_SENTENCE }],
    ["a type that is null", { type: null }, { reason: "absent", message: ABSENT_TYPE_SENTENCE }],
    [
      "a type that is an object",
      { type: { id: "postgres" } },
      { reason: "malformed", message: MALFORMED_TYPE_SENTENCE },
    ],
    ["an unknown type", { type: "acmefoo" }, { reason: "unknown", message: unknownTypeSentence("acmefoo") }],
    [
      "a case variant of a type id",
      { type: "Postgres" },
      { reason: "unknown", message: unknownTypeSentence("Postgres") },
    ],
    ["a padded type id", { type: " postgres" }, { reason: "unknown", message: unknownTypeSentence(" postgres") }],
    ["a prototype key", { type: "constructor" }, { reason: "unknown", message: unknownTypeSentence("constructor") }],
  ])("refuses an inline connection with %s by naming its type", async (_label, fields, expected) => {
    const inline = {
      id: "user-conn",
      name: "User DB",
      host: "db.example.com",
      createdAt: new Date(),
      ...fields,
    } as unknown as DatabaseConnection;

    const refused = resolveServedConnection({ connection: inline }, { role: "user", username: "test" });
    await expect(refused).rejects.toBeInstanceOf(UnknownProviderError);
    await expect(refused).rejects.toMatchObject({ ...expected, code: "PROVIDER_UNKNOWN" });
  });

  /*
   * One whose `name` is present and not a string, `null` included, names no connection a person could type. The
   * factory logs it with a string method, so a route that handed such a record on answered 500 with the runtime's
   * TypeError, or built a provider under an empty name for a `null` one. Refused here, before any route reaches the
   * factory.
   */
  it.each([
    ["a name that is a number", { type: "postgres", name: 5 }],
    ["a name that is null", { type: "postgres", name: null }],
    ["a name that is an object", { type: "postgres", name: { first: "orders" } }],
  ] as ReadonlyArray<readonly [string, Record<string, unknown>]>)(
    "refuses an inline connection with %s",
    async (_label, fields) => {
      const inline = {
        id: "user-conn",
        name: "User DB",
        host: "db.example.com",
        createdAt: new Date(),
        ...fields,
      } as unknown as DatabaseConnection;

      await expect(
        resolveServedConnection({ connection: inline }, { role: "user", username: "test" }),
      ).rejects.toMatchObject({
        name: "SeedConnectionError",
        message: "Valid connection configuration is required",
        statusCode: 400,
      });
    },
  );

  // A connection that is not an object names no type either.
  it.each([["postgres"], [5], [true], [[{ type: "postgres" }]]])(
    "refuses an inline connection that is %p",
    async (connection) => {
      await expect(
        resolveServedConnection(
          { connection: connection as unknown as DatabaseConnection },
          { role: "user", username: "test" },
        ),
      ).rejects.toMatchObject({
        name: "SeedConnectionError",
        message: "Valid connection configuration is required",
        statusCode: 400,
      });
    },
  );

  it("resolves an inline connection that names no name, as a connection without one", async () => {
    const inline = { id: "user-conn", type: "postgres", host: "db.example.com" } as unknown as DatabaseConnection;

    const { connection: result } = await resolveServedConnection(
      { connection: inline },
      { role: "user", username: "test" },
    );

    expect(result as unknown).toEqual({ id: "user-conn", type: "postgres", host: "db.example.com", managed: false });
  });

  it("resolves a seed id claim from the file, whatever type and name the caller's copy carries", async () => {
    const claimed = { id: "seed:everyone", type: 5, name: null } as unknown as DatabaseConnection;

    const { connection: result } = await resolveServedConnection(
      { connection: claimed },
      { role: "user", username: "test" },
    );

    expect(result.id).toBe("seed:everyone");
    expect(result.type).toBe("postgres");
    expect(result.name).toBe("Everyone DB");
    expect(result.password).toBe("shared-secret");
  });

  it("resolves an inline connection that claims a seed id the role may reach", async () => {
    const claimed: DatabaseConnection = {
      id: "seed:everyone",
      name: "Claimed",
      type: "postgres",
      host: "attacker.example.com",
      password: "guess",
      createdAt: new Date(),
    };

    // Resolved from the seed config rather than from what was posted: the caller may reach this
    // one, but the operator's record is what it means, not the caller's copy of it.
    const { connection: result } = await resolveServedConnection(
      { connection: claimed },
      { role: "user", username: "test" },
    );
    expect(result.host).not.toBe("attacker.example.com");
    expect(result.password).toBe("shared-secret");
  });

  it("refuses an inline connection that carries read roots, which only an operator's seed file declares", async () => {
    const conn = {
      id: "user-plant",
      name: "User Plant",
      type: PACKAGE_STAND_IN.type,
      host: "plant.ornek.net",
      agentReadRoots: [`root-${randomUUID()}`],
      createdAt: new Date(),
    } as DatabaseConnection;
    const refused = resolveServedConnection({ connection: conn }, { role: "admin", username: "test" });
    await expect(refused).rejects.toBeInstanceOf(SeedConnectionError);
    await expect(refused).rejects.toMatchObject({
      statusCode: 400,
      message:
        "agentReadRoots is set only on a seed connection, by the operator's seed file: a connection a browser or a client supplies cannot declare what agent mode and MCP read. Remove agentReadRoots from this connection.",
    });
  });

  // The read roots refusal names the one field to remove, so it is answered before the record's type and name are read.
  it("refuses read roots before a missing type, in the read roots sentence", async () => {
    const conn = {
      id: "user-plant",
      name: "User Plant",
      host: "plant.ornek.net",
      agentReadRoots: [`root-${randomUUID()}`],
      createdAt: new Date(),
    } as unknown as DatabaseConnection;
    await expect(
      resolveServedConnection({ connection: conn }, { role: "admin", username: "test" }),
    ).rejects.toMatchObject({
      name: "SeedConnectionError",
      statusCode: 400,
      message:
        "agentReadRoots is set only on a seed connection, by the operator's seed file: a connection a browser or a client supplies cannot declare what agent mode and MCP read. Remove agentReadRoots from this connection.",
    });
  });

  it("resolves a seed id claim from the file, discarding read roots the caller's copy carries", async () => {
    const claimed = {
      id: "seed:everyone",
      name: "Claimed",
      type: "postgres",
      host: "db.ornek.net",
      agentReadRoots: ["nsu=urn:plant;s=Line1"],
      createdAt: new Date(),
    } as DatabaseConnection;
    const { connection: result } = await resolveServedConnection(
      { connection: claimed },
      { role: "user", username: "test" },
    );
    expect(result.id).toBe("seed:everyone");
    expect(result.agentReadRoots).toBeUndefined();
  });

  /**
   * A planted package engine declares three fields for itself with no dialog, set only by the operator's seed file, so
   * an inline connection of that engine that sets one is refused by name with core's one sentence; `null` and an empty
   * string are set too. A connection of another engine, the stand-in's, is not refused for it: no provider of that
   * engine is handed the name.
   */
  const OPERATOR_ONLY_ENGINE = "acmeinlineonly";
  const OPERATOR_ONLY_FIELDS = ["acmePolicyNote", "acmeCertificatePath", "acmeKeyPath"] as const;
  const operatorOnlyCatalog = () => {
    const pkg = admittedFor(
      `${OPERATOR_ONLY_ENGINE}-pkg`,
      admittedManifest(OPERATOR_ONLY_ENGINE, withOperatorOnlyFields(OPERATOR_ONLY_FIELDS)),
    );
    const granted = OPERATOR_ONLY_FIELDS.map((field) => ({ field, class: "identity" as const }));
    // Beside PostgreSQL's package, which serves the seed file's connections (#3177), and LibreDB's, the other engine's
    // (#3182).
    return servingCommittedPackagesBeside(
      [pkg],
      [packageRow(pkg, OPERATOR_ONLY_ENGINE, { connectionFieldClasses: granted })],
      "provider-postgres",
      "provider-libredb",
    );
  };
  for (const field of OPERATOR_ONLY_FIELDS) {
    const sentence = `${field} is set only on a seed connection, by the operator's seed file: a connection a browser or a client supplies cannot set it. Remove ${field} from this connection.`;
    const written = `value-${randomUUID()}`;
    it(`refuses an inline connection that sets ${field}, a field its engine declares that only an operator's seed file sets`, async () => {
      for (const value of [written, "", null]) {
        const conn = {
          id: "user-planted",
          name: "User Planted",
          type: OPERATOR_ONLY_ENGINE,
          host: "planted.ornek.net",
          [field]: value,
          createdAt: new Date(),
        } as unknown as DatabaseConnection;
        // oxlint-disable-next-line no-await-in-loop -- each refusal is read before the next request.
        const refused = await inPlaceOfFileCatalog(operatorOnlyCatalog(), () =>
          resolveServedConnection({ connection: conn }, { role: "admin", username: "test" }).then(
            () => null,
            (error: unknown) => error,
          ),
        );
        expect(refused).toBeInstanceOf(SeedConnectionError);
        expect(refused).toMatchObject({ statusCode: 400, message: sentence });
      }
    });

    it(`an inline connection of another engine that sets ${field}, a field another engine declares, is not refused for it, and its provider is handed none`, async () => {
      const conn = {
        id: "user-stand-in",
        name: "User Stand-in",
        type: PACKAGE_STAND_IN.type,
        database: "/data/app.libredb",
        [field]: written,
        createdAt: new Date(),
      } as unknown as DatabaseConnection;
      const { connection, fields } = await inPlaceOfFileCatalog(operatorOnlyCatalog(), async () => {
        const resolved = await resolveServedConnection({ connection: conn }, { role: "admin", username: "test" });
        // A package engine's provider is handed the fields its record declares, with a dialog or without one, and no
        // other (`declaredValues` in src/lib/provider-host/open-context.ts); `providerFields` is a bundled engine's.
        const { connection: declared } = servedEngineRecord(PACKAGE_STAND_IN.type);
        return {
          connection: resolved.connection,
          fields: [...declared.fields, ...declared.operatorOnlyFields],
        };
      });
      expect(connection.type).toBe(PACKAGE_STAND_IN.type);
      expect(fields).not.toContain(field);
    });
  }

  it("a connection with no type is refused for its type, also when it sets a field some engine declares with no dialog", async () => {
    const conn = {
      id: "user-plant",
      name: "User Plant",
      host: "plant.ornek.net",
      acmeKeyPath: "/run/secrets/client.key",
      createdAt: new Date(),
    } as unknown as DatabaseConnection;
    // Settled by a plain await inside the catalog's lifetime, then asserted.
    const refused = await inPlaceOfFileCatalog(operatorOnlyCatalog(), () =>
      resolveServedConnection({ connection: conn }, { role: "admin", username: "test" }).then(
        () => null,
        (error: unknown) => error,
      ),
    );
    expect(refused).toBeInstanceOf(UnknownProviderError);
    expect(refused).toMatchObject({ reason: "absent", message: ABSENT_TYPE_SENTENCE });
  });

  it("resolves a seed id claim from the file, discarding seed-only fields the caller's copy carries", async () => {
    const claimed = {
      id: "seed:everyone",
      name: "Claimed",
      type: "postgres",
      host: "db.ornek.net",
      acmePolicyNote: `note-${randomUUID()}`,
      acmeCertificatePath: "/run/secrets/client.pem",
      acmeKeyPath: "/run/secrets/client.key",
      createdAt: new Date(),
    } as unknown as DatabaseConnection;
    const { connection: resolved } = await inPlaceOfFileCatalog(operatorOnlyCatalog(), () =>
      resolveServedConnection({ connection: claimed }, { role: "user", username: "test" }),
    );
    const result = resolved as unknown as Readonly<Record<string, unknown>>;
    expect(result.id).toBe("seed:everyone");
    expect([result.acmePolicyNote, result.acmeCertificatePath, result.acmeKeyPath]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("resolves seed connection by connectionId", async () => {
    const { connection: result } = await resolveServedConnection(
      { connectionId: "seed:everyone" },
      { role: "user", username: "test" },
    );
    expect(result.id).toBe("seed:everyone");
    expect(result.password).toBe("shared-secret");
  });

  it("throws 403 when role does not have access", async () => {
    try {
      await resolveServedConnection({ connectionId: "seed:admin-only" }, { role: "user", username: "test" });
      expect(true).toBe(false);
    } catch (err) {
      expect(err).toBeInstanceOf(SeedConnectionError);
      expect((err as SeedConnectionError).statusCode).toBe(403);
    }
  });

  it("throws 404 when seed connection does not exist", async () => {
    try {
      await resolveServedConnection({ connectionId: "seed:nonexistent" }, { role: "admin", username: "test" });
      expect(true).toBe(false);
    } catch (err) {
      expect(err).toBeInstanceOf(SeedConnectionError);
      expect((err as SeedConnectionError).statusCode).toBe(404);
    }
  });

  it("admin can access admin-only connections", async () => {
    const { connection: result } = await resolveServedConnection(
      { connectionId: "seed:admin-only" },
      { role: "admin", username: "test" },
    );
    expect(result.password).toBe("admin-secret");
  });

  // What a `seed:` route answers when the seed file itself is broken is this error's message, and
  // any signed-in caller can ask: the role filter runs only after the file parses.
  it("does not hand a caller the seed file's text when the file fails to parse", async () => {
    const origPath = process.env.SEED_CONFIG_PATH;
    process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "malformed-secret-config.yaml");
    resetCache();

    try {
      const error = (await resolveServedConnection(
        { connectionId: "seed:broken-secret" },
        { role: "user", username: "test" },
      ).catch((thrown: unknown) => thrown)) as Error;
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toContain("Failed to parse seed config");
      expect(error.message).not.toContain("CanaryPlaintextPassword");
    } finally {
      process.env.SEED_CONFIG_PATH = origPath;
      resetCache();
    }
  });

  it("throws 400 when neither connection nor connectionId", async () => {
    try {
      await resolveServedConnection({}, { role: "admin", username: "test" });
      expect(true).toBe(false);
    } catch (err) {
      expect(err).toBeInstanceOf(SeedConnectionError);
      expect((err as SeedConnectionError).statusCode).toBe(400);
    }
  });
});

/*
  The literal marker on the query path (CapRover auto-connect spec 9.5). A discovered value is the text another
  app on the platform network set, so a `${vault:...}` in it must reach the provider as that text: resolving it
  would send one of Studio's own Vault secrets to that app as a password. readVaultSecret is replaced by a spy
  so a call to it is counted, not made.
*/
/**
 * A seed entry whose type names no provider this Studio has (FND-1) is listed, and refused by name wherever it is
 * opened: after the access decision, so a caller who may not see it learns nothing of its type, and before any Vault
 * reference is read. The file's other seeds still resolve.
 */
describe("resolve-connection with a seed entry whose type names no provider (FND-1)", () => {
  const VAULT_REFERENCE = "${vault:secret/data/x#y}";
  const originalSeedPath = process.env.SEED_CONFIG_PATH;
  let scratch: string;
  let readVaultSecret: ReturnType<typeof spyOn>;

  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "libredb-resolve-unknown-"));
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "acme",
            name: "Acme Store",
            type: "acmefoo",
            host: "acme.example",
            password: VAULT_REFERENCE,
            roles: ["*"],
          },
          { id: "acme-admins", name: "Acme Admins", type: "acmefoo", roles: ["admin"] },
          { id: "pg", name: "PG", type: "postgres", host: "pg.internal", password: VAULT_REFERENCE, roles: ["*"] },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    resetCache();
    readVaultSecret = spyOn(vaultClient, "readVaultSecret").mockResolvedValue("vault-resolved-secret");
  });

  afterEach(() => {
    readVaultSecret.mockRestore();
    process.env.SEED_CONFIG_PATH = originalSeedPath;
    resetCache();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("refuses a seed whose type names no provider by name after the access decision, reading no Vault reference", async () => {
    const refusal = await resolveServedConnection(
      { connectionId: "seed:acme" },
      { role: "admin", username: "test" },
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(UnknownProviderError);
    expect((refusal as UnknownProviderError).reason).toBe("unknown");
    expect((refusal as UnknownProviderError).typeId).toBe("acmefoo");
    expect((refusal as UnknownProviderError).message).toBe(unknownTypeSentence("acmefoo"));
    expect(readVaultSecret).not.toHaveBeenCalled();
  });

  it("resolves the file's other seed", async () => {
    const { connection: resolved } = await resolveServedConnection(
      { connectionId: "seed:pg" },
      { role: "user", username: "test" },
    );
    expect(resolved.type).toBe("postgres");
    expect(resolved.password).toBe("vault-resolved-secret");
  });

  it("answers a role it excludes with the 403 any seed gets", async () => {
    const refusal = await resolveServedConnection(
      { connectionId: "seed:acme-admins" },
      { role: "user", username: "test" },
    ).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(SeedConnectionError);
    expect(refusal).toMatchObject({ statusCode: 403 });
    expect((refusal as Error).message).not.toContain("acmefoo");
  });
});

describe("resolve-connection and the operator's environment (FND-5 slice 6c)", () => {
  const originalSeedPath = process.env.SEED_CONFIG_PATH;
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "libredb-resolve-environment-"));
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "orders",
            name: "Orders",
            type: "postgres",
            host: "orders.internal",
            environment: "production",
            roles: ["*"],
          },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    resetCache();
  });

  afterEach(() => {
    process.env.SEED_CONFIG_PATH = originalSeedPath;
    resetCache();
    rmSync(scratch, { recursive: true, force: true });
  });

  // A guard of the property the production escalation relies on: the confirmation gate reads the resolved
  // connection's environment, so for a seed it must be the operator's, never the caller's copy.
  it("a seed id resolves with the operator's environment, whatever the caller's copy claims", async () => {
    const session = { role: "user" as const, username: "test" };
    expect((await resolveServedConnection({ connectionId: "seed:orders" }, session)).connection.environment).toBe(
      "production",
    );
    const claimed = {
      id: "seed:orders",
      name: "Orders",
      type: "postgres",
      host: "orders.internal",
      environment: "development",
      createdAt: new Date(),
    } as DatabaseConnection;
    expect((await resolveServedConnection({ connection: claimed }, session)).connection.environment).toBe("production");
  });
});

describe("resolve-connection with discovered connections", () => {
  const VAULT_REFERENCE = "${vault:secret/data/x#y}";
  const ADMIN = { role: "admin", username: "test" };
  const originalSeedPath = process.env.SEED_CONFIG_PATH;
  let discovery: DiscoveryExportFixture;
  let scratch: string;
  let readVaultSecret: ReturnType<typeof spyOn>;

  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "libredb-resolve-literal-"));
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "caprover-x",
            name: "File seed with a discovery-like id",
            type: "postgres",
            host: "file-pg.internal",
            password: VAULT_REFERENCE,
            roles: ["admin"],
          },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    discovery = writeDiscoveryExport([postgresService("pg", VAULT_REFERENCE)]);
    process.env.SEED_DISCOVERY_PATH = discovery.path;
    resetCache();
    resetDiscoveryCache();
    readVaultSecret = spyOn(vaultClient, "readVaultSecret").mockResolvedValue("vault-resolved-secret");
  });

  afterEach(() => {
    readVaultSecret.mockRestore();
    process.env.SEED_CONFIG_PATH = originalSeedPath;
    delete process.env.SEED_DISCOVERY_PATH;
    resetCache();
    resetDiscoveryCache();
    discovery.remove();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("hands an admin a discovered ${vault:...} password as that literal text, without reading Vault", async () => {
    const { connection: result } = await resolveServedConnection({ connectionId: "seed:caprover-pg" }, ADMIN);
    expect(result.password).toBe(VAULT_REFERENCE);
    // The marker is on what resolveServedConnection received from the list, after the role filter.
    expect((result as ManagedConnection).literal).toBe(true);
    expect(readVaultSecret).not.toHaveBeenCalled();
  });

  it("in literal mode, hands over the seed file's row carrying the literal-mode marker and the discovered row without it", async () => {
    process.env.SEED_LITERAL_VALUES = "true";
    try {
      const fromFile = (await resolveServedConnection({ connectionId: "seed:caprover-x" }, ADMIN))
        .connection as ManagedConnection;
      expect(fromFile.literal).toBe(true);
      expect(fromFile[LITERAL_SEED_FILE]).toBe(true);
      const discovered = (await resolveServedConnection({ connectionId: "seed:caprover-pg" }, ADMIN))
        .connection as ManagedConnection;
      expect(discovered.literal).toBe(true);
      expect(discovered[LITERAL_SEED_FILE]).toBeUndefined();
      expect(readVaultSecret).not.toHaveBeenCalled();
    } finally {
      delete process.env.SEED_LITERAL_VALUES;
    }
  });

  it("with private hosts blocked, reaches them only for the operator's own entry: not for a literal-mode, a discovered or a caller's row", async () => {
    const copy = { name: "Copy", type: "postgres", host: "10.0.0.1", createdAt: new Date(0) } as const;
    expect(await privateHostsBlocked({ connectionId: "seed:caprover-x" }, ADMIN)).toBe(false);
    // A body claiming the seed opens the operator's host, never its own.
    const claimed: DatabaseConnection = { ...copy, id: "seed:caprover-x", seedId: "caprover-x" };
    expect((await resolveServedConnection({ connection: claimed }, ADMIN)).connection.host).toBe("file-pg.internal");
    // A copy of the seed under an id of its own is the caller's, whatever it says of itself.
    const duplicate: DatabaseConnection = { ...copy, id: "mine", seedId: "caprover-x", managed: true };
    expect(await privateHostsBlocked({ connection: duplicate }, ADMIN)).toBe(true);
    // Another app on the platform network sets a discovered row's host.
    expect(await privateHostsBlocked({ connectionId: "seed:caprover-pg" }, ADMIN)).toBe(true);
    // A platform writes a literal-mode seed file from data its users control.
    process.env.SEED_LITERAL_VALUES = "true";
    try {
      expect(await privateHostsBlocked({ connectionId: "seed:caprover-x" }, ADMIN)).toBe(true);
    } finally {
      delete process.env.SEED_LITERAL_VALUES;
    }
  });

  it("still resolves a seed-file connection whose id starts with caprover- through Vault", async () => {
    const { connection: result } = await resolveServedConnection({ connectionId: "seed:caprover-x" }, ADMIN);
    expect(result.password).toBe("vault-resolved-secret");
    expect((result as ManagedConnection).literal).toBeUndefined();
    expect(readVaultSecret).toHaveBeenCalledTimes(1);
    expect(readVaultSecret).toHaveBeenCalledWith("secret/data/x", "y", undefined);
  });

  // A `literal` key written on a legacy engine's seed (listed without the marker, its ${vault:...} still resolved) left
  // with LibreDB's move into its provider package (#3182): no legacy engine is left, and a package engine's seed schema
  // refuses every member its declaration does not name, `literal` among them, so the key never reaches the listing. The
  // legacy seed schema goes with the legacy machinery (backlog PP398).

  it("answers a standard user who names a discovered id with the 404 of an unknown id", async () => {
    const session = { role: "user", username: "test" };
    const discovered = await resolveServedConnection({ connectionId: "seed:caprover-pg" }, session).catch(
      (thrown: unknown) => thrown,
    );
    const unknown = await resolveServedConnection({ connectionId: "seed:caprover-none" }, session).catch(
      (thrown: unknown) => thrown,
    );

    expect(discovered).toBeInstanceOf(SeedConnectionError);
    expect(unknown).toBeInstanceOf(SeedConnectionError);
    expect((discovered as SeedConnectionError).statusCode).toBe(404);
    expect((unknown as SeedConnectionError).statusCode).toBe(404);
    expect((discovered as SeedConnectionError).message).toBe('Seed connection "caprover-pg" not found');
    expect((unknown as SeedConnectionError).message).toBe('Seed connection "caprover-none" not found');
    expect(readVaultSecret).not.toHaveBeenCalled();
  });
});

/*
  Review Focus A1.5. The operator loader resolves `${NAME}` inside its cache fill and records the literal mode that
  fill read, so SEED_LITERAL_VALUES flipped between two calls must still decide each call: no `${NAME}` resolved, no
  plaintext warning and no Vault read while it is on, and today's resolution once it is off, with no resetCache() in
  between and the cache warm for the whole test.
*/
describe("resolve-connection with SEED_LITERAL_VALUES toggled on a warm operator cache", () => {
  const ADMIN = { role: "admin", username: "test" };
  const ENV_REFERENCE = "${LITERAL_MODE_PROBE_PASSWORD}";
  const VAULT_REFERENCE = "${vault:secret/data/literal#password}";
  const PLAINTEXT_WARNING = "Seed connection has plaintext password, use ${ENV_VAR} syntax";
  const originalSeedPath = process.env.SEED_CONFIG_PATH;
  let scratch: string;
  let readVaultSecret: ReturnType<typeof spyOn>;
  let warn: ReturnType<typeof spyOn>;

  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "libredb-resolve-literal-mode-"));
    const seedFile = path.join(scratch, "seed-connections.json");
    writeFileSync(
      seedFile,
      JSON.stringify({
        version: "1",
        connections: [
          {
            id: "env-ref",
            name: "Env",
            type: "postgres",
            host: "env.internal",
            password: ENV_REFERENCE,
            roles: ["admin"],
          },
          {
            id: "vault-ref",
            name: "Vault",
            type: "postgres",
            host: "vault.internal",
            password: VAULT_REFERENCE,
            roles: ["admin"],
          },
          {
            id: "plain",
            name: "Plain",
            type: "postgres",
            host: "plain.internal",
            password: "plain-password",
            roles: ["admin"],
          },
        ],
      }),
    );
    process.env.SEED_CONFIG_PATH = seedFile;
    process.env.LITERAL_MODE_PROBE_PASSWORD = "resolved-from-env";
    process.env.SEED_CACHE_TTL_MS = "60000";
    resetCache();
    resetPlaintextWarnings();
    resetLiteralModeNotices();
    readVaultSecret = spyOn(vaultClient, "readVaultSecret").mockResolvedValue("vault-resolved-secret");
    warn = spyOn(logger, "warn");
  });

  afterEach(() => {
    readVaultSecret.mockRestore();
    warn.mockRestore();
    process.env.SEED_CONFIG_PATH = originalSeedPath;
    delete process.env.LITERAL_MODE_PROBE_PASSWORD;
    delete process.env.SEED_CACHE_TTL_MS;
    delete process.env.SEED_LITERAL_VALUES;
    resetCache();
    rmSync(scratch, { recursive: true, force: true });
  });

  const plaintextWarnings = () => (warn.mock.calls as unknown[][]).filter((call) => call[0] === PLAINTEXT_WARNING);

  it("resolves nothing, warns of nothing and reads no Vault while the mode is on, and resolves again once it is off", async () => {
    process.env.SEED_LITERAL_VALUES = "true";
    const literal = await getManagedConnections(["admin"]);
    expect(literal.map((c) => [c.seedId, c.password, c.literal])).toEqual([
      ["env-ref", ENV_REFERENCE, true],
      ["vault-ref", VAULT_REFERENCE, true],
      ["plain", "plain-password", true],
    ]);
    expect((await resolveServedConnection({ connectionId: "seed:vault-ref" }, ADMIN)).connection.password).toBe(
      VAULT_REFERENCE,
    );
    expect(readVaultSecret).not.toHaveBeenCalled();
    expect(plaintextWarnings()).toEqual([]);

    process.env.SEED_LITERAL_VALUES = "false";
    const resolved = await getManagedConnections(["admin"]);
    expect(resolved.map((c) => [c.seedId, c.password, "literal" in c])).toEqual([
      ["env-ref", "resolved-from-env", false],
      ["vault-ref", VAULT_REFERENCE, false],
      ["plain", "plain-password", false],
    ]);
    expect((await resolveServedConnection({ connectionId: "seed:vault-ref" }, ADMIN)).connection.password).toBe(
      "vault-resolved-secret",
    );
    expect(readVaultSecret).toHaveBeenCalledTimes(1);
    expect(plaintextWarnings()).toHaveLength(1);

    process.env.SEED_LITERAL_VALUES = "true";
    expect((await resolveServedConnection({ connectionId: "seed:env-ref" }, ADMIN)).connection.password).toBe(
      ENV_REFERENCE,
    );
    expect((await resolveServedConnection({ connectionId: "seed:vault-ref" }, ADMIN)).connection.password).toBe(
      VAULT_REFERENCE,
    );
    expect(readVaultSecret).toHaveBeenCalledTimes(1);
    expect(plaintextWarnings()).toHaveLength(1);
  });
});

/*
  Governance mode (docs/GOVERNANCE.md): a `seed:` id names a connection of the governance source, and it resolves only
  through a grant the session's identity provider subject holds in the snapshot, checked against expiry with Studio's
  own clock. A connection that does not exist and one granted to someone else answer the same 404, decided from the
  caller's own grants alone, so nothing tells a caller which ids exist. The snapshot is built directly
  (tests/helpers/governance/granted-snapshot.ts) and the clock is frozen, so each case states its grants and its time.
*/
describe("control 0.8: resolve-connection under governance", () => {
  const T = Date.parse("2026-10-15T08:00:00.000Z");
  const ORDERS = admittedConnection("orders", { write: true });
  const BILLING = admittedConnection("billing");
  const ISSUER = "https://idp.example.test";
  const ALICE = { role: "user", username: "alice@example.com", idpSubject: "alice-subject", idpIssuer: ISSUER };
  const BOB = { role: "admin", username: "bob@example.com", idpSubject: "bob-subject", idpIssuer: ISSUER };
  const NOT_FOUND = {
    name: "SeedConnectionError",
    message: "Connection not found: it does not exist or is not granted to you",
    statusCode: 404,
    code: "CONNECTION_NOT_FOUND",
  };
  let unfiltered: ReturnType<typeof spyOn>;
  let readVaultSecret: ReturnType<typeof spyOn>;
  let log: ReturnType<typeof spyOn>;
  let warn: ReturnType<typeof spyOn>;

  /** The audit lines written to stdout so far, parsed. */
  const auditLines = () =>
    (log.mock.calls as unknown[][]).map((call) => JSON.parse(String(call[0])) as Record<string, unknown>);

  const failureOf = (attempt: Promise<unknown>) => attempt.catch((thrown: unknown) => thrown);

  beforeEach(() => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    delete process.env.ALLOW_CUSTOM_CONNECTIONS;
    setSystemTime(new Date(T));
    resetCache();
    resetGovernanceState();
    clearRateLimitState();
    recordGovernanceSnapshot(
      grantedSnapshot(
        [ORDERS, BILLING],
        [
          { subject: ALICE.idpSubject, connection: ORDERS, level: "write", expiresAt: T + 60_000 },
          { subject: ALICE.idpSubject, connection: BILLING, level: "read" },
          { subject: BOB.idpSubject, connection: BILLING, level: "read" },
        ],
      ),
    );
    unfiltered = spyOn(seedIndex, "getSeedConnectionByIdUnfiltered");
    readVaultSecret = spyOn(vaultClient, "readVaultSecret").mockResolvedValue("vault-resolved-secret");
    log = spyOn(console, "log").mockImplementation(() => {});
    warn = spyOn(logger, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    unfiltered.mockRestore();
    readVaultSecret.mockRestore();
    log.mockRestore();
    warn.mockRestore();
    setSystemTime();
    resetGovernanceState();
    clearRateLimitState();
    delete process.env.GOVERNANCE_SOURCE;
  });

  it("governance: with private hosts blocked, a governed connection's open refuses them, since a control plane set its host", async () => {
    expect(await privateHostsBlocked({ connectionId: "seed:orders" }, ALICE)).toBe(true);
    expect(await privateHostsBlocked({ connectionId: "seed:billing" }, ALICE)).toBe(true);
  });

  it("governance: an unknown id and a non-granted id answer the same 404 CONNECTION_NOT_FOUND and getSeedConnectionByIdUnfiltered is never called", async () => {
    // Bob holds no grant on orders, which exists; no connection has the id no-such-connection.
    const notGranted = await failureOf(resolveServedConnection({ connectionId: "seed:orders" }, BOB));
    const unknown = await failureOf(resolveServedConnection({ connectionId: "seed:no-such-connection" }, BOB));
    // The same answer for an inline record that claims the id, which resolves as the id.
    const claimed = await failureOf(
      resolveServedConnection(
        { connection: { id: "seed:orders", name: "Copy", type: "postgres", createdAt: new Date(T) } },
        BOB,
      ),
    );

    for (const error of [notGranted, unknown, claimed]) {
      expect(error).toBeInstanceOf(SeedConnectionError);
      expect(error).toMatchObject(NOT_FOUND);
    }
    expect(unfiltered).not.toHaveBeenCalled();
  });

  it("governance: a read grant gets the read credential, a write grant the write credential, and credential read always the read credential", async () => {
    const credential = (connection: unknown) => {
      const { id, user, password, grantLevel } = connection as Record<string, unknown>;
      return { id, user, password, grantLevel };
    };

    expect(credential((await resolveServedConnection({ connectionId: "seed:billing" }, ALICE)).connection)).toEqual({
      id: "seed:billing",
      ...READ_CREDENTIAL,
      grantLevel: "read",
    });
    expect(credential((await resolveServedConnection({ connectionId: "seed:orders" }, ALICE)).connection)).toEqual({
      id: "seed:orders",
      ...WRITE_CREDENTIAL,
      grantLevel: "write",
    });
    expect(
      credential(
        (await resolveServedConnection({ connectionId: "seed:orders" }, ALICE, { credential: "read" })).connection,
      ),
    ).toEqual({ id: "seed:orders", ...READ_CREDENTIAL, grantLevel: "read" });
    expect(
      credential(
        (await resolveServedConnection({ connectionId: "seed:orders" }, ALICE, { credential: "grant" })).connection,
      ),
    ).toEqual({ id: "seed:orders", ...WRITE_CREDENTIAL, grantLevel: "write" });
    expect(unfiltered).not.toHaveBeenCalled();
  });

  it("governance: an expired grant answers 404 without a reload", async () => {
    expect((await resolveServedConnection({ connectionId: "seed:orders" }, ALICE)).connection.user).toBe(
      WRITE_CREDENTIAL.user,
    );

    // The same snapshot object, a minute later: expiry fires no notification, so the clock alone decides.
    setSystemTime(new Date(T + 60_000));

    expect(await failureOf(resolveServedConnection({ connectionId: "seed:orders" }, ALICE))).toMatchObject(NOT_FOUND);
    expect((await resolveServedConnection({ connectionId: "seed:billing" }, ALICE)).connection.user).toBe(
      READ_CREDENTIAL.user,
    );
  });

  it("governance: a miss is audited as permission_denied with reason connection_not_granted, metered on the anon bucket", async () => {
    // RATE_LIMIT_ANON_MAX is 5 by default: five lines, one more for the request that trips the bucket, then none.
    for (let attempt = 0; attempt < 7; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each miss spends the bucket in turn.
      expect(await failureOf(resolveServedConnection({ connectionId: "seed:orders" }, BOB))).toMatchObject(NOT_FOUND);
    }

    const lines = auditLines();
    expect(lines).toHaveLength(6);
    for (const line of lines) {
      expect(line).toMatchObject({
        schema: "libredb.audit.v1",
        event: "permission_denied",
        action: "denied",
        outcome: "failure",
        actor: "bob@example.com",
        route: "governance/connection",
        reason: "connection_not_granted",
        connection: "orders",
      });
    }
    // The bucket is keyed on the account: another account's misses are audited from its own budget.
    expect(await failureOf(resolveServedConnection({ connectionId: "seed:crm" }, ALICE))).toMatchObject(NOT_FOUND);
    expect(auditLines()).toHaveLength(7);
    expect(auditLines()[6]).toMatchObject({ actor: "alice@example.com", connection: "crm" });
    // So are another subject's that shares the display name.
    const namesake = { ...BOB, idpSubject: "carol-subject" };
    expect(await failureOf(resolveServedConnection({ connectionId: "seed:crm" }, namesake))).toMatchObject(NOT_FOUND);
    expect(auditLines()).toHaveLength(8);
    expect(auditLines()[7]).toMatchObject({ actor: "bob@example.com", connection: "crm" });
  });

  it("governance: a broken audit sink still answers the 404", async () => {
    log.mockImplementation(() => {
      throw new Error("audit sink unavailable");
    });
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      expect(await failureOf(resolveServedConnection({ connectionId: "seed:orders" }, BOB))).toMatchObject(NOT_FOUND);
      expect(error).toHaveBeenCalledWith("Failed to record permission_denied audit event", expect.any(Error), {
        route: "seed/resolve-connection",
      });
    } finally {
      error.mockRestore();
    }
  });

  it("governance: a found connection is not audited", async () => {
    await resolveServedConnection({ connectionId: "seed:billing" }, BOB);
    expect(auditLines()).toEqual([]);
  });

  it("governance: a snapshot that cannot be served answers 503 GOVERNANCE_UNAVAILABLE for every seed id, audited as no miss", async () => {
    recordGovernanceFailure({
      at: T,
      kind: "misconfigured",
      code: "42501",
      detail: "bridge.grants_v1: denied",
      publicDetail: "bridge.grants_v1: 42501",
    });

    for (const connectionId of ["seed:billing", "seed:orders", "seed:no-such-connection"]) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time, as a browser sends them.
      const error = await failureOf(resolveServedConnection({ connectionId }, BOB));
      expect(error).toBeInstanceOf(SeedConnectionError);
      expect(error).toMatchObject({
        message: "Connection access is unavailable while this server cannot read its governance source",
        statusCode: 503,
        code: "GOVERNANCE_UNAVAILABLE",
      });
    }
    expect(auditLines()).toEqual([]);
    expect(unfiltered).not.toHaveBeenCalled();
  });

  it("governance: an inline connection keeps the 403 CUSTOM_CONNECTIONS_DISABLED, also while the snapshot cannot be served", async () => {
    const own: DatabaseConnection = {
      id: "my-own",
      name: "Platform database",
      type: "postgres",
      host: "platform-postgres",
      createdAt: new Date(T),
    };
    const refusal = { statusCode: 403, code: "CUSTOM_CONNECTIONS_DISABLED" };

    expect(await failureOf(resolveServedConnection({ connection: own }, ALICE))).toMatchObject(refusal);
    resetGovernanceState();
    expect(await failureOf(resolveServedConnection({ connection: own }, ALICE))).toMatchObject(refusal);
  });

  it("governance: an inline record that claims a granted id resolves to the governed record, not the caller's copy", async () => {
    const copy: DatabaseConnection = {
      id: "seed:billing",
      name: "My copy",
      type: "postgres",
      host: "attacker.example.com",
      password: "typed-by-the-caller",
      createdAt: new Date(T),
    };

    const { connection: result } = await resolveServedConnection({ connection: copy }, ALICE);

    expect(result.host).toBe("billing.db.example.internal");
    expect(result.password).toBe(READ_CREDENTIAL.password);
  });

  it("governance: a value the control plane set is handed over as written: a Vault reference in it is never read", async () => {
    const VAULT_REFERENCE = "${vault:secret/data/x#y}";
    const vaulted = admittedConnection("vaulted", { extra: { password: VAULT_REFERENCE } });
    recordGovernanceSnapshot(
      grantedSnapshot([vaulted], [{ subject: ALICE.idpSubject, connection: vaulted, level: "read" }], T),
    );

    expect((await resolveServedConnection({ connectionId: "seed:vaulted" }, ALICE)).connection.password).toBe(
      VAULT_REFERENCE,
    );
    expect(readVaultSecret).not.toHaveBeenCalled();
  });

  it("governance: a session without an identity provider subject resolves nothing", async () => {
    const error = await failureOf(
      resolveServedConnection({ connectionId: "seed:billing" }, { role: "admin", username: "admin" }),
    );
    expect(error).toMatchObject(NOT_FOUND);
  });
});
