/**
 * LIBREDB_ENABLED_PROVIDERS, the enabled-provider allowlist (P1): unset or blank changes nothing, and a type
 * outside a set list is refused before its provider module is evaluated, so its driver is never required.
 * Runs in its own process, as the runner gives every file: the provider modules below are mocked process-wide.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { createErrorResponse } from "@/lib/api/errors";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { DatabaseConfigError } from "@/lib/db/errors";
import type { DatabaseConnection } from "@/lib/db/types";

const evaluated: string[] = [];
const providerModule = (name: string, exportName: string) => () => {
  evaluated.push(name);
  return {
    [exportName]: class {
      constructor(public config: unknown) {}
    },
  };
};
mock.module("@/lib/db/providers/sql/sqlite", providerModule("sqlite", "SQLiteProvider"));
mock.module("@/lib/db/providers/sql/duckdb", providerModule("duckdb", "DuckDBProvider"));
mock.module("@/lib/db/providers/sql/db2/index", providerModule("db2", "Db2Provider"));
mock.module("@/lib/db/providers/sql/oracle/index", providerModule("oracle", "OracleProvider"));
mock.module("@/lib/db/providers/sql/postgres", providerModule("postgres", "PostgresProvider"));

const createSSHTunnel = mock(async () => {
  throw new Error("the tunnel was dialled");
});
mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel,
  closeSSHTunnel: mock(async () => {}),
  releaseUnopenedTunnel: mock(async () => {}),
  tunnelProviderOpened: mock(() => {}),
}));

const { createDatabaseProvider, getOrCreateProvider, acquireExecutionProfileProvider, withOneShotTunnel } =
  await import("@/lib/db/factory");
const { enabledProviderTypes, forgetEnabledProviders, readEnabledProviders, setEnabledProviders } = await import(
  "@/lib/db/enabled-providers"
);

const VSCODE_LIST = "postgres,mssql,mysql,mongodb";

afterEach(() => {
  delete process.env.LIBREDB_ENABLED_PROVIDERS;
  createSSHTunnel.mockClear();
});

describe("enabledProviderTypes", () => {
  test("unset answers null", () => {
    expect(enabledProviderTypes()).toBeNull();
  });
  test("blank answers null", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "  \t ";
    expect(enabledProviderTypes()).toBeNull();
  });
  test("the VS Code list parses in order", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
    expect(enabledProviderTypes()).toEqual(["postgres", "mssql", "mysql", "mongodb"]);
  });
  test("entries are trimmed, empty ones dropped, duplicates kept once", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = " postgres , ,mssql,postgres,, libredb ";
    expect(enabledProviderTypes()).toEqual(["postgres", "mssql", "libredb"]);
  });
  test("an entry that is not a type id throws naming it", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres,postgresql";
    expect(() => enabledProviderTypes()).toThrow(/LIBREDB_ENABLED_PROVIDERS.*"postgresql"/);
  });
  test("every shipped type id is accepted, the embedded store included", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = SHIPPED_DATABASE_TYPES.join(",");
    expect(enabledProviderTypes()).toEqual([...SHIPPED_DATABASE_TYPES]);
  });
  test("a set value with no entry throws", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = " , ,";
    expect(() => enabledProviderTypes()).toThrow(/LIBREDB_ENABLED_PROVIDERS/);
  });
});

describe("readEnabledProviders, the one reading enabledProviderTypes and the SQLite sample share", () => {
  test("unset or blank is every provider", () => {
    expect(readEnabledProviders()).toEqual({ kind: "every" });
    process.env.LIBREDB_ENABLED_PROVIDERS = "  \t ";
    expect(readEnabledProviders()).toEqual({ kind: "every" });
  });
  test("a list is the types it names, as enabledProviderTypes answers them", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = " postgres , ,mssql,postgres";
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["postgres", "mssql"] });
  });
  test("a value that cannot be read is refused with the error enabledProviderTypes throws, not thrown", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "sqlite,postgresql";
    const read = readEnabledProviders();
    expect(read.kind).toBe("refused");
    expect(read.kind === "refused" ? read.error : undefined).toBeInstanceOf(DatabaseConfigError);
    expect(read.kind === "refused" ? read.error.message : "").toMatch(/LIBREDB_ENABLED_PROVIDERS names "postgresql"/);
    process.env.LIBREDB_ENABLED_PROVIDERS = " , ,";
    expect(readEnabledProviders().kind).toBe("refused");
  });
});

const conn = (type: string, extra: Partial<DatabaseConnection> = {}): DatabaseConnection =>
  ({ id: "c1", name: "probe", type, host: "db.internal", port: 5000, database: "d", ...extra }) as DatabaseConnection;

const EXCLUDED = ["sqlite", "duckdb", "db2", "oracle"] as const;

describe("createDatabaseProvider under a set list", () => {
  for (const type of EXCLUDED) {
    test(`${type} is refused with CONFIG_ERROR and its module is never evaluated`, async () => {
      process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
      const refusal = await createDatabaseProvider(conn(type)).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as DatabaseConfigError).message).toBe(
        `The ${type} provider is not available in this distribution of LibreDB Studio.`,
      );
      expect((refusal as DatabaseConfigError).code).toBe("CONFIG_ERROR");
      expect((refusal as DatabaseConfigError).provider).toBe(type);
      expect(evaluated).not.toContain(type);
    });
  }

  test("the refusal comes before the readOnly check", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
    await expect(createDatabaseProvider(conn("sqlite", { readOnly: "yes" as never }))).rejects.toThrow(
      "The sqlite provider is not available in this distribution of LibreDB Studio.",
    );
  });

  test("a listed type is built", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
    const provider = await createDatabaseProvider(conn("postgres"));
    expect(provider).toBeDefined();
    expect(evaluated).toContain("postgres");
  });

  test("a bad value refuses every type, naming the entry", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres,nosuch";
    await expect(createDatabaseProvider(conn("postgres"))).rejects.toThrow(/"nosuch"/);
  });

  for (const [label, value] of [
    ["an entry that is not a type id", "postgres,PostgreSQL"],
    ["a set value with no entry", " , ,"],
  ] as const) {
    test(`${label} answers 400 CONFIG_ERROR, an operator fault rather than an internal one`, async () => {
      process.env.LIBREDB_ENABLED_PROVIDERS = value;
      const refusal = await createDatabaseProvider(conn("postgres")).then(
        () => null,
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as DatabaseConfigError).code).toBe("CONFIG_ERROR");
      const response = createErrorResponse(refusal);
      expect(response.status).toBe(400);
      expect((await response.json()).code).toBe("CONFIG_ERROR");
    });
  }

  test("unset builds a listed type", async () => {
    const provider = await createDatabaseProvider(conn("postgres"));
    expect(provider).toBeDefined();
  });
});

const tunnelled = (type: string) =>
  conn(type, {
    sshTunnel: {
      enabled: true,
      host: "bastion.internal",
      port: 22,
      username: "u",
      authMethod: "password",
      password: "p",
    },
  });
const REFUSAL = "The oracle provider is not available in this distribution of LibreDB Studio.";

describe("the cached and tunnelled entry points refuse before the cache and the tunnel", () => {
  test("getOrCreateProvider", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
    await expect(getOrCreateProvider(tunnelled("oracle"))).rejects.toThrow(REFUSAL);
    expect(createSSHTunnel).not.toHaveBeenCalled();
    expect(evaluated).not.toContain("oracle");
  });

  test("acquireExecutionProfileProvider", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
    await expect(acquireExecutionProfileProvider(tunnelled("oracle"), "agent-read-only")).rejects.toThrow(REFUSAL);
    expect(createSSHTunnel).not.toHaveBeenCalled();
    expect(evaluated).not.toContain("oracle");
  });

  test("withOneShotTunnel", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
    const run = mock(async () => "ran");
    await expect(withOneShotTunnel(tunnelled("oracle"), run)).rejects.toThrow(REFUSAL);
    expect(run).not.toHaveBeenCalled();
    expect(createSSHTunnel).not.toHaveBeenCalled();
  });
});

describe("the in-process enabled set", () => {
  afterEach(() => {
    forgetEnabledProviders();
  });

  test("a set list is the enabled set, read on every call, with the variable unset", () => {
    setEnabledProviders(["postgres", "acmeform"]);
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["postgres", "acmeform"] });
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["postgres", "acmeform"] });
    expect(enabledProviderTypes()).toEqual(["postgres", "acmeform"]);
  });

  test("a second set is refused by name and the first list stays", () => {
    setEnabledProviders(["postgres"]);
    expect(() => setEnabledProviders(["mysql"])).toThrow(
      "The enabled providers are already set in this process: the VS Code backend's start sets them once.",
    );
    expect(enabledProviderTypes()).toEqual(["postgres"]);
  });

  test("a set while LIBREDB_ENABLED_PROVIDERS is set is refused naming the variable", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "mysql";
    expect(() => setEnabledProviders(["postgres"])).toThrow(/LIBREDB_ENABLED_PROVIDERS is set/);
    expect(enabledProviderTypes()).toEqual(["mysql"]);
  });

  test("an empty list is refused", () => {
    expect(() => setEnabledProviders([])).toThrow(/lists no engine/);
    expect(readEnabledProviders()).toEqual({ kind: "every" });
  });

  test("the factory refuses a type outside the in-process list before its provider module is evaluated", async () => {
    setEnabledProviders(["postgres"]);
    const refusal = await createDatabaseProvider(conn("duckdb")).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as DatabaseConfigError).message).toBe(
      "The duckdb provider is not available in this distribution of LibreDB Studio.",
    );
    expect(evaluated).not.toContain("duckdb");
  });

  test("a forgotten set leaves the environment's reading as it was", () => {
    setEnabledProviders(["postgres"]);
    forgetEnabledProviders();
    expect(readEnabledProviders()).toEqual({ kind: "every" });
    process.env.LIBREDB_ENABLED_PROVIDERS = "mysql";
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["mysql"] });
  });
});

// Last in the file: it loads the sqlite module, which no later case could then prove unloaded.
describe("unset changes nothing", () => {
  test("an excluded type of the VS Code list is built when the variable is unset", async () => {
    const provider = await createDatabaseProvider(conn("sqlite", { database: ":memory:" }));
    expect(provider).toBeDefined();
    expect(evaluated).toContain("sqlite");
  });
});
