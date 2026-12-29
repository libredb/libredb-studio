import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runActorIdentity, runActorOf } from "@/lib/agent/run-actor";
import type { UserPayload } from "@/lib/auth";
import { forgetStorageLocation } from "@/lib/data-dir";
import { forgetServerCatalog, installServerCatalog, servedEngineRecord } from "@/lib/db/server-catalog";
import type { Principal } from "@/lib/governance/visible";
import { logger } from "@/lib/logger";
import {
  OWN_CONNECTION_NOT_FOUND_MESSAGE,
  OWN_CONNECTIONS_UNREADABLE_MESSAGE,
  ownAgentCredentialSentence,
  ownAgentFieldNotTextSentence,
  ownConnectionsRefusal,
  ownSecretUnreadableSentence,
} from "@/lib/own-connections/sentences";
import * as credentialResolver from "@/lib/seed/credential-resolver";
import {
  type ConnectionBody,
  checkOwnConnection,
  OwnConnectionsUnreadableError,
  resolveServedConnection,
  SeedConnectionError,
} from "@/lib/seed/resolve-connection";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import * as storageFactory from "@/lib/storage/factory";
import { type DatabaseConnection, LITERAL_SEED_FILE, OPERATOR_SEED } from "@/lib/types";
import {
  servingCommittedPackages,
  servingCommittedPackagesBeside,
  withCatalogInPlaceOf,
} from "../helpers/committed-package-catalog";
import { admittedFor, admittedManifest, packageRow, withOperatorOnlyFields } from "../helpers/package-catalog";

/**
 * Threat: a signed-in user, or a run or an MCP token acting for one, reaches a connection another user keeps in
 * Studio's server storage, or reaches one of their own with trust that only the operator's seed file grants (#3632).
 *
 * The store is a real SQLite store in a temporary directory, and every row is written through the factory's provider,
 * so its secrets are sealed for their owner exactly as the storage route seals them. The resolve under test is the one
 * every route that names a connection reads through, `resolveServedConnection`, given an `own:` id.
 */

const KEYS = [
  "LIBREDB_AI_ON_USER_CONNECTIONS",
  "NEXT_PUBLIC_AUTH_PROVIDER",
  "OIDC_ISSUER",
  "STORAGE_PROVIDER",
  "STORAGE_SQLITE_PATH",
  "STORAGE_ENCRYPTION_KEY",
  "JWT_SECRET",
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "ALLOW_CUSTOM_CONNECTIONS",
] as const;
const saved = new Map<string, string | undefined>();
let dir: string;

const SERVED = servingCommittedPackages("provider-postgres");
beforeAll(() => installServerCatalog(SERVED));
afterAll(forgetServerCatalog);

