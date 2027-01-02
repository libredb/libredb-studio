/**
 * LIBREDB_ENABLED_PROVIDERS, the enabled-provider allowlist (P1): unset or blank changes nothing, and a type
 * outside a set list is refused before its provider package is asked to open, so its driver is never required.
 * Every engine is served from its provider package since LibreDB's move, the last legacy engine's: the cases read
 * LibreDB's package over the shared fake session (../../../helpers/fake-package-provider) beside PostgreSQL's, and an
 * open the list refuses builds no fake session.
 * Runs in its own process, as the runner gives every file: the tunnel module below is mocked process-wide.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createErrorResponse } from "@/lib/api/errors";
import { DatabaseConfigError, ProviderUnavailableError } from "@/lib/db/errors";
import type { DatabaseConnection } from "@/lib/db/types";
import { enginesNamedIn } from "../../../helpers/published-engines";

const createSSHTunnel = mock(async () => {
  throw new Error("the tunnel was dialled");
});
mock.module("@/lib/ssh/tunnel", () => ({
  createSSHTunnel,
  closeSSHTunnel: mock(async () => {}),
  releaseUnopenedTunnel: mock(async () => {}),
  tunnelProviderOpened: mock(() => {}),
}));

const { getOrCreateEditorSession, getOrCreateMetadataSession, withOneShotTunnel } = await import("@/lib/db/factory");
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
const { forgetEngineChoice, recordEngineChoice } = await import("@/lib/provider-host/engine-choice");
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
const { FakePackageProvider, fakePackageBeside, fakePackageCatalogBeside, openedOrRefused, resetFakePackage } =
  await import("../../../helpers/fake-package-provider");

/** LibreDB's package over the fake session, beside PostgreSQL's, as boot admits them. */
const CATALOG = await fakePackageCatalogBeside("provider-postgres");

/** What an open of `connection` settles to: the refusal it threw, or null where it opened a fake session. */
async function openRefusal(connection: DatabaseConnection): Promise<unknown> {
  const answer = await openedOrRefused(connection);
  return "refused" in answer ? answer.refused : null;
}

/** A list of the form the VS Code backend sets: the ids of the engines it enables. */
const VSCODE_LIST = "postgres";

afterEach(() => {
  delete process.env.LIBREDB_ENABLED_PROVIDERS;
  createSSHTunnel.mockClear();
  resetFakePackage();
});

describe("enabledProviderTypes", () => {
  beforeEach(() => installServerCatalog(CATALOG));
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
    expect(enabledProviderTypes()).toEqual(["postgres"]);
  });
  test("entries are trimmed, empty ones dropped, duplicates kept once", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = " libredb , ,postgres,libredb,, postgres ";
    expect(enabledProviderTypes()).toEqual(["libredb", "postgres"]);
  });
  test("an entry that is not a type id throws naming it", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres,postgresql";
    expect(() => enabledProviderTypes()).toThrow(/LIBREDB_ENABLED_PROVIDERS.*"postgresql"/);
  });
  test("every served type id is accepted, the embedded store included", () => {
    const served = [...CATALOG.engines.keys()];
    expect(served).toContain("libredb");
    process.env.LIBREDB_ENABLED_PROVIDERS = served.join(",");
    expect(enabledProviderTypes()).toEqual(served);
  });
  test("a set value with no entry throws", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = " , ,";
    expect(() => enabledProviderTypes()).toThrow(/LIBREDB_ENABLED_PROVIDERS/);
  });
});

