/**
 * The one served-engine resolver: an MCP statement tool serves an engine only when its engine record grants agent
 * execution, `mcp.exposable` and `mcp.statementRead`, and its statement language is the tool's. A reader of the grants
 * is passed in as well as the engine record read, so the case no shipped engine is in yet, an agent engine whose MCP
 * read row is still false, is pinned here rather than waiting for the first joiner. The reader passed in answers the
 * register's legacy rows, so the oracle is the register, never the grant reader.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import type { AgentStatementLanguageId } from "@/lib/agent/agent-manifest";
import {
  beginServerCatalogBoot,
  endServerCatalogBootUnfinished,
  forgetServerCatalog,
  type EngineRecord,
  installServerCatalog,
  servedEngineRecord,
  servedEngines,
  serverCatalogInstalled,
} from "@/lib/db/server-catalog";
import type { McpConnectionContext } from "@/lib/mcp/context";
import { mcpStatementEngines, type McpExposure } from "@/lib/mcp/tools/served-engines";
import { mcpToolInputSchemas } from "@/lib/mcp/tools";
import { registerListConnections } from "@/lib/mcp/tools/list-connections";
import { registerStatementTools } from "@/lib/mcp/tools/run-statement";
import {
  type McpStatementArm,
  McpCatalogBootUnfinishedError,
  McpCompositionOrderError,
  mcpStatementSurface,
  mcpStatementToolFor,
} from "@/lib/mcp/tools/statement-arms";
import type { DatabaseType } from "@/lib/types";
import {
  mcpPackageLanguageCatalog,
  mcpPackageSqlCatalog,
  type McpPackageSqlOptions,
} from "../../helpers/agent-package-catalog";
import { servingCommittedPackages, servingCommittedPackagesBeside } from "../../helpers/committed-package-catalog";
import { plantedEngineId } from "../../helpers/generator-engine";
import { acmereadData } from "../../helpers/declared-agent-language";
import { RUN_READ_QUERY_TYPES } from "../../helpers/run-read-query";
import {
  legacyRegisterEngines,
  legacyRegisterTable,
  legacyStatementLanguageTable,
} from "../../helpers/legacy-register";
import {
  admittedFor,
  admittedManifest,
  craftedCatalog,
  packageRow,
  withCatalog,
  withEngineRecord,
  withLoosestClaims,
} from "../../helpers/package-catalog";

const agentExecution = legacyRegisterEngines("agentExecution");
const exposable = legacyRegisterTable("exposable");
const statementRead = legacyRegisterTable("statementRead");
const statementLanguage = legacyStatementLanguageTable();

type Exposed = ReturnType<McpExposure>;

/** The register's legacy rows of the four claims, read as a reader of an engine record's grants. */
const SHIPPED: McpExposure = (engine) => {
  const type = engine.id as string as DatabaseType;
  return {
    agentExecution: agentExecution.includes(type),
    exposable: exposable[type],
    statementRead: statementRead[type],
    statementLanguage: statementLanguage[type],
  };
};

/** `SHIPPED` with `member` of engine `target` read as `value`, every other engine and member as it is. */
const withRow =
  <M extends keyof Exposed>(member: M, target: DatabaseType, value: Exposed[M]): McpExposure =>
  (engine) =>
    engine.id === target ? { ...SHIPPED(engine), [member]: value } : SHIPPED(engine);

/** The engines `arm` serves, as text, or none where no arm is declared. */
const typesOf = (arm: McpStatementArm | null | undefined): readonly string[] => arm?.types ?? [];

/** The engines `language`'s tool serves, as text: the served records' ids, read through `exposure` where one is passed. */
const servedIds = (language: AgentStatementLanguageId, exposure?: McpExposure): readonly string[] =>
  (exposure === undefined
    ? mcpStatementEngines(language)
    : mcpStatementEngines(language, servedEngines(), exposure)
  ).map((engine) => engine.id);
const SHIPPED_TYPES = Object.keys(statementRead) as DatabaseType[];
const LANGUAGES = [...new Set(Object.values(statementLanguage))].filter(
  (language): language is AgentStatementLanguageId => language !== null,
);

/** The four records, each read on its own: what the resolver must agree with. */
const servedByRecords = (type: DatabaseType): boolean =>
  agentExecution.includes(type) && exposable[type] && statementRead[type] && statementLanguage[type] !== null;

