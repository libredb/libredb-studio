/**
 * The MCP server's tests' in-process SQL engine: two provider packages planted in a scratch providers directory and
 * admitted through Studio's own boot admission (tests/helpers/package-session-fixture.ts), so a seed file entry of their
 * engines is listed and read through the real MCP handler as a bundled engine's would be, with no engine Studio ships
 * standing in.
 *
 * - The SQL engine (`PLANTED_SQL_ENGINE`): the loosest claims, so its statement language is `sql`; host paging; its read
 *   query forms; its package honours `readOnly`. Its register row grants `sql` under the digest of the grammar it
 *   declares, agent execution and every MCP claim, and refuses no file access, so `run_read_query` reads it.
 * - The file engine (`PLANTED_FILE_ENGINE`): the same, and it opens a local file; its row reads the file-access posture
 *   and grants a refusal sentence generated at run time, so a seed another role can use is unavailable to MCP and an
 *   open of it for any caller is refused with that sentence.
 *
 * Each engine's display name holds a marker generated at run time, so a test reads it from the record (`sql.record`)
 * and never writes a literal copy. A package's functions each call the hook a test sets (`setHooks`), and
 * `servePlantedSql` sets the four a read needs; a function whose hook no test set throws a TypeError, so a call a case
 * did not expect fails it. Admission installs the server catalog the packages compose; the test's `afterAll` forgets it
 * (`forgetServerCatalog`) and removes the scratch directory (`removeScratch`). The rows of `others` are not granted,
 * so a package a test admits beside these has no register row.
 */
import { randomUUID } from "node:crypto";
import type { RegisterGrants } from "@libredb/grant-register";
import { type ExecuteAnswer, type ExecuteRequest, rowsSource, type TreeRequest } from "@libredb/provider-sdk/calls";
import type { EngineRecord } from "@/lib/db/server-catalog";
import type { CommittedPackages } from "./committed-package-catalog";
import type { DatabaseType } from "@/lib/types";
import { opensLocalFile, withHostPaging, withLoosestClaims, withReadQueryForms } from "./package-catalog";
import { admitSessionPackages, declaredGrammarSha256, type SessionPackage, setHooks } from "./package-session-fixture";

/**
 * The planted engines' ids. Typed as a `DatabaseType` once here, since Studio's type-id union names only the engines it
 * ships and the MCP readers a test calls take that type; the id names no engine Studio ships.
 */
const PLANTED_SQL_ENGINE = "acmemcpsqlseed" as DatabaseType;
const PLANTED_FILE_ENGINE = "acmemcpfileseed" as DatabaseType;

/** The SQL package: the loosest claims, host paging, and read query forms whose statements are a run time marker. */
const SQL_PACKAGE: SessionPackage = {
  name: "acme-mcp-sql-seed",
  engine: PLANTED_SQL_ENGINE,
  honours: ["readOnly"],
  // The loosest claims request the monitoring panels, which admission takes only where the package offers them; the
  // object tree is offered so inspect_schema reads the tables a test states.
  offered: ["monitoring.panel", "objects.tree"],
  edit: (engine) => {
    withLoosestClaims(engine);
    // One handle per file is a claim the rows below do not grant.
    engine.policy = { ...engine.policy, singleWriterFile: false };
    withHostPaging()(engine);
    withReadQueryForms(`a SELECT, or a planted ${randomUUID()}`)(engine);
    (engine as Record<string, unknown>).displayName = `Acme SQL ${randomUUID()}`;
  },
};

/** The file package: the SQL package's engine, opening a local file. */
const FILE_PACKAGE: SessionPackage = {
  ...SQL_PACKAGE,
  name: "acme-mcp-file-seed",
  engine: PLANTED_FILE_ENGINE,
  edit: (engine) => {
    SQL_PACKAGE.edit?.(engine);
    opensLocalFile(engine);
    (engine as Record<string, unknown>).displayName = `Acme File ${randomUUID()}`;
  },
};

