import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import path from "path";
import type { DatabaseConnection } from "@/lib/types";

const FIXTURES = path.resolve(__dirname, "../../fixtures/seed-connections");
process.env.SEED_CONFIG_PATH = path.join(FIXTURES, "multi-role-config.yaml");
process.env.ADMIN_PG_PASS = "admin-secret";
process.env.USER_ANALYTICS_PASS = "user-secret";
process.env.SHARED_PG_PASS = "shared-secret";
process.env.BOTH_PG_PASS = "both-secret";

import { resolveServedConnection, SeedConnectionError } from "@/lib/seed/resolve-connection";
import { resetCache } from "@/lib/seed";
import { logger } from "@/lib/logger";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { servingCommittedPackages } from "../../helpers/committed-package-catalog";

// PostgreSQL is served from its provider package (#3177), as boot admits it: each case reads its engine from the
// package's committed manifest.
beforeAll(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
afterAll(forgetServerCatalog);

/*
 * ALLOW_CUSTOM_CONNECTIONS off. The operator seeds every database the users need and forbids
 * anything else, so a connection the caller supplies is refused here, the one place an inline
 * record becomes a provider's input. A seed stays reachable whichever way it is named.
 */
describe("control 0.7: resolve-connection with custom connections switched off", () => {
  beforeEach(() => {
    resetCache();
    process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
  });

  afterEach(() => {
    delete process.env.ALLOW_CUSTOM_CONNECTIONS;
  });

  it("refuses a connection of the caller's own with 403 and the operator's sentence", async () => {
    const own: DatabaseConnection = {
      id: "user-conn",
      name: "Platform database",
      type: "postgres",
      host: "platform-postgres",
      password: "guessed",
      createdAt: new Date(),
    };

    const error = await resolveServedConnection({ connection: own }, { role: "admin", username: "test" }).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(SeedConnectionError);
    expect((error as SeedConnectionError).statusCode).toBe(403);
    expect((error as SeedConnectionError).message).toBe("Custom connections are disabled on this server");
    expect((error as SeedConnectionError).code).toBe("CUSTOM_CONNECTIONS_DISABLED");
  });

  it("refuses a connection whose type names no provider for the switch, which is decided first (FND-1)", async () => {
    const own = {
      id: "user-conn",
      name: "Acme",
      type: "acmefoo",
      host: "acme.example",
      createdAt: new Date(),
    } as unknown as DatabaseConnection;

    const error = await resolveServedConnection({ connection: own }, { role: "admin", username: "test" }).catch(
      (thrown: unknown) => thrown,
    );

    expect(error).toBeInstanceOf(SeedConnectionError);
    expect((error as SeedConnectionError).statusCode).toBe(403);
    expect((error as SeedConnectionError).code).toBe("CUSTOM_CONNECTIONS_DISABLED");
  });

  it("logs who was refused and never the address they asked for", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const own: DatabaseConnection = {
        id: "user-conn",
        name: "Platform database",
        type: "postgres",
        host: "platform-postgres",
        createdAt: new Date(),
      };

      await resolveServedConnection({ connection: own }, { role: "user", username: "ada" }).catch(() => undefined);

      expect(warn).toHaveBeenCalledWith("Custom connection refused", {
        route: "seed/resolve-connection",
        user: "ada",
        role: "user",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("platform-postgres");
    } finally {
      warn.mockRestore();
    }
  });

  // The switch is answered before the record is read: a caller learns nothing about which records would be accepted.
  it.each([
    ["no type", { name: "Platform database" }],
    ["a type that is not a string", { name: "Platform database", type: 5 }],
    ["a name that is not a string", { name: null, type: "postgres" }],
  ])("refuses a connection of the caller's own with %s with the same 403", async (_label, fields) => {
    const own = { id: "user-conn", host: "platform-postgres", ...fields } as unknown as DatabaseConnection;

    await expect(
      resolveServedConnection({ connection: own }, { role: "admin", username: "test" }),
    ).rejects.toMatchObject({
      name: "SeedConnectionError",
      message: "Custom connections are disabled on this server",
      statusCode: 403,
      code: "CUSTOM_CONNECTIONS_DISABLED",
    });
  });

  it("still resolves a seed named by connectionId", async () => {
    const { connection: result } = await resolveServedConnection(
      { connectionId: "seed:everyone" },
      { role: "user", username: "test" },
    );

    expect(result.host).toBe("shared-pg.internal");
    expect(result.password).toBe("shared-secret");
  });

  // An unmanaged seed is copied into the browser and sent back as an inline record whose id is
  // still `seed:<id>`. It is resolved from the seed file, so it keeps working, and the copy's own
  // fields are ignored exactly as they are with the switch on.
  it("resolves an unmanaged seed's editable copy from the seed file, ignoring the copy's fields", async () => {
    const copy: DatabaseConnection = {
      id: "seed:everyone",
      name: "My edited copy",
      type: "postgres",
      host: "somewhere-else.internal",
      password: "typed-by-the-user",
      managed: false,
      seedId: "everyone",
      createdAt: new Date(),
    };

    const { connection: result } = await resolveServedConnection(
      { connection: copy },
      { role: "user", username: "test" },
    );

    expect(result.host).toBe("shared-pg.internal");
    expect(result.password).toBe("shared-secret");
  });

  it("decides a claimed seed by the role filter, not by the switch", async () => {
    const forged: DatabaseConnection = {
      id: "seed:admin-only",
      name: "Not really the admin's",
      type: "postgres",
      host: "attacker.example.com",
      createdAt: new Date(),
    };

    const error = await resolveServedConnection({ connection: forged }, { role: "user", username: "test" }).catch(
      (thrown: unknown) => thrown,
    );

    expect((error as SeedConnectionError).statusCode).toBe(403);
    expect((error as SeedConnectionError).message).toBe(
      'Access denied: connection "admin-only" not available for role "user"',
    );
    expect((error as SeedConnectionError).code).toBeUndefined();
  });
});

/*
 * Governance mode serves the connections of the governance source only (docs/GOVERNANCE.md), so custom connections
 * are off whatever ALLOW_CUSTOM_CONNECTIONS says. The boot check refuses a value that keeps them on; with it bypassed
 * and the variable unset, which is on everywhere else, a connection the caller supplies is still refused here.
 */
describe("resolve-connection under governance", () => {
  beforeEach(() => {
    resetCache();
    delete process.env.ALLOW_CUSTOM_CONNECTIONS;
    process.env.GOVERNANCE_SOURCE = "postgres";
  });

  afterEach(() => {
    delete process.env.GOVERNANCE_SOURCE;
  });

  it("refuses a connection of the caller's own with 403 CUSTOM_CONNECTIONS_DISABLED although ALLOW_CUSTOM_CONNECTIONS is unset", async () => {
    const own: DatabaseConnection = {
      id: "user-conn",
      name: "Platform database",
      type: "postgres",
      host: "platform-postgres",
      createdAt: new Date(),
    };
    const warn = spyOn(logger, "warn").mockImplementation(() => {});

    try {
      const error = await resolveServedConnection({ connection: own }, { role: "admin", username: "test" }).catch(
        (thrown: unknown) => thrown,
      );

      expect(error).toBeInstanceOf(SeedConnectionError);
      expect((error as SeedConnectionError).statusCode).toBe(403);
      expect((error as SeedConnectionError).message).toBe("Custom connections are disabled on this server");
      expect((error as SeedConnectionError).code).toBe("CUSTOM_CONNECTIONS_DISABLED");
    } finally {
      warn.mockRestore();
    }
  });
});
