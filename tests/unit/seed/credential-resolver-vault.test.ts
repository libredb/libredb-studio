import { describe, it, expect, beforeEach, afterEach, mock } from "bun:test";

const debug = mock(() => {});
const info = mock(() => {});
const warn = mock(() => {});
const error = mock(() => {});
mock.module("@/lib/logger", () => ({
  logger: { debug, info, warn, error },
}));

import {
  resolveConnectionCredentials,
  resolveVaultCredentials,
  resetPlaintextWarnings,
  UndefinedSeedVariableError,
} from "@/lib/seed/credential-resolver";
import { resetVaultCache, VaultError } from "@/lib/seed/vault-client";
import type { SeedConnection } from "@/lib/seed/types";
import { publishedServerCatalog } from "../../helpers/planted-client-catalog";

const STAND_IN_PASSWORD = ["not", "a", "real", "password"].join("-");
const STAND_IN_AGENT_PASSWORD = ["not", "a", "real", "agent", "password"].join("-");

const REFERENCE = "${vault:secret/data/prod/postgres#password}";

/** What the logger was asked to warn, each call as the arguments it was handed. */
const warnings = (): unknown[][] => warn.mock.calls as unknown as unknown[][];

function secretResponse(password: string): Response {
  return new Response(JSON.stringify({ data: { data: { password } } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const baseConn: SeedConnection = {
  id: "test",
  name: "Test",
  type: "libredb" as SeedConnection["type"],
  host: "localhost",
  roles: ["*"],
};

describe("credential-resolver vault scheme", () => {
  beforeEach(() => {
    resetPlaintextWarnings();
    resetVaultCache();
    for (const logger of [debug, info, warn, error]) logger.mockClear();
    delete process.env.VAULT_ADDR;
    delete process.env.VAULT_TOKEN;
  });

  afterEach(() => {
    delete process.env.VAULT_ADDR;
    delete process.env.VAULT_TOKEN;
  });

  it("leaves a ${vault:...} reference untouched on the eager path", () => {
    const conn = { ...baseConn, password: REFERENCE };
    const resolved = resolveConnectionCredentials(conn, []);
    expect(resolved.password).toBe(REFERENCE);
  });

  it("does not log the plaintext-password warning for a ${vault:...} reference", () => {
    resolveConnectionCredentials({ ...baseConn, password: REFERENCE }, []);
    expect(warn).not.toHaveBeenCalled();
  });

  it("never writes the resolved value to a log line", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "root";

    const resolved = await resolveVaultCredentials({ ...baseConn, password: REFERENCE }, [], {
      fetch: (async () => secretResponse("log-must-not-see-this")) as unknown as typeof fetch,
    });

    expect(resolved.password).toBe("log-must-not-see-this");
    const captured = JSON.stringify([debug, info, warn, error].flatMap((logger) => logger.mock.calls));
    expect(captured).not.toContain("log-must-not-see-this");
    // The reference may be logged; it is not a secret.
    expect(captured).toContain("secret/data/prod/postgres");
  });

  it("still resolves ${ENV_VAR} eagerly", () => {
    process.env.VAULT_RESOLVER_ENV_PASSWORD = "env-secret";
    try {
      const resolved = resolveConnectionCredentials({ ...baseConn, password: "${VAULT_RESOLVER_ENV_PASSWORD}" }, []);
      expect(resolved.password).toBe("env-secret");
    } finally {
      delete process.env.VAULT_RESOLVER_ENV_PASSWORD;
    }
  });

  it("returns the connection unchanged and makes no request when it has no reference", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    const calls: string[] = [];
    const conn = { ...baseConn, password: "plaintext" };

    const resolved = await resolveVaultCredentials(conn, [], {
      fetch: (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return secretResponse("never");
      }) as unknown as typeof fetch,
    });

    expect(resolved).toBe(conn);
    expect(calls).toHaveLength(0);
  });

  it("resolves a reference through the injected transport", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "root";
    const calls: string[] = [];

    const resolved = await resolveVaultCredentials({ ...baseConn, password: REFERENCE }, [], {
      fetch: (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return secretResponse("vault-secret");
      }) as unknown as typeof fetch,
    });

    expect(resolved.password).toBe("vault-secret");
    expect(resolved.id).toBe("test");
    expect(calls).toEqual(["http://127.0.0.1:8200/v1/secret/data/prod/postgres"]);
  });

  it("resolves references in the other resolvable fields", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "root";

    const resolved = await resolveVaultCredentials(
      { ...baseConn, user: "${vault:secret/data/prod/postgres#username}" },
      [],
      {
        fetch: (async () =>
          new Response(JSON.stringify({ data: { data: { username: "vaultuser" } } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as unknown as typeof fetch,
      },
    );

    expect(resolved.user).toBe("vaultuser");
  });

  it("resolves a ${vault:...} reference on the Elasticsearch API key secret, a field its package declares resolvable (#3309)", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "root";
    const declared = publishedServerCatalog().engines.get("elasticsearch")?.connection.resolvableFields ?? [];

    const resolved = (await resolveVaultCredentials(
      {
        ...baseConn,
        type: "elasticsearch",
        apiKeyId: "seed-key-id",
        apiKeySecret: "${vault:secret/data/prod/elastic#apiKeySecret}",
      } as unknown as SeedConnection,
      declared,
      {
        fetch: (async () =>
          new Response(JSON.stringify({ data: { data: { apiKeySecret: "vault-key-secret" } } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as unknown as typeof fetch,
      },
    )) as unknown as Record<string, unknown>;

    expect(resolved.apiKeyId).toBe("seed-key-id");
    expect(resolved.apiKeySecret).toBe("vault-key-secret");
  });

  it("resolves a ${vault:...} reference in both halves of an agent credential", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "not-a-real-token";

    const resolved = await resolveVaultCredentials(
      {
        ...baseConn,
        agentUser: "${vault:secret/data/agent#user}",
        agentPassword: "${vault:secret/data/agent#password}",
      },
      [],
      {
        fetch: (async () =>
          new Response(
            JSON.stringify({ data: { data: { user: "agent_reader", password: STAND_IN_AGENT_PASSWORD } } }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          )) as unknown as typeof fetch,
      },
    );

    expect([resolved.agentUser, resolved.agentPassword]).toEqual(["agent_reader", STAND_IN_AGENT_PASSWORD]);
  });

  it("warns once, naming agentPassword and never its value, for a plaintext agent password", () => {
    const conn = { ...baseConn, id: "plain", agentUser: "agent", agentPassword: STAND_IN_AGENT_PASSWORD };
    resolveConnectionCredentials(conn, []);
    resolveConnectionCredentials(conn, []);
    expect(warnings()).toEqual([
      [
        "Seed connection has plaintext agentPassword, use ${ENV_VAR} syntax",
        { route: "seed/credential-resolver", connectionId: "plain" },
      ],
    ]);
  });

  it("warns for a plaintext password and a plaintext agent password on one connection, once each", () => {
    const conn = {
      ...baseConn,
      id: "both",
      password: STAND_IN_PASSWORD,
      agentPassword: STAND_IN_AGENT_PASSWORD,
    };
    resolveConnectionCredentials(conn, []);
    resolveConnectionCredentials(conn, []);
    expect(warnings().map(([message]) => message)).toEqual([
      "Seed connection has plaintext password, use ${ENV_VAR} syntax",
      "Seed connection has plaintext agentPassword, use ${ENV_VAR} syntax",
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("not-a-real");
  });

  it("resolves a ${vault:...} reference in S3's region, a field its package declares resolvable (#3309)", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "root";
    const declared = publishedServerCatalog().engines.get("s3")?.connection.resolvableFields ?? [];
    expect(declared).toContain("region");
    const conn = {
      ...baseConn,
      type: "s3",
      region: "${vault:secret/data/objects#region}",
    } as unknown as SeedConnection;

    const resolved: Record<string, unknown> = await resolveVaultCredentials(conn, declared, {
      fetch: (async () =>
        new Response(JSON.stringify({ data: { data: { region: "eu-central-1" } } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    });

    expect(resolved.region).toBe("eu-central-1");
  });

  it("raises on a ${vault:...} reference with no #key", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "root";

    const failure = resolveVaultCredentials({ ...baseConn, password: "${vault:secret/data/prod/postgres}" }, []);
    await expect(failure).rejects.toBeInstanceOf(VaultError);
    await expect(failure).rejects.toThrow(/Invalid Vault reference.*#<key>/);
  });

  it("raises on a ${vault:...} reference with an empty key", async () => {
    process.env.VAULT_ADDR = "http://127.0.0.1:8200";
    process.env.VAULT_TOKEN = "root";

    const failure = resolveVaultCredentials({ ...baseConn, password: "${vault:secret/data/prod/postgres#}" }, []);
    await expect(failure).rejects.toBeInstanceOf(VaultError);
    await expect(failure).rejects.toThrow(/Invalid Vault reference/);
  });

  it("fails with VAULT_ADDR named when the scheme is used but not configured", async () => {
    await expect(resolveVaultCredentials({ ...baseConn, password: REFERENCE }, [])).rejects.toThrow(/VAULT_ADDR/);
  });

  /**
   * The TLS material under `ssl` (#1089): a `${vault:...}` reference in `ssl.caCert`, `ssl.clientCert`
   * or `ssl.clientKey` is left alone on the list path and read on open, as a top-level one is, and no
   * value resolved there, from the environment or from Vault, reaches a log line.
   */
  describe("the TLS material under ssl (#1089)", () => {
    type SeedSsl = NonNullable<SeedConnection["ssl"]>;
    const CLUSTER_PATH_URL = "http://127.0.0.1:8200/v1/secret/data/prod/cluster";
    const vaultData = (data: Record<string, string>, calls: string[]) =>
      (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response(JSON.stringify({ data: { data } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as unknown as typeof fetch;

    beforeEach(() => {
      process.env.VAULT_ADDR = "http://127.0.0.1:8200";
      process.env.VAULT_TOKEN = "root";
    });

    afterEach(() => {
      delete process.env.SEED_TLS_CA;
      delete process.env.SEED_TLS_KEY;
    });

    it.each(["caCert", "clientCert", "clientKey"] as const)(
      "resolves a ${vault:...} reference in ssl.%s on open and keeps the rest of the ssl object",
      async (field) => {
        const calls: string[] = [];
        const ssl: SeedSsl = { mode: "verify-full", rejectUnauthorized: true };
        ssl[field] = `\${vault:secret/data/prod/cluster#${field}}`;
        const expected: SeedSsl = { mode: "verify-full", rejectUnauthorized: true };
        expected[field] = `vault ${field}`;

        const resolved = await resolveVaultCredentials({ ...baseConn, ssl }, [], {
          fetch: vaultData({ [field]: `vault ${field}` }, calls),
        });

        expect(resolved.ssl).toStrictEqual(expected);
        expect(calls).toEqual([CLUSTER_PATH_URL]);
      },
    );

    it("resolves the three from one path with one request, each read after the one before it", async () => {
      // One after another on purpose: the second and third read are answered from the cache the first
      // fills, where reads started together would each miss it.
      const calls: string[] = [];
      const resolved = await resolveVaultCredentials(
        {
          ...baseConn,
          ssl: {
            mode: "verify-full",
            caCert: "${vault:secret/data/prod/cluster#ca}",
            clientCert: "${vault:secret/data/prod/cluster#cert}",
            clientKey: "${vault:secret/data/prod/cluster#key}",
          },
        },
        [],
        { fetch: vaultData({ ca: "VAULT-CA", cert: "VAULT-CERT", key: "VAULT-KEY" }, calls) },
      );

      expect(resolved.ssl).toStrictEqual({
        mode: "verify-full",
        caCert: "VAULT-CA",
        clientCert: "VAULT-CERT",
        clientKey: "VAULT-KEY",
      });
      expect(calls).toEqual([CLUSTER_PATH_URL]);
    });

    it("returns the connection unchanged, and makes no request, when its ssl object holds no reference", async () => {
      const calls: string[] = [];
      const conn = { ...baseConn, ssl: { mode: "verify-full" as const, caCert: "CA-PEM", clientKey: "KEY-PEM" } };

      const resolved = await resolveVaultCredentials(conn, [], { fetch: vaultData({}, calls) });

      expect(resolved).toBe(conn);
      expect(calls).toHaveLength(0);
    });

    it("never writes into the connection's own ssl object", async () => {
      const ssl = { mode: "verify-full" as const, clientKey: "${vault:secret/data/prod/cluster#clientKey}" };
      const conn = { ...baseConn, ssl };

      const resolved = await resolveVaultCredentials(conn, [], { fetch: vaultData({ clientKey: "VAULT-KEY" }, []) });

      expect(resolved.ssl?.clientKey).toBe("VAULT-KEY");
      expect(conn.ssl).toBe(ssl);
      expect(ssl).toStrictEqual({ mode: "verify-full", clientKey: "${vault:secret/data/prod/cluster#clientKey}" });
    });

    it("names ssl.clientKey when its ${vault:...} reference has no #key", async () => {
      const failure = resolveVaultCredentials(
        {
          ...baseConn,
          ssl: { mode: "verify-full", clientKey: "${vault:secret/data/prod/cluster}" },
        },
        [],
      );

      await expect(failure).rejects.toBeInstanceOf(VaultError);
      await expect(failure).rejects.toThrow('(seed connection "test" field "ssl.clientKey")');
    });

    it("leaves a ${vault:...} reference under ssl untouched on the list path, with no plaintext warning", () => {
      const reference = "${vault:secret/data/prod/cluster#clientKey}";

      const resolved = resolveConnectionCredentials(
        {
          ...baseConn,
          ssl: { mode: "verify-full", clientKey: reference },
        },
        [],
      );

      expect(resolved.ssl?.clientKey).toBe(reference);
      expect(warn).not.toHaveBeenCalled();
    });

    it("never writes an ssl value it resolved to a log line, on the list path or on open", async () => {
      process.env.SEED_TLS_KEY = "ENV-KEY-must-not-be-logged";
      const listed = resolveConnectionCredentials(
        {
          ...baseConn,
          ssl: { mode: "verify-full", clientKey: "${SEED_TLS_KEY}" },
        },
        [],
      );
      const opened = await resolveVaultCredentials(
        { ...baseConn, ssl: { mode: "verify-full", clientKey: "${vault:secret/data/prod/cluster#clientKey}" } },
        [],
        { fetch: vaultData({ clientKey: "VAULT-KEY-must-not-be-logged" }, []) },
      );

      // Vacuity: both were resolved, so there was a value to leak.
      expect([listed.ssl?.clientKey, opened.ssl?.clientKey]).toEqual([
        "ENV-KEY-must-not-be-logged",
        "VAULT-KEY-must-not-be-logged",
      ]);
      const captured = JSON.stringify([debug, info, warn, error].flatMap((logger) => logger.mock.calls));
      expect(captured).not.toContain("must-not-be-logged");
    });

    it("raises, at load, an UndefinedSeedVariableError for an unset ssl reference, naming the variable and ssl.clientKey and no value", () => {
      process.env.SEED_TLS_CA = "CA-must-not-be-logged";

      let failure: unknown;
      try {
        resolveConnectionCredentials(
          {
            ...baseConn,
            id: "cluster",
            ssl: { mode: "verify-full", caCert: "${SEED_TLS_CA}", clientKey: "${SEED_TLS_KEY}" },
          },
          [],
        );
      } catch (err) {
        failure = err;
      }

      expect(failure).toBeInstanceOf(UndefinedSeedVariableError);
      expect(failure).toMatchObject({ variable: "SEED_TLS_KEY", connectionId: "cluster", field: "ssl.clientKey" });
      expect((failure as Error).message).toBe(
        'Environment variable SEED_TLS_KEY is not defined (required by seed connection "cluster" field "ssl.clientKey")',
      );
      expect((failure as Error).message).not.toContain("CA-must-not-be-logged");
      // The resolver logs nothing itself: the operator loader records the skip and logs it.
      expect(error).not.toHaveBeenCalled();
    });
  });
});