/** The grants both rows give: `sql` under the declared grammar, agent execution and every MCP claim. */
function sqlRow(pkg: SessionPackage): Partial<RegisterGrants> {
  return {
    agentExecution: true,
    exposable: true,
    statementRead: true,
    statementLanguage: "sql",
    agentCredentialRequired: false,
    readRootsRequired: false,
    grammarSha256: declaredGrammarSha256(pkg),
  };
}

/** A planted engine as the installed catalog holds it. */
interface PlantedEngine {
  readonly id: DatabaseType;
  readonly record: EngineRecord;
}

/** The two planted engines, and the refusal sentence the file engine's row grants. */
export interface PlantedMcpSqlSeeds {
  readonly sql: PlantedEngine;
  readonly file: PlantedEngine;
  readonly fileRefusal: string;
}

/**
 * Writes the two planted packages, and `others`, into the providers directory `providers`, admits them through boot
 * admission and installs the catalog they compose, with the committed packages `beside` served in it where a case
 * names them (`admitSessionPackages`); answers the planted engines as that catalog holds them.
 *
 * @throws {Error} From `admitSessionPackages`, naming a package admission refuses.
 */
export async function plantMcpSqlSeeds(
  providers: string,
  others: readonly SessionPackage[] = [],
  beside?: CommittedPackages,
): Promise<PlantedMcpSqlSeeds> {
  const fileRefusal = `A planted refusal ${randomUUID()}.`;
  const engines = await admitSessionPackages(
    providers,
    [SQL_PACKAGE, FILE_PACKAGE, ...others],
    {
      [PLANTED_SQL_ENGINE]: { ...sqlRow(SQL_PACKAGE), deniedFileAccessRefusal: null },
      [PLANTED_FILE_ENGINE]: {
        ...sqlRow(FILE_PACKAGE),
        opensLocalFile: true,
        readsFileAccessPosture: true,
        deniedFileAccessRefusal: fileRefusal,
      },
    },
    beside,
  );
  const record = (id: DatabaseType): PlantedEngine => {
    const engine = engines.get(id);
    if (engine === undefined) throw new Error(`the planted engine ${id} was not admitted`);
    return { id, record: engine };
  };
  return { sql: record(PLANTED_SQL_ENGINE), file: record(PLANTED_FILE_ENGINE), fileRefusal };
}

/** An execute answer of one result set: `columns` and `rows`, as the planted package states them. */
export function plantedRows(columns: readonly string[], rows: readonly (readonly unknown[])[]): ExecuteAnswer {
  return {
    results: [
      rowsSource(
        columns.map((name) => ({ name })),
        rows,
      ),
    ],
    warnings: [],
    executionTimeMs: 1,
    pageApplied: false,
  };
}

/**
 * Sets `engine`'s `open`, `close`, `execute` and `tree` hooks: each open answers a handle; each execute answers what
 * `answer` answers for its request, or throws what it throws; and each tree read answers what `tree` answers for its
 * request, or throws, naming the read, where the test states none. Answers each request the execute received, in
 * order.
 */
export function servePlantedSql(
  engine: DatabaseType,
  answer: (request: ExecuteRequest) => ExecuteAnswer,
  tree?: (request: TreeRequest) => unknown,
): readonly ExecuteRequest[] {
  const executes: ExecuteRequest[] = [];
  setHooks(engine, {
    open: () => Promise.resolve({ handle: {} }),
    close: () => Promise.resolve(),
    execute: (_handle: unknown, request: unknown) => {
      executes.push(request as ExecuteRequest);
      return Promise.resolve().then(() => answer(request as ExecuteRequest));
    },
    tree: (_handle: unknown, request: unknown) => {
      if (tree === undefined) {
        return Promise.reject(new Error(`the planted engine ${engine} was asked a tree read no test stated`));
      }
      return Promise.resolve().then(() => tree(request as TreeRequest));
    },
  });
  return executes;
}