describe("readEnabledProviders, the one reading enabledProviderTypes and the SQLite sample share", () => {
  beforeEach(() => installServerCatalog(CATALOG));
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

/** A list leaving out LibreDB, whose fake session stands for the excluded engine's package, never asked to open. */
const POSTGRES_ONLY = "postgres";
const EXCLUDED = ["libredb"] as const;

describe("a package engine's open under a set list", () => {
  beforeEach(() => installServerCatalog(CATALOG));
  afterEach(() => forgetServerCatalog());

  for (const type of EXCLUDED) {
    test(`${type} is refused with CONFIG_ERROR and its package is never asked to open`, async () => {
      process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
      const refusal = await openRefusal(conn(type));
      expect(refusal).toBeInstanceOf(DatabaseConfigError);
      expect((refusal as DatabaseConfigError).message).toBe(
        `The ${type} provider is not available in this distribution of LibreDB Studio.`,
      );
      expect((refusal as DatabaseConfigError).code).toBe("CONFIG_ERROR");
      // A package record's refusal names no provider member, which the legacy provider's named (parity row F-18).
      expect(FakePackageProvider.opened).toEqual([]);
    });
  }

  test("the refusal comes before the readOnly check", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
    const refusal = await openRefusal(conn("libredb", { readOnly: "yes" as never }));
    expect((refusal as Error).message).toBe(
      "The libredb provider is not available in this distribution of LibreDB Studio.",
    );
  });

  test("a bad value refuses every type, naming the entry", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres,nosuch";
    expect((await openRefusal(conn("libredb"))) as Error).toBeInstanceOf(DatabaseConfigError);
    expect(((await openRefusal(conn("libredb"))) as Error).message).toMatch(/"nosuch"/);
  });

  for (const [label, value] of [
    ["an entry that is not a type id", "postgres,PostgreSQL"],
    ["a set value with no entry", " , ,"],
  ] as const) {
    test(`${label} answers 400 CONFIG_ERROR, an operator fault rather than an internal one`, async () => {
      process.env.LIBREDB_ENABLED_PROVIDERS = value;
      const refusal = await openRefusal(conn("libredb"));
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
  beforeEach(() => installServerCatalog(CATALOG));
  afterEach(() => forgetServerCatalog());

  // getOrCreateProvider and acquireExecutionProfileProvider build a legacy provider only, and no engine is served by
  // one since LibreDB's move (backlog PP398): a package engine's cached sessions are the editor's and the metadata's.
  test("getOrCreateEditorSession", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
    await expect(getOrCreateEditorSession(tunnelled("libredb"), servedEngineRecord("libredb"), {})).rejects.toThrow(
      REFUSAL,
    );
    expect(createSSHTunnel).not.toHaveBeenCalled();
    expect(FakePackageProvider.opened).toEqual([]);
  });

  test("getOrCreateMetadataSession", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = POSTGRES_ONLY;
    await expect(getOrCreateMetadataSession(tunnelled("libredb"), servedEngineRecord("libredb"), {})).rejects.toThrow(
      REFUSAL,
    );
    expect(createSSHTunnel).not.toHaveBeenCalled();
    expect(FakePackageProvider.opened).toEqual([]);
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
  beforeEach(() => installServerCatalog(CATALOG));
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

  test("the factory refuses a type outside the in-process list before its provider package is asked to open", async () => {
    setEnabledProviders(["postgres"]);
    const refusal = await openRefusal(conn("libredb"));
    expect(refusal).toBeInstanceOf(DatabaseConfigError);
    expect((refusal as DatabaseConfigError).message).toBe(
      "The libredb provider is not available in this distribution of LibreDB Studio.",
    );
    expect(FakePackageProvider.opened).toEqual([]);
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

  /**
   * Installs a catalog serving LibreDB's package over the fake session and the planted package engine `acmeenabled`,
   * and one only a refused package names.
   */
  async function installPlanted(): Promise<void> {
    const fake = await fakePackageBeside();
    installServerCatalog(
      composeServerCatalog(
        [...fake.admitted, admittedFor("acme-enabled", admittedManifest("acmeenabled"))],
        [{ name: "acme-gone", version: "1.0.0", engines: ["acmegone"], code: "PROVIDER_LOAD_FAILED" }],
        fake.withRows(STUDIO_GRANT_REGISTER),
      ),
    );
  }

  test("an entry naming a served package engine enables it, alone or beside another, and one naming nothing served refuses the list by name", async () => {
    await installPlanted();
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
      'LIBREDB_ENABLED_PROVIDERS names "acmenone", which names no engine this LibreDB Studio knows, from an admitted provider package or from a refused one. List the ids of served engines, separated by commas.',
    );
    // The refusal is read on every deployment, whatever engines it serves, so it names none as an example.
    expect(enginesNamedIn(error?.message ?? "")).toEqual([]);
    expect(() => enabledProviderTypes()).toThrow(error as DatabaseConfigError);
  });

  test("an entry naming an engine only refused packages name keeps the list, enables nothing else, and its connection answers PROVIDER_UNAVAILABLE naming the codes", async () => {
    await installPlanted();
    process.env.LIBREDB_ENABLED_PROVIDERS = "libredb,acmegone";
    expect(readEnabledProviders()).toEqual({ kind: "listed", types: ["libredb", "acmegone"] });
    expect(() => assertProviderEnabled(servedEngineRecord("libredb"))).not.toThrow();
    expect(() => assertProviderEnabled(servedEngineRecord("acmeenabled"))).toThrow(
      "The acmeenabled provider is not available in this distribution of LibreDB Studio.",
    );

    const refusal = await openRefusal(conn("acmegone"));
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

describe("a recorded choice, the server's reading of the variable made once at its start", () => {
  beforeEach(() => installServerCatalog(CATALOG));
  afterEach(() => {
    forgetServerCatalog();
    forgetEngineChoice();
    forgetEnabledProviders();
  });

  test("an entry no engine has is left out of the list and refuses no other", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres,nosuch";
    recordEngineChoice({ source: "variable", types: ["postgres"], unknown: ["nosuch"] });
    expect(enabledProviderTypes()).toEqual(["postgres"]);
  });

  test("with no entry known every open is refused with the sentence naming the first", () => {
    recordEngineChoice({ source: "variable", types: [], unknown: ["nosuch", "another"] });
    expect(() => enabledProviderTypes()).toThrow(
      'LIBREDB_ENABLED_PROVIDERS names "nosuch", which names no engine this LibreDB Studio knows, from an admitted provider package or from a refused one. List the ids of served engines, separated by commas.',
    );
    expect(readEnabledProviders().kind).toBe("refused");
  });

  test("with no entry at all every open is refused with the sentence for a list of none", () => {
    recordEngineChoice({ source: "variable", types: [], unknown: [] });
    expect(() => enabledProviderTypes()).toThrow(
      "LIBREDB_ENABLED_PROVIDERS is set but lists no connection type id. Leave it unset to enable every provider.",
    );
  });

  test("a choice that narrows nothing enables every engine, and the variable is not read again", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres";
    recordEngineChoice({ source: "none" });
    expect(enabledProviderTypes()).toBeNull();
  });

  const STORED = { source: "stored", version: 3, digest: "a".repeat(64), newEngines: [], absent: [] } as const;

  test("a saved choice lists its engines, whatever the variable holds by now", () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "nosuch";
    recordEngineChoice({ ...STORED, types: ["postgres"] });
    expect(enabledProviderTypes()).toEqual(["postgres"]);
  });

  test("a saved choice that leaves no engine on this server refuses every open, naming the choice and not the variable", () => {
    recordEngineChoice({ ...STORED, types: [], absent: ["@acme/provider-gone"] });
    expect(() => enabledProviderTypes()).toThrow(
      "No engine of the saved choice is on this server, so no connection can be opened. An administrator chooses the engines under Admin, Engines.",
    );
    expect(readEnabledProviders()).toMatchObject({ kind: "refused", error: { code: "CONFIG_ERROR" } });
  });

  test.each([
    { source: "governance" },
    { source: "browser-storage" },
    { source: "store-unreadable", sentence: "down", attempts: 6 },
    { source: "choice-unreadable", version: 3, digest: null, refusals: [] },
  ] as const)("$source enables every engine", (choice) => {
    recordEngineChoice(choice);
    expect(enabledProviderTypes()).toBeNull();
  });

  test("the in-process set is asked before the record", () => {
    setEnabledProviders(["libredb"]);
    recordEngineChoice({ source: "none" });
    expect(enabledProviderTypes()).toEqual(["libredb"]);
  });
});

describe("unset changes nothing", () => {
  beforeEach(() => installServerCatalog(CATALOG));
  afterEach(() => forgetServerCatalog());

  test("a listed type is opened", async () => {
    process.env.LIBREDB_ENABLED_PROVIDERS = "postgres,libredb";
    expect(await openRefusal(conn("libredb"))).toBeNull();
    expect(FakePackageProvider.opened).toHaveLength(1);
  });

  test("a type a set list excludes is opened when the variable is unset", async () => {
    expect(await openRefusal(conn("libredb"))).toBeNull();
    expect(FakePackageProvider.opened).toHaveLength(1);
  });
});
