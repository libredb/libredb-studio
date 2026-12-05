/**
 * LIBREDB_ENABLED_PROVIDERS, the enabled-provider allowlist (P1): unset or blank changes nothing, and a type
 * outside a set list is refused before its provider module is evaluated, so its driver is never required.
 * Runs in its own process, as the runner gives every file: the provider modules below are mocked process-wide.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createErrorResponse } from "@/lib/api/errors";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { DatabaseConfigError, ProviderUnavailableError } from "@/lib/db/errors";
import type { DatabaseConnection } from "@/lib/db/types";

const evaluated: string[] = [];
/** A provider module standing in for `name`'s: its class, and the build beside it that the legacy open loads. */
const providerModule = (name: string, exportName: string) => () => {
  evaluated.push(name);
  const Provider = class {
    constructor(public config: unknown) {}
  };
  return {
    [exportName]: Provider,
    [`${name.toUpperCase()}_LEGACY_PROVIDER`]: (connection: unknown) => new Provider(connection),
  };
};
mock.module("@/lib/db/providers/embedded/libredb", providerModule("libredb", "LibreDBProvider"));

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
const {
  EnabledProvidersBootUnfinishedError,
  EnabledProvidersOrderError,
  enabledProvidersListed,
  enabledProviderTypes,
  forgetEnabledProviders,
  readEnabledProviders,
  setEnabledProviders,
} = await import("@/lib/db/enabled-providers");
const { assertProviderEnabled } = await import("@/lib/db/open-check");
const {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  forgetServerCatalog,
  installServerCatalog,
  servedEngineRecord,
} = await import("@/lib/db/server-catalog");
const { composeServerCatalog } = await import("@/lib/db/server-catalog-compose");
const { STUDIO_GRANT_REGISTER } = await import("@/lib/db/claim-grants");
const { admittedFor, admittedManifest } = await import("../../../helpers/package-catalog");
const { servingCommittedPackages } = await import("../../../helpers/committed-package-catalog");

const VSCODE_LIST = "postgres,libredb";

afterEach(() => {
  delete process.env.LIBREDB_ENABLED_PROVIDERS;
  createSSHTunnel.mockClear();
});

describe("enabledProviderTypes", () => {
  // PostgreSQL, which the lists name, is served from its provider package since #3177, as boot admits it.
  beforeEach(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
  afterEach(() => forgetServerCatalog());

  test("unset answers null", () => {
    expect(enabledProviderTypes()).toBeNull();
  });
  test("blank answers null", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "  \t ";
    expect(enabledProviderTypes()).toBeNull();
  });
  test("the VS Code list parses in order", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
    expect(enabledProviderTypes()).toEqual(["postgres", "libredb"]);
  });
  test("entries are trimmed, empty ones dropped, duplicates kept once", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = " libredb , ,postgres,libredb,, postgres ";
    expect(enabledProviderTypes()).toEqual(["libredb", "postgres"]);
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
  // PostgreSQL, which the lists name, is served from its provider package since #3177, as boot admits it.
  beforeEach(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
  afterEach(() => forgetServerCatalog());

  test("unset or blank is every provider", () => {
    expect(readEnabledProviders()).toEqual({ kind: "every" });
    process.env.LIBREDB_ENABLED_PROVIDERS = "  \t ";
    expect(readEnabledProviders()).toEqual({ kind: "every" });
  });
  test("a list is the types it names, as enabledProviderTypes answers them", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = " postgres , ,libredb,postgres";
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["postgres", "libredb"] });
  });
  test("a value that cannot be read is refused with the error enabledProviderTypes throws, not thrown", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb,postgresql";
    const read = readEnabledProviders();
    expect(read.kind).toBe("refused");
    expect(read.kind === "refused" ? read.error : undefined).toBeInstanceOf(DatabaseConfigError);
    expect(read.kind === "refused" ? read.error.message : "").toMatch(/LIBREDB_ENABLED_PROVIDERS names "postgresql"/);
    process.env.LIBREDB_ENABLED_PROVIDERS = " , ,";
    expect(readEnabledProviders().kind).toBe("refused");
  });
});

describe("enabledProvidersListed, the variable's ids before any catalog reads them", () => {
  test("the listed ids are the variable's entries trimmed, once each, in order, and null when it is unset or blank", () => {
    expect(enabledProvidersListed()).toBeNull();
    process.env.LIBREDB_ENABLED_PROVIDERS = "  \t ";
    expect(enabledProvidersListed()).toBeNull();
    // An id no engine serves is listed as written: the reader checks nothing against a catalog.
    process.env.LIBREDB_ENABLED_PROVIDERS = " postgres , ,acmenamed,postgres,, libredb ";
    expect(enabledProvidersListed()).toEqual(["postgres", "acmenamed", "libredb"]);
    process.env.LIBREDB_ENABLED_PROVIDERS = " , ,";
    expect(enabledProvidersListed()).toEqual([]);
    // The in-process set is not the variable's.
    delete process.env.LIBREDB_ENABLED_PROVIDERS;
    setEnabledProviders(["libredb"]);
    try {
      expect(enabledProvidersListed()).toBeNull();
    } finally {
      forgetEnabledProviders();
    }
  });
});