beforeEach(() => {
  for (const key of KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  dir = mkdtempSync(join(tmpdir(), "libredb-own-connections-"));
  process.env.LIBREDB_AI_ON_USER_CONNECTIONS = "true";
  process.env.NEXT_PUBLIC_AUTH_PROVIDER = "local";
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_SQLITE_PATH = join(dir, "store.db");
  process.env.JWT_SECRET = "own-connections-test-jwt-secret-32-chars";
  forgetStorageLocation();
  resetStorageEncryptionKey();
});

afterEach(async () => {
  await storageFactory.closeStorageProvider();
  for (const key of KEYS) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  forgetStorageLocation();
  resetStorageEncryptionKey();
  rmSync(dir, { recursive: true, force: true });
});

// A test value, never a credential anywhere: built by a call so no scanner reads it as one.
const secretText = (label: string) => `${label}-${"pw".repeat(2)}`;

const pg = (id: string, host: string, extra: Partial<DatabaseConnection> = {}): DatabaseConnection => ({
  id,
  name: id,
  type: "postgres",
  host,
  port: 5432,
  user: "app",
  password: secretText(id),
  createdAt: new Date(),
  ...extra,
});
const session = (username: string, role: "user" | "admin" = "user"): Principal => ({ username, role });

/** Writes `records` as `owner`'s connections row, sealed as the storage route seals it. */
async function store(owner: string, records: DatabaseConnection[]): Promise<void> {
  const provider = await storageFactory.getStorageProvider();
  await provider!.setCollection(owner, "connections", records);
}

/** The refusal `body` gets under `who`; a resolve that succeeds fails the test. */
const refusal = (body: ConnectionBody, who: Principal) =>
  resolveServedConnection(body, who).then(
    () => {
      throw new Error("resolved");
    },
    (error: SeedConnectionError) => error,
  );

describe("control 1.15: the stored resolve of an own: id", () => {
  test("a session opens its own stored connection under its own: id", async () => {
    await store("ada@example.com", [pg("c1", "ada-db")]);

    const { connection, engine } = await resolveServedConnection(
      { connectionId: "own:c1" },
      session("ada@example.com"),
    );

    expect(connection).toMatchObject({ id: "own:c1", host: "ada-db", managed: false });
    expect(connection.password).toBe(secretText("c1"));
    expect(String(engine.id)).toBe("postgres");
  });

  test("another owner's id answers 404 for every role, admin included", async () => {
    await store("bob@example.com", [pg("c2", "bob-db")]);

    for (const role of ["user", "admin"] as const) {
      const error = await refusal({ connectionId: "own:c2" }, session("ada@example.com", role));
      expect([error.statusCode, error.code, error.message]).toEqual([
        404,
        "CONNECTION_NOT_FOUND",
        OWN_CONNECTION_NOT_FOUND_MESSAGE,
      ]);
    }
  });

  test("an owner with no row answers the same 404", async () => {
    const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

    expect([error.statusCode, error.code, error.message]).toEqual([
      404,
      "CONNECTION_NOT_FOUND",
      OWN_CONNECTION_NOT_FOUND_MESSAGE,
    ]);
  });

  test("a stored element that is not an object is passed over, so the owner's record beside it opens", async () => {
    await store("ada@example.com", [null as never, 5 as never, pg("c1", "ada-db")]);

    const { connection } = await resolveServedConnection({ connectionId: "own:c1" }, session("ada@example.com"));

    expect(connection).toMatchObject({ id: "own:c1", host: "ada-db" });
  });

  test("the same stored id under two owners opens each owner's own record", async () => {
    await store("ada@example.com", [pg("c1", "ada-db")]);
    await store("bob@example.com", [pg("c1", "bob-db")]);

    const ada = await resolveServedConnection({ connectionId: "own:c1" }, session("ada@example.com"));
    const bob = await resolveServedConnection({ connectionId: "own:c1" }, session("bob@example.com"));

    expect([ada.connection.host, bob.connection.host]).toEqual(["ada-db", "bob-db"]);
  });

  test("a run's actor reaches its owner's row and no other", async () => {
    await store("ada@example.com", [pg("c1", "ada-db")]);
    await store("bob@example.com", [pg("c2", "bob-db")]);
    const actor = runActorIdentity(runActorOf({ username: "ada@example.com", role: "user" } as UserPayload));

    const { connection } = await resolveServedConnection({ connectionId: "own:c1" }, actor);
    const miss = await refusal({ connectionId: "own:c2" }, actor);

    expect(connection.host).toBe("ada-db");
    expect(miss.statusCode).toBe(404);
  });

  /*
   * A local account may be named like a subject principal, since the email rule admits one @ and no whitespace. Its
   * run's actor is that account under local sign-in, and never the subject its name spells once the sign-in mode changes
   * (design D3): the actor records a display name only beside a subject principal, so only such an actor is a subject.
   */
  test("a run of a local account named like a subject principal is that account's, in either sign-in mode", async () => {
    const name = JSON.stringify(["a@b", "https://idp.example"]);
    await store(name, [pg("c1", "attacker-db")]);
    await store("sub:a@b", [pg("c1", "victim-db")]);
    const actor = runActorIdentity(runActorOf({ username: name, role: "user" } as UserPayload));

    const { connection } = await resolveServedConnection({ connectionId: "own:c1" }, actor);
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    process.env.OIDC_ISSUER = "https://idp.example";
    const switched = await refusal({ connectionId: "own:c1" }, actor);

    expect(connection.host).toBe("attacker-db");
    expect([switched.statusCode, switched.message]).toEqual([404, OWN_CONNECTION_NOT_FOUND_MESSAGE]);
  });

  test("an inline record claiming own: is resolved from the caller's store and its copy discarded", async () => {
    await store("ada@example.com", [pg("c1", "ada-db")]);

    const { connection } = await resolveServedConnection(
      { connection: { ...pg("c1", "attacker-host"), id: "own:c1" } },
      session("ada@example.com"),
    );

    expect(connection.host).toBe("ada-db");
  });

  test.each(["own:", "own:seed:x"])("%p is a malformed id", async (connectionId) => {
    const error = await refusal({ connectionId }, session("ada@example.com"));

    expect([error.statusCode, error.message]).toEqual([400, "Invalid connection ID format"]);
  });

  test("a stored record whose id starts with seed: is never a user connection", async () => {
    await store("ada@example.com", [pg("seed:x", "ada-db")]);

    expect((await refusal({ connectionId: "own:seed:x" }, session("ada@example.com"))).statusCode).toBe(400);
  });

  test("while unavailable: 403 with every unmet sentence, and the store is never touched", async () => {
    delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;
    const opened = spyOn(storageFactory, "getStorageProvider");
    try {
      const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

      expect([error.statusCode, error.code, error.message]).toEqual([
        403,
        "OWN_CONNECTIONS_UNAVAILABLE",
        ownConnectionsRefusal(["SWITCH_OFF"]),
      ]);
      expect(opened).not.toHaveBeenCalled();
    } finally {
      opened.mockRestore();
    }
  });

  test("every unmet condition is named, in order", async () => {
    process.env.ALLOW_CUSTOM_CONNECTIONS = "false";
    delete process.env.STORAGE_PROVIDER;
    delete process.env.LIBREDB_AI_ON_USER_CONNECTIONS;

    const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

    expect([error.statusCode, error.message]).toEqual([
      403,
      ownConnectionsRefusal(["CUSTOM_CONNECTIONS_OFF", "STORAGE_LOCAL", "SWITCH_OFF"]),
    ]);
  });

  test("a store that cannot be read answers 503 and logs its cause", async () => {
    const provider = (await storageFactory.getStorageProvider())!;
    const cause = new Error("disk gone");
    const read = spyOn(provider, "readConnections").mockRejectedValue(cause);
    const logged = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

      expect([error.statusCode, error.message]).toEqual([503, OWN_CONNECTIONS_UNREADABLE_MESSAGE]);
      // Its own class, which a run records as internal rather than as a connection that no longer resolves.
      expect(error).toBeInstanceOf(OwnConnectionsUnreadableError);
      expect(logged.mock.calls.some((call) => call[1] === cause)).toBe(true);
    } finally {
      read.mockRestore();
      logged.mockRestore();
    }
  });

  test("a secret the store cannot open refuses the connection and names the field", async () => {
    await store("ada@example.com", [pg("c1", "ada-db")]);
    // Sealed under one JWT_SECRET, read under another: the password no longer opens.
    process.env.JWT_SECRET = "own-connections-test-another-secret-32";
    resetStorageEncryptionKey();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

      expect([error.statusCode, error.message]).toEqual([409, ownSecretUnreadableSentence(["password"])]);
    } finally {
      warn.mockRestore();
    }
  });

  /*
   * The agent credential's form is judged on a record whose secrets all opened: an agent password the read left out is
   * a secret to enter again, never half of a pair to clear (design D2 step 7).
   */
  test("an agent password the store cannot open is a secret to enter again, not a half pair", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { agentUser: "ro", agentPassword: secretText("agent") })]);
    expect(
      (await resolveServedConnection({ connectionId: "own:c1" }, session("ada@example.com"))).connection.host,
    ).toBe("ada-db");
    process.env.JWT_SECRET = "own-connections-test-another-secret-32";
    resetStorageEncryptionKey();
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

      expect([error.statusCode, error.message]).toEqual([
        409,
        ownSecretUnreadableSentence(["password", "agentPassword"]),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test("a secret another record of the owner cannot open does not refuse this one", async () => {
    await store("ada@example.com", [pg("c1", "ada-db")]);
    process.env.JWT_SECRET = "own-connections-test-another-secret-32";
    resetStorageEncryptionKey();
    await store("ada@example.com", [
      ...((await (await storageFactory.getStorageProvider())!.getCollection("ada@example.com", "connections")) ?? []),
      pg("c2", "ada-other"),
    ]);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const { connection } = await resolveServedConnection({ connectionId: "own:c2" }, session("ada@example.com"));

      expect(connection.host).toBe("ada-other");
    } finally {
      warn.mockRestore();
    }
  });

  test("the result carries no operator trust and no resolved reference", async () => {
    const vault = spyOn(credentialResolver, "resolveVaultCredentials");
    try {
      await store("ada@example.com", [
        pg("c1", "ada-db", {
          literal: true,
          roles: ["admin"],
          managed: true,
          seedId: "x",
          sharedWithNonAdminRoles: true,
          access: "read",
          kubernetesSecret: "s",
          password: "${vault:secret/db#pw}",
        } as never),
      ]);

      const { connection } = await resolveServedConnection({ connectionId: "own:c1" }, session("ada@example.com"));

      for (const member of ["literal", "roles", "seedId", "sharedWithNonAdminRoles", "access", "kubernetesSecret"]) {
        expect(connection).not.toHaveProperty(member);
      }
      expect(connection.managed).toBe(false);
      expect(OPERATOR_SEED in connection || LITERAL_SEED_FILE in connection).toBe(false);
      expect(connection.password).toBe("${vault:secret/db#pw}");
      expect(vault).not.toHaveBeenCalled();
    } finally {
      vault.mockRestore();
    }
  });

  test("the mcp tick is kept", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { mcp: true } as never)]);

    const { connection } = await resolveServedConnection({ connectionId: "own:c1" }, session("ada@example.com"));

    expect((connection as { mcp?: unknown }).mcp).toBe(true);
  });

  test("an agent credential the engine's form refuses answers 400 in the owner's words", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { agentUser: "ro" })]);

    const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

    expect([error.statusCode, error.message]).toEqual([
      400,
      "An agent credential on PostgreSQL is a user and a password together. Set both in this connection's AI access, or clear Agent user.",
    ]);
    const engine = servedEngineRecord("postgres");
    expect(error.message).toBe(
      ownAgentCredentialSentence(
        { rule: "half-pair", field: "agentUser", missing: "agentPassword" },
        engine.displayName,
        engine.connection.fields.filter((field) => field !== "connectionString"),
        engine.grants.agentCredential?.form ?? null,
      ),
    );
  });

  test("an agent user that is not text answers 400 naming it by its AI access label", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { agentUser: 7 as never, agentPassword: "ro-pass" })]);

    const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

    expect(error).toBeInstanceOf(SeedConnectionError);
    expect([error.statusCode, error.message]).toEqual([
      400,
      ownAgentFieldNotTextSentence("agentUser", servedEngineRecord("postgres").grants.agentCredential?.form ?? null),
    ]);
  });

  test("an agent password that is not text, which the store's write refuses, is refused by the check too", () => {
    const record = pg("c1", "ada-db", { agentUser: "ro", agentPassword: { value: 1 } as never });

    const error = (() => {
      try {
        checkOwnConnection(record, { records: [record], omitted: [] });
      } catch (thrown) {
        return thrown as SeedConnectionError;
      }
      throw new Error("checked");
    })();

    expect(error).toBeInstanceOf(SeedConnectionError);
    expect([error.statusCode, error.message]).toEqual([
      400,
      ownAgentFieldNotTextSentence(
        "agentPassword",
        servedEngineRecord("postgres").grants.agentCredential?.form ?? null,
      ),
    ]);
  });

  test("read roots on a stored connection are refused as on an inline one", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { agentReadRoots: ["public"] })]);
    const inline = await refusal({ connection: pg("c9", "ada-db", { agentReadRoots: ["public"] }) }, session("ada"));

    const error = await refusal({ connectionId: "own:c1" }, session("ada@example.com"));

    expect([error.statusCode, error.message]).toEqual([400, inline.message]);
    expect(error.message).toStartWith("agentReadRoots is set only on a seed connection");
  });

  /*
   * A planted engine declares a field for itself with no dialog, such as a host path field, set only by the operator's
   * seed file: a stored record of that engine that sets it is refused as an inline record is, so no owner's own typed
   * path reaches Agent, Plan or MCP.
   */
  test("a field only the operator sets is refused on a stored connection as on an inline one", async () => {
    const engineId = "acmestoredonly";
    const pkg = admittedFor(
      `${engineId}-pkg`,
      admittedManifest(engineId, withOperatorOnlyFields(["acmeCertificatePath"])),
    );
    const row = packageRow(pkg, engineId, {
      connectionFieldClasses: [{ field: "acmeCertificatePath", class: "identity" }],
    });
    const planted = { type: engineId, acmeCertificatePath: "/etc/ssl/private/key.pem" } as never;

    const [inline, error] = await withCatalogInPlaceOf(
      () => SERVED,
      servingCommittedPackagesBeside([pkg], [row], "provider-postgres"),
      async () => {
        // The row is written under the planted catalog too, since the store binds a record's fields by its engine.
        await store("ada@example.com", [pg("c1", "ada-db", planted)]);
        return [
          await refusal({ connection: pg("c9", "ada-db", planted) }, session("ada")),
          await refusal({ connectionId: "own:c1" }, session("ada@example.com")),
        ];
      },
    );

    expect([error.statusCode, error.message]).toEqual([400, inline.message]);
    expect(error.message).toStartWith("acmeCertificatePath is set only on a seed connection");
  });

  test("a stored record of an engine the server does not serve is refused by name, as an inline one is", async () => {
    await store("ada@example.com", [pg("c1", "ada-db", { type: "acmefoo" })]);
    const inline = await resolveServedConnection(
      { connection: pg("c9", "ada-db", { type: "acmefoo" }) },
      session("ada"),
    ).catch((error: Error) => error);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const error = await resolveServedConnection({ connectionId: "own:c1" }, session("ada@example.com")).catch(
        (thrown: Error) => thrown,
      );

      expect(error).toBeInstanceOf(inline.constructor as never);
      expect((error as Error).message).toBe((inline as Error).message);
    } finally {
      warn.mockRestore();
    }
  });

  test("an oidc principal of another issuer, and a subject principal in local sign-in, have no stored connections", async () => {
    await store("sub:sub-1", [pg("c1", "ada-db")]);
    const subject = (issuer: string): Principal => ({
      username: "ada@example.com",
      role: "user",
      idpSubject: "sub-1",
      idpIssuer: issuer,
    });

    const local = await refusal({ connectionId: "own:c1" }, subject("https://idp.example"));
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    process.env.OIDC_ISSUER = "https://idp.example";
    const other = await refusal({ connectionId: "own:c1" }, subject("https://other.example"));
    const { connection } = await resolveServedConnection({ connectionId: "own:c1" }, subject("https://IDP.example/"));

    expect([local.statusCode, other.statusCode]).toEqual([404, 404]);
    expect(connection.host).toBe("ada-db");
  });
});