/** A closed engine a flip of its MCP read row alone would open. */
const opensWhenFlipped = (type: DatabaseType): boolean =>
  !statementRead[type] && agentExecution.includes(type) && exposable[type];

const symmetricDifference = (a: readonly string[], b: readonly string[]): string[] => [
  ...a.filter((type) => !b.includes(type)),
  ...b.filter((type) => !a.includes(type)),
];

/**
 * The PostgreSQL and LibreDB provider packages: LibreDB's, served by its package since its move (#3182), the subject a
 * crafted grant below changes, and PostgreSQL's, which a crafted grant leaves as it is, the vacuity witness the served
 * set keeps since PostgreSQL moved into its package (#3177).
 */
const SERVING_POSTGRES = servingCommittedPackages("provider-postgres", "provider-libredb");

/**
 * LibreDB's statement language, its provider package's data since its move (#3182): a language the module languages'
 * union does not name, read as one by the readers below.
 */
const LIBREDBKV = "libredbkv" as AgentStatementLanguageId;

describe("mcpStatementEngines", () => {
  test("answers the served records themselves, each the one its id keys in the served map", async () => {
    // LibreDB's language, under the catalog serving its provider package (#3182).
    await withCatalog(SERVING_POSTGRES, () => {
      const served = servedEngines();
      const engines = mcpStatementEngines(LIBREDBKV);
      expect(engines.length).toBeGreaterThan(0);
      expect(engines.filter((engine) => served.get(engine.id) !== engine)).toEqual([]);
    });
  });

  test("RUN_READ_QUERY_TYPES is exactly the SQL engines every exposure record lets through", () => {
    expect<readonly string[]>(RUN_READ_QUERY_TYPES).toEqual(servedIds("sql"));
    expect<readonly string[]>(RUN_READ_QUERY_TYPES).toEqual(
      agentExecution.filter((type) => exposable[type] && statementRead[type] && statementLanguage[type] === "sql"),
    );
  });

  // A row that opens one engine moves no other: flipping one engine's MCP statement read row, in a copy of the
  // shipped records, changes that engine's language's served set alone, and only by that engine.
  test.each(SHIPPED_TYPES.filter((type) => statementLanguage[type] !== null))(
    "flipping %s's MCP read row moves only its own language's served set, and only by it",
    (type) => {
      const flipped = withRow("statementRead", type, !statementRead[type]);
      const own = statementLanguage[type];
      for (const language of LANGUAGES) {
        const before = servedIds(language);
        const after = servedIds(language, flipped);
        if (language !== own) expect(after).toEqual(before);
        else
          expect(symmetricDifference(before, after)).toEqual(
            servedByRecords(type) || opensWhenFlipped(type) ? [type] : [],
          );
      }
    },
  );

  test("reads the engine records when no reader is passed", () => {
    for (const language of LANGUAGES) {
      expect(servedIds(language)).toEqual(servedIds(language, SHIPPED));
    }
  });

  // The four records read directly, never through the resolver: an engine is served in its own language exactly when
  // agent mode executes on it, MCP is offered it and its MCP read row opens it.
  test("serves each engine in its own language, exactly where the four records allow it", () => {
    for (const type of SHIPPED_TYPES) {
      const language = statementLanguage[type];
      if (language === null) continue;
      expect(servedIds(language).includes(type)).toBe(servedByRecords(type));
    }
  });

  // LibreDB, served by its provider package (#3182), in its own language's arm, each claim read through an exposure of
  // its record's grants with one member changed: its legacy register row was read before its move.
  /** The record's grants of the installed catalog, with `member` of LibreDB's read as `value`. */
  const grantedWith =
    <M extends keyof Exposed>(member: M, value: Exposed[M]): McpExposure =>
    (engine) =>
      engine.id === "libredb" ? { ...engine.grants, [member]: value } : engine.grants;

  test("an agent engine whose MCP read row is false is not served, though every other record lets it through", async () => {
    await withCatalog(SERVING_POSTGRES, () => {
      const libredb = servedEngines().get("libredb");
      expect(libredb?.grants.exposable).toBe(true);
      expect(libredb?.grants.agentExecution).toBe(true);
      expect(servedIds(LIBREDBKV, grantedWith("statementRead", false))).toEqual(
        servedIds(LIBREDBKV).filter((type) => type !== "libredb"),
      );
    });
  });

  test("an engine MCP is not offered for is not served, whatever its MCP read row says", async () => {
    await withCatalog(SERVING_POSTGRES, () => {
      expect(servedIds(LIBREDBKV, grantedWith("exposable", false))).not.toContain("libredb");
    });
  });

  test("an engine agent mode does not execute on is not served, whatever its rows say", async () => {
    await withCatalog(SERVING_POSTGRES, () => {
      expect(servedIds(LIBREDBKV, grantedWith("agentExecution", false))).not.toContain("libredb");
    });
  });

  test("the gate reads the engine record's grants: an engine whose record grants exposure is served, and one whose record does not is not", async () => {
    // LibreDB's package's grants, read under the catalog serving it: what each crafted grant below differs from.
    await withCatalog(SERVING_POSTGRES, () => {
      expect(servedIds(LIBREDBKV)).toContain("libredb");
    });

    // One crafted grant at a time on LibreDB, served by its provider package (#3182). PostgreSQL's package stays as it
    // is for the vacuity check.
    for (const grants of [{ exposable: false }, { statementRead: false }]) {
      // oxlint-disable-next-line no-await-in-loop -- each crafted catalog is installed and forgotten before the next.
      await withCatalog(craftedCatalog({ libredb: grants }, {}, SERVING_POSTGRES), () => {
        expect(servedIds(LIBREDBKV)).not.toContain("libredb");
        // Vacuity: an engine the crafted catalog leaves as it is is still served.
        expect(servedIds("sql")).toContain("postgres");
      });
    }
    expect(serverCatalogInstalled()).toBe(false);
  });

  test("the served set is composed from the installed catalog, not at module load", async () => {
    // The MCP modules loaded above, with nothing installed: the bundled set, which serves no engine since LibreDB, the
    // last legacy engine, moved into its provider package (#3182). LibreDB's package is the subject, and PostgreSQL's
    // package, in the SQL arm, the vacuity check.
    const bundled = mcpStatementSurface();
    expect(typesOf(bundled.arms[LIBREDBKV])).not.toContain("libredb");
    const name = await withCatalog(SERVING_POSTGRES, () => {
      const served = mcpStatementSurface();
      expect(typesOf(served.arms[LIBREDBKV])).toContain("libredb");
      expect<string | null>(mcpStatementToolFor("libredb")).toBe("run_libredb_read");
      const displayName = servedEngineRecord("libredb").displayName;
      expect(served.arms[LIBREDBKV]?.description).toContain(`Runs on ${displayName};`);
      return displayName;
    });
    await withCatalog(craftedCatalog({ libredb: { exposable: false } }, {}, SERVING_POSTGRES), () => {
      const installed = mcpStatementSurface();
      expect(typesOf(installed.arms[LIBREDBKV])).not.toContain("libredb");
      expect(mcpStatementToolFor("libredb")).toBeNull();
      expect(installed.arms[LIBREDBKV]?.description ?? "").not.toContain(`Runs on ${name};`);
      // Vacuity: an engine the crafted catalog leaves as it is is still served.
      expect(typesOf(installed.arms.sql)).toContain("postgres");
      expect(mcpStatementToolFor("postgres")).toBe("run_read_query");
      // One composition per installed catalog.
      expect(mcpStatementSurface()).toBe(installed);
    });
    // Forgotten, as a new process would: the bundled set again, the one composed before.
    expect(mcpStatementSurface()).toBe(bundled);
    expect(typesOf(mcpStatementSurface().arms[LIBREDBKV])).not.toContain("libredb");
  });

  test("reading the served set before the catalog's install is a named host defect", () => {
    const server = { registerTool: () => {} } as unknown as McpServer;
    const reads: ReadonlyArray<readonly [string, () => unknown]> = [
      ["mcpStatementSurface", () => mcpStatementSurface()],
      ["mcpToolInputSchemas", () => mcpToolInputSchemas()],
      ["mcpStatementToolFor", () => mcpStatementToolFor("postgres")],
      ["registerStatementTools", () => registerStatementTools(server, {} as McpConnectionContext)],
    ];
    beginServerCatalogBoot();
    try {
      for (const [name, read] of reads) {
        let thrown: unknown;
        try {
          read();
        } catch (error) {
          thrown = error;
        }
        expect([name, thrown]).toEqual([name, expect.any(McpCompositionOrderError)]);
        expect((thrown as Error).name).toBe("McpCompositionOrderError");
        expect((thrown as Error).message).toBe(
          "MCP's statement tools were read while the server's engine catalog was still being composed at boot. Boot installs the catalog before the server serves any request, so this read is a defect of Studio's own composition order.",
        );
      }
      // The install ends the boot: each read answers.
      installServerCatalog(craftedCatalog({}, {}, SERVING_POSTGRES));
      expect(typesOf(mcpStatementSurface().arms.sql)).toContain("postgres");
      expect(Object.keys(mcpToolInputSchemas())).toContain("run_read_query");
      expect(mcpStatementToolFor("postgres")).toBe("run_read_query");
      expect(registerStatementTools(server, {} as McpConnectionContext)).toBeUndefined();
    } finally {
      forgetServerCatalog();
    }
    // Nothing installed and no boot begun: the bundled set, no defect. PostgreSQL is served from its provider package
    // since #3177, so the bundled set does not hold it.
    expect(typesOf(mcpStatementSurface().arms.sql)).not.toContain("postgres");
  });

  test("reading the served set after a boot that ended by an error names the unfinished boot, not composition order", () => {
    const server = { registerTool: () => {} } as unknown as McpServer;
    const reads: ReadonlyArray<readonly [string, () => unknown]> = [
      ["mcpStatementSurface", () => mcpStatementSurface()],
      ["mcpToolInputSchemas", () => mcpToolInputSchemas()],
      ["mcpStatementToolFor", () => mcpStatementToolFor("postgres")],
      ["registerStatementTools", () => registerStatementTools(server, {} as McpConnectionContext)],
    ];
    beginServerCatalogBoot();
    endServerCatalogBootUnfinished();
    try {
      for (const [name, read] of reads) {
        let thrown: unknown;
        try {
          read();
        } catch (error) {
          thrown = error;
        }
        expect([name, thrown]).toEqual([name, expect.any(McpCatalogBootUnfinishedError)]);
        expect((thrown as Error).name).toBe("McpCatalogBootUnfinishedError");
        expect((thrown as Error).message).toBe(
          "MCP's statement tools were read after the server's engine catalog's boot began and did not finish: the boot ended by an error before it installed the catalog, so no statement tool is served.",
        );
      }
    } finally {
      forgetServerCatalog();
    }
  });

  test("list_connections' output schema is built once per statement surface, so every request on one surface reads the same object", async () => {
    /** The output schema one request's registration of list_connections hands the server. */
    const outputSchemaOfOneRequest = (): unknown => {
      const registered: unknown[] = [];
      const server = {
        registerTool: (_name: string, config: { readonly outputSchema?: unknown }) => {
          registered.push(config.outputSchema);
        },
      } as unknown as McpServer;
      registerListConnections(server, {} as McpConnectionContext);
      expect(registered).toHaveLength(1);
      return registered[0];
    };
    const bundled = outputSchemaOfOneRequest();
    expect(bundled).toBeDefined();
    expect(outputSchemaOfOneRequest()).toBe(bundled);
    await withCatalog(craftedCatalog({}), () => {
      const installed = outputSchemaOfOneRequest();
      // A new surface, a schema of its own; one per surface.
      expect(installed).not.toBe(bundled);
      expect(outputSchemaOfOneRequest()).toBe(installed);
    });
  });

  test("the served set reads the record's execution profile offer, not its source", async () => {
    // A record that offers neither execution profiles nor a read-only statement session: the SQL arm also serves a
    // record that holds read query forms through its read-only statement session, so the record withdraws both.
    const catalog = withEngineRecord(craftedCatalog({}, {}, SERVING_POSTGRES), "libredb", (engine) => ({
      ...engine,
      offers: Object.freeze({ ...engine.offers, executionProfiles: false, readOnlyStatements: false }),
    }));
    await withCatalog(catalog, () => {
      // LibreDB's package record, withdrawing both offers: a legacy record stood here before its move (#3182).
      expect(servedEngines().get("libredb")?.source.package).not.toBeNull();
      expect(servedIds(LIBREDBKV)).not.toContain("libredb");
      expect(typesOf(mcpStatementSurface().arms[LIBREDBKV])).not.toContain("libredb");
      expect(mcpStatementToolFor("libredb")).toBeNull();
      // Vacuity: a record that keeps the offer is served, PostgreSQL's package's since #3177.
      expect(servedIds("sql")).toContain("postgres");
    });
  });

  test("a package engine a row grants every MCP statement claim is served by no statement tool while it states no read query forms", async () => {
    for (const honours of [[], ["readOnly"]]) {
      // oxlint-disable-next-line no-await-in-loop -- each variant installs the one server catalog, one after the other
      await sqlPackageServedByNoTool(honours);
    }
  });

  /**
   * A package engine granted `sql`, every MCP statement claim and agent execution, whose package honours `honours` and
   * whose declaration states no read query forms: no statement tool serves it, since run_read_query serves a package's
   * engine only where its record holds read query forms, whether or not its package takes a read-only execute.
   */
  async function sqlPackageServedByNoTool(honours: readonly string[]): Promise<void> {
    const pkg = admittedFor("acme-served", admittedManifest("acmeserved", withLoosestClaims, honours));
    // Beside PostgreSQL's provider package, the vacuity witness since #3177.
    const catalog = servingCommittedPackagesBeside(
      [pkg],
      [
        packageRow(pkg, "acmeserved", {
          agentExecution: true,
          exposable: true,
          statementRead: true,
          statementLanguage: "sql",
          agentCredentialRequired: false,
          readRootsRequired: false,
        }),
      ],
      "provider-postgres",
    );
    await withCatalog(catalog, () => {
      // The premise: every grant the served set reads lets the engine through, and only the offer keeps it out.
      const engine = servedEngines().get("acmeserved");
      expect(engine?.grants).toMatchObject({
        agentExecution: true,
        exposable: true,
        statementRead: true,
        statementLanguage: "sql",
      });
      expect(engine?.offers.executionProfiles).toBe(false);
      expect(engine?.offers.readOnlyStatements).toBe(honours.includes("readOnly"));
      expect(engine?.readQueryForms).toBeNull();
      for (const language of LANGUAGES) expect(servedIds(language)).not.toContain("acmeserved");
      for (const arm of Object.values(mcpStatementSurface().arms)) expect(typesOf(arm)).not.toContain("acmeserved");
      expect(mcpStatementToolFor("acmeserved" as DatabaseType)).toBeNull();
      // Vacuity: the installed catalog's PostgreSQL package's engine is served.
      expect(servedIds("sql")).toContain("postgres");
    });
    expect(serverCatalogInstalled()).toBe(false);
  }

  test("each condition the SQL arm reads of a package's record, failed alone, leaves it served by no statement tool", async () => {
    const id = plantedEngineId();
    const plant: McpPackageSqlOptions = { id, statements: `a SELECT, or a planted ${randomUUID()}` };
    const sqlServed = (exposure?: McpExposure) => servedIds("sql", exposure).includes(id);
    // The premise: every condition holds, and the SQL arm serves it.
    await withCatalog(mcpPackageSqlCatalog(plant), () => {
      expect(sqlServed()).toBe(true);
      expect(mcpStatementToolFor(id as DatabaseType)).toBe("run_read_query");
      // Another granted language: the SQL arm reads the grant, so it is not served there.
      const otherLanguage: McpExposure = (engine) =>
        engine.id === id ? { ...engine.grants, statementLanguage: "mongo" } : engine.grants;
      expect(sqlServed(otherLanguage)).toBe(false);
    });

    const variants: ReadonlyArray<readonly [string, McpPackageSqlOptions]> = [
      ["no read query forms stated", { ...plant, statements: null }],
      ["forms under a grammar no register row reviewed", { ...plant, row: { grammarSha256: null } }],
      ["a package that takes no read-only execute", { ...plant, honours: [] }],
      ["statementRead not granted", { ...plant, row: { statementRead: false } }],
      ["exposable not granted", { ...plant, row: { exposable: false } }],
      ["agentExecution not granted", { ...plant, row: { agentExecution: false } }],
    ];
    for (const [label, variant] of variants) {
      // oxlint-disable-next-line no-await-in-loop -- each variant installs the one server catalog, one after the other
      await withCatalog(mcpPackageSqlCatalog(variant), () => {
        expect([label, sqlServed()]).toEqual([label, false]);
        expect([label, mcpStatementToolFor(id as DatabaseType)]).toEqual([label, null]);
        for (const arm of Object.values(mcpStatementSurface().arms)) {
          expect([label, typesOf(arm).includes(id)]).toEqual([label, false]);
        }
      });
    }

    // A row requiring an agent credential is served, as a legacy record granted the same claims is.
    const credentialed: McpPackageSqlOptions = {
      ...plant,
      declare: (engine) => {
        engine.mcp = { ...engine.mcp, agentCredentialRequired: true };
      },
      row: {
        agentCredentialRequired: true,
        agentCredentialForm: null,
        agentCredential: { form: "pair", supersededBy: [] },
      },
    };
    await withCatalog(mcpPackageSqlCatalog(credentialed), () => {
      expect(servedEngines().get(id)?.grants.agentCredentialRequired).toBe(true);
      expect(sqlServed()).toBe(true);
    });
  });

  test("a package engine granted exposure by its row is served", async () => {
    const data = acmereadData("acmemcpservedql", "run_acmemcpserved_read");
    const plant = { id: "acmemcpserved", data } as const;
    const language = data.name as AgentStatementLanguageId;
    await withCatalog(mcpPackageLanguageCatalog(plant), () => {
      const engine = servedEngines().get(plant.id);
      // The premise: a package's record, which offers no execution profile, and takes a read-only execute.
      expect(engine?.offers).toMatchObject({ executionProfiles: false, readOnlyStatements: true });
      expect(servedIds(language)).toEqual([plant.id]);
      expect(mcpStatementEngines(language)[0]).toBe(engine as EngineRecord);
      const surface = mcpStatementSurface();
      expect(typesOf(surface.arms[language])).toEqual([plant.id]);
      expect<string | undefined>(surface.arms[language]?.tool).toBe(data.agent?.mcp?.tool);
      expect<string | null | undefined>(mcpStatementToolFor(plant.id as DatabaseType)).toBe(data.agent?.mcp?.tool);
      // One composition per installed catalog.
      expect(mcpStatementSurface()).toBe(surface);
      // Vacuity: the installed catalog's legacy engines are served as before.
      expect(servedIds("sql")).toEqual(RUN_READ_QUERY_TYPES);
    });
    expect(serverCatalogInstalled()).toBe(false);

    // A row requiring an agent credential is served as a legacy record granted the same claims is: its connection takes
    // one in the form its row grants (the row's null reads as pair), which a package's read-only sessions open as, so
    // its record stays exposable and its language's tool names it.
    const credentialed: Parameters<typeof mcpPackageLanguageCatalog>[0] = {
      ...plant,
      declare: (engine) => {
        engine.policy = { ...engine.policy, agentCredentialForm: "pair" };
        engine.connection = { ...engine.connection, agentCredential: { form: "pair", supersededBy: [] } };
        engine.mcp = { ...engine.mcp, agentCredentialRequired: true };
      },
      row: {
        agentCredentialRequired: true,
        agentCredentialForm: null,
        agentCredential: { form: "pair", supersededBy: [] },
      },
    };
    await withCatalog(mcpPackageLanguageCatalog(credentialed), () => {
      expect(servedEngines().get(plant.id)?.grants).toMatchObject({ exposable: true, agentCredentialRequired: true });
      expect(servedIds(language)).toEqual([plant.id]);
      expect<string | null>(mcpStatementToolFor(plant.id as DatabaseType)).toBe(data.agent?.mcp?.tool as string);
    });

    // Each other condition the served set reads of a package's record, failed alone, leaves it served by no tool.
    const variants: ReadonlyArray<readonly [string, Parameters<typeof mcpPackageLanguageCatalog>[0]]> = [
      ["a package that takes no read-only execute", { ...plant, honours: [] }],
    ];
    for (const [label, variant] of variants) {
      // oxlint-disable-next-line no-await-in-loop -- each variant installs the one server catalog, one after the other
      await withCatalog(mcpPackageLanguageCatalog(variant), () => {
        // The premise: every grant MCP's exposure reads still lets the engine through.
        expect([label, servedEngines().get(plant.id)?.grants]).toEqual([
          label,
          expect.objectContaining({
            agentExecution: true,
            exposable: true,
            statementRead: true,
            statementLanguage: data.name,
          }),
        ]);
        expect([label, servedIds(language)]).toEqual([label, []]);
        expect([label, mcpStatementToolFor(plant.id as DatabaseType)]).toEqual([label, null]);
      });
    }
  });

  test("a package engine whose row requires read roots is served by its language's tool as one whose row requires none", async () => {
    // Its read-only statement session is handed the seed's read roots, and MCP's open refuses a connection that
    // declares none (assertReadRootsWhereRequired in src/lib/mcp/context.ts), as for a legacy record so granted.
    const id = plantedEngineId();
    const sql: McpPackageSqlOptions = { id, statements: `a SELECT, or a planted ${randomUUID()}` };
    for (const readRootsRequired of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop -- each variant installs the one server catalog, one after the other
      await withCatalog(mcpPackageSqlCatalog({ ...sql, row: { readRootsRequired } }), () => {
        expect(servedEngines().get(id)?.grants.readRootsRequired).toBe(readRootsRequired);
        expect([readRootsRequired, servedIds("sql").includes(id)]).toEqual([readRootsRequired, true]);
        expect([readRootsRequired, mcpStatementToolFor(id as DatabaseType)]).toEqual([
          readRootsRequired,
          "run_read_query",
        ]);
      });
    }
    const data = acmereadData("acmemcpservedql", "run_acmemcpserved_read");
    const language = data.name as AgentStatementLanguageId;
    for (const readRootsRequired of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop -- each variant installs the one server catalog, one after the other
      await withCatalog(mcpPackageLanguageCatalog({ id: "acmemcpserved", data, row: { readRootsRequired } }), () => {
        expect(servedEngines().get("acmemcpserved")?.grants.readRootsRequired).toBe(readRootsRequired);
        expect([readRootsRequired, servedIds(language)]).toEqual([readRootsRequired, ["acmemcpserved"]]);
        expect<unknown>(mcpStatementToolFor("acmemcpserved" as DatabaseType)).toBe(data.agent?.mcp?.tool);
      });
    }
  });

  test("a package engine whose row grants one session is served by its language's tool, as every legacy one-session engine granted the same claims is", async () => {
    // The legacy answer, read engine-neutrally: every legacy record whose connections serve one session is served by
    // its language's tool wherever its four MCP grants let it through, since its statements go through a provider of
    // their own, beside the editor's.
    // Read under the catalog serving LibreDB's provider package, the one-session engine a legacy record was until its
    // move (#3182).
    await withCatalog(SERVING_POSTGRES, () => {
      const oneSession = [...servedEngines().values()].filter((engine) => engine.grants.servesOneSession !== null);
      const granted = oneSession.filter(
        (engine) =>
          engine.grants.agentExecution &&
          engine.grants.exposable &&
          engine.grants.statementRead &&
          engine.grants.statementLanguage !== null,
      );
      // Vacuity: some one-session engine is granted every claim.
      expect(granted.length).toBeGreaterThan(0);
      for (const engine of granted) {
        const language = engine.grants.statementLanguage as AgentStatementLanguageId;
        expect([engine.id, servedIds(language).includes(engine.id)]).toEqual([engine.id, true]);
      }
    });

    // A package engine granted the same claims and one session is served alike, through its read-only statement
    // session, which opens beside its editor's.
    const data = acmereadData("acmemcponeql", "run_acmemcpone_read");
    const plant = { id: "acmemcpone", data, row: { servesOneSession: "One session per connection." } } as const;
    const language = data.name as AgentStatementLanguageId;
    await withCatalog(mcpPackageLanguageCatalog(plant), () => {
      const engine = servedEngines().get(plant.id);
      expect(engine?.grants.servesOneSession).toBe("One session per connection.");
      expect(servedIds(language)).toEqual([plant.id]);
      expect(typesOf(mcpStatementSurface().arms[language])).toEqual([plant.id]);
      expect<string | null | undefined>(mcpStatementToolFor(plant.id as DatabaseType)).toBe(data.agent?.mcp?.tool);
    });
    expect(serverCatalogInstalled()).toBe(false);
  });
});