const conn = (type: string, extra: Partial<DatabaseConnection> = {}): DatabaseConnection =>
  ({ id: "c1", name: "probe", type, host: "db.internal", port: 5000, database: "d", ...extra }) as DatabaseConnection;

/**
 * A list leaving out LibreDB, the one legacy engine besides PostgreSQL since Db2's and DuckDB's moves into their
 * provider packages, so its mocked module stands for the excluded engine whose driver is never required.
 */
const POSTGRES_ONLY = "postgres";
const EXCLUDED = ["libredb"] as const;

describe("createDatabaseProvider under a set list", () => {
  // PostgreSQL, which the lists name, is served from its provider package since #3177, as boot admits it.
  beforeEach(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
  afterEach(() => forgetServerCatalog());

  for (const type of EXCLUDED) {
    test(`${type} is refused with CONFIG_ERROR and its module is never evaluated`, async () => {
      process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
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
    process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
    await expect(createDatabaseProvider(conn("libredb", { readOnly: "yes" as never }))).rejects.toThrow(
      "The libredb provider is not available in this distribution of LibreDB Studio.",
    );
  });

  test("a bad value refuses every type, naming the entry", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres,nosuch";
    await expect(createDatabaseProvider(conn("libredb"))).rejects.toThrow(/"nosuch"/);
  });

  for (const [label, value] of [
    ["an entry that is not a type id", "postgres,PostgreSQL"],
    ["a set value with no entry", " , ,"],
  ] as const) {
    test(`${label} answers 400 CONFIG_ERROR, an operator fault rather than an internal one`, async () => {
      process.env.LIBREDB_ENABLED_PROVIDERS = value;
      const refusal = await createDatabaseProvider(conn("libredb")).then(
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
const REFUSAL = "The libredb provider is not available in this distribution of LibreDB Studio.";

describe("the cached and tunnelled entry points refuse before the cache and the tunnel", () => {
  // PostgreSQL, which the lists name, is served from its provider package since #3177, as boot admits it.
  beforeEach(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
  afterEach(() => forgetServerCatalog());

  test("getOrCreateProvider", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
    await expect(getOrCreateProvider(tunnelled("libredb"))).rejects.toThrow(REFUSAL);
    expect(createSSHTunnel).not.toHaveBeenCalled();
    expect(evaluated).not.toContain("libredb");
  });

  test("acquireExecutionProfileProvider", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
    await expect(acquireExecutionProfileProvider(tunnelled("libredb"), "agent-read-only")).rejects.toThrow(REFUSAL);
    expect(createSSHTunnel).not.toHaveBeenCalled();
    expect(evaluated).not.toContain("libredb");
  });

  test("withOneShotTunnel", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
    const run = mock(async () => "ran");
    await expect(withOneShotTunnel(tunnelled("libredb"), run)).rejects.toThrow(REFUSAL);
    expect(run).not.toHaveBeenCalled();
    expect(createSSHTunnel).not.toHaveBeenCalled();
  });
});

describe("the in-process enabled set", () => {
  // PostgreSQL, which the lists name, is served from its provider package since #3177, as boot admits it.
  beforeEach(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
  afterEach(() => forgetServerCatalog());

  afterEach(() => {
    forgetEnabledProviders();
  });

  test("a set list is the enabled set, read on every call, with the variable unset", () => {
    setEnabledProviders(["libredb", "acmeform"]);
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["libredb", "acmeform"] });
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["libredb", "acmeform"] });
    expect(enabledProviderTypes()).toEqual(["libredb", "acmeform"]);
  });

  test("a second set is refused by name and the first list stays", () => {
    setEnabledProviders(["postgres"]);
    expect(() => setEnabledProviders(["duckdb"])).toThrow(
      "The enabled providers are already set in this process: the VS Code backend's start sets them once.",
    );
    expect(enabledProviderTypes()).toEqual(["postgres"]);
  });

  test("a set while LIBREDB_ENABLED_PROVIDERS is set is refused naming the variable", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb";
    expect(() => setEnabledProviders(["postgres"])).toThrow(/LIBREDB_ENABLED_PROVIDERS is set/);
    expect(enabledProviderTypes()).toEqual(["libredb"]);
  });

  test("an empty list is refused", () => {
    expect(() => setEnabledProviders([])).toThrow(/lists no engine/);
    expect(readEnabledProviders()).toEqual({ kind: "every" });
  });

  test("the factory refuses a type outside the in-process list before its provider module is evaluated", async () => {
    setEnabledProviders(["postgres"]);
    const refusal = await createDatabaseProvider(conn("libredb")).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as DatabaseConfigError).message).toBe(
      "The libredb provider is not available in this distribution of LibreDB Studio.",
    );
    expect(evaluated).not.toContain("libredb");
  });

  test("a forgotten set leaves the environment's reading as it was", () => {
    setEnabledProviders(["libredb"]);
    forgetEnabledProviders();
    expect(readEnabledProviders()).toEqual({ kind: "every" });
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb";
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["libredb"] });
  });
});

describe("an entry naming an engine the installed catalog serves", () => {
  afterEach(() => {
    forgetServerCatalog();
    forgetEnabledProviders();
  });

  /** Installs a catalog serving the planted package engine `acmeenabled`, and one only a refused package names. */
  function installPlanted(): void {
    installServerCatalog(
      composeServerCatalog(
        [admittedFor("acme-enabled", admittedManifest("acmeenabled"))],
        [{ name: "acme-gone", version: "1.0.0", engines: ["acmegone"], code: "PROVIDER_LOAD_FAILED" }],
        STUDIO_GRANT_REGISTER,
      ),
    );
  }

  test("an entry naming a served package engine enables it, alone or beside a bundled one, and one naming nothing served refuses the list by name", () => {
    installPlanted();
    const planted = servedEngineRecord("acmeenabled");
    const embedded = servedEngineRecord("libredb");

    process.env.LIBREDB_ENABLED_PROVIDERS = "acmeenabled";
    expect(enabledProviderTypes()).toEqual(["acmeenabled"]);
    expect(() => assertProviderEnabled(planted)).not.toThrow();
    expect(() => assertProviderEnabled(embedded)).toThrow(
      "The libredb provider is not available in this distribution of LibreDB Studio.",
    );

    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb,acmeenabled";
    expect(enabledProviderTypes()).toEqual(["libredb", "acmeenabled"]);
    expect(() => assertProviderEnabled(planted)).not.toThrow();
    expect(() => assertProviderEnabled(embedded)).not.toThrow();

    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb,acmenone";
    const read = readEnabledProviders();
    expect(read.kind).toBe("refused");
    const error = read.kind === "refused" ? read.error : undefined;
    expect(error).toBeInstanceOf(DatabaseConfigError);
    expect(error?.message).toBe(
      'LIBREDB_ENABLED_PROVIDERS names "acmenone", which names no engine this LibreDB Studio knows, bundled, from an admitted provider package or from a refused one. List engine ids such as postgres, separated by commas.',
    );
    expect(() => enabledProviderTypes()).toThrow(error as DatabaseConfigError);
  });

  test("an entry naming an engine only refused packages name keeps the list, enables nothing else, and its connection answers PROVIDER_UNAVAILABLE naming the codes", async () => {
    installPlanted();
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb,acmegone";
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["libredb", "acmegone"] });
    expect(() => assertProviderEnabled(servedEngineRecord("libredb"))).not.toThrow();
    expect(() => assertProviderEnabled(servedEngineRecord("acmeenabled"))).toThrow(
      "The acmeenabled provider is not available in this distribution of LibreDB Studio.",
    );

    const refusal = await createDatabaseProvider(conn("acmegone")).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(ProviderUnavailableError);
    expect((refusal as ProviderUnavailableError).code).toBe("PROVIDER_UNAVAILABLE");
    expect((refusal as ProviderUnavailableError).codes).toEqual(["PROVIDER_LOAD_FAILED"]);
    expect((refusal as Error).message).toContain("(PROVIDER_LOAD_FAILED)");

    process.env.LIBREDB_ENABLED_PROVIDERS = "acmegone,acmenone";
    expect(() => enabledProviderTypes()).toThrow(/LIBREDB_ENABLED_PROVIDERS names "acmenone", which names no engine/);
  });

  test("a read while boot has begun, or after it ended unfinished, throws by name, and the in-process set is still read", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb";
    beginServerCatalogBoot();
    expect(() => readEnabledProviders()).toThrow(EnabledProvidersOrderError);
    expect(() => readEnabledProviders()).toThrow(
      "LIBREDB_ENABLED_PROVIDERS was read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
    );
    endServerCatalogBootUnfinished();
    expect(() => readEnabledProviders()).toThrow(EnabledProvidersBootUnfinishedError);
    expect(() => readEnabledProviders()).toThrow(
      "LIBREDB_ENABLED_PROVIDERS was read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no engine is served.",
    );

    delete process.env.LIBREDB_ENABLED_PROVIDERS;
    setEnabledProviders(["libredb"]);
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["libredb"] });
    forgetServerCatalog();
    beginServerCatalogBoot();
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["libredb"] });
  });
});

// Last in the file: both load the libredb module, which no later case could then prove unloaded. LibreDB is the one
// legacy engine left (#3177), so it is the type a set list excludes in the cases above and the type built here.
describe("unset changes nothing", () => {
  // PostgreSQL, which the lists name, is served from its provider package since #3177, as boot admits it.
  beforeEach(() => installServerCatalog(servingCommittedPackages("provider-postgres")));
  afterEach(() => forgetServerCatalog());

  test("a listed type is built", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = VSCODE_LIST;
    const provider = await createDatabaseProvider(conn("libredb"));
    expect(provider).toBeDefined();
    expect(evaluated).toContain("libredb");
  });

  test("a type a set list excludes is built when the variable is unset", async () => {
    const provider = await createDatabaseProvider(conn("libredb"));
    expect(provider).toBeDefined();
    expect(evaluated).toContain("libredb");
  });
});
