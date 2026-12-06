/**
 * The legacy bridge (src/lib/provider-host/legacy-bridge.ts; docs/providers/CONTRACT.md, clause C-50): a legacy
 * `DatabaseProvider` served as a session of console execute, cancel, endScope and transaction, its declared calls, the
 * copies it hands the provider, today's provider steps, one source per result set, the measured form of a row and the
 * page's row limit; and a provider's read-only statement path served as a read-only statement session, refused at its
 * open where the provider has none.
 *
 * Every provider here is a fake the test builds; every marker is generated at run time and no timer runs.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  BATCH_MAX_BYTES,
  type CallContext,
  checkMaintenanceFacet,
  checkMonitoringFacet,
  checkObjectsFacet,
  encodedRowBytes,
  envReader,
  type ExecuteAnswer,
  type ExecuteRequest,
  freezeData,
  type MonitoringPanelRequest,
  type ReadOnlyExecute,
  PAGE_MAX_BYTES,
  pumpPage,
  type ResultSource,
  SOURCE_CHARACTER_LIMIT,
  type TreeContainersRequest,
  type TreeCountRequest,
  type TreeDescribeManyRequest,
  type TreeDescribeRequest,
  type TreeListRequest,
  type TreeRequest,
} from "@libredb/provider-sdk/calls";
import {
  type BeginTransactionResult,
  type DatabaseProvider,
  isTransactionProvider,
  type MaintenanceDeclaration,
  narrowMaintenance,
  type ObjectReadOptions,
  type PreparedQuery,
  type ProviderCapabilities,
  type QueryPrepareOptions,
} from "@/lib/db/types";
import type { ConsoleSession } from "@/lib/provider-host/core/console";
import { hostPorts, runEditorQuery } from "@/lib/api/editor-query";
import { providerConsoleTarget } from "@/lib/api/session-target";
import { errorRecord, providerTextScrub } from "@/lib/db/operations/provider-text";
import { engineFacetsFor } from "@/lib/db/engine-facets";
import { appendedBoundNote } from "@/lib/db/utils/query-limiter";
import {
  bridgedComposedStatements,
  bridgedConsole,
  bridgedMaintenance,
  bridgedReadOnlyStatements,
  bridgedScriptUnit,
  bridgedObjectModel,
  bridgedTransactionScriptUnit,
} from "@/lib/provider-host/legacy-bridge";
import { declaredObjectModel } from "@/lib/provider-host/legacy-object-model";
import { OffsetUnsupportedError, StudioOffsetRefusal, StudioProfileRefusal } from "@/lib/db/errors";
import { RunReadAllowance } from "@/lib/db/read-allowance";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { type ExecutionUnit, splitExecutionUnits } from "@/lib/sql/statement-splitter";
import type { DatabaseType, QueryResult } from "@/lib/types";
import { createMockProvider } from "../../../helpers/mock-provider";
import { batchScriptGrammar } from "../../../helpers/planted-sql-grammar";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";

// The editor query reads the process's host core (src/lib/provider-host/instance.ts), so this file composes its own.
beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const HOUR = 3_600_000;
const marker = (): string => randomUUID();

/** The limiter's rule as a SQL provider applies it: a bound of ours, unless the text carries its own LIMIT. */
function limiter(sql: string, options: QueryPrepareOptions = {}): PreparedQuery {
  const limit = options.limit ?? 500;
  const offset = options.offset ?? 0;
  if (options.unlimited === true || /\blimit\b/i.test(sql)) return { query: sql, wasLimited: false, limit, offset };
  return { query: `${sql} LIMIT ${limit} OFFSET ${offset}`, wasLimited: true, limit, offset };
}

const resultOf = (rows: Record<string, unknown>[], more: Partial<QueryResult> = {}): QueryResult => ({
  rows,
  fields: ["n"],
  rowCount: rows.length,
  executionTime: 3,
  ...more,
});
const rowsOf = (count: number) => Array.from({ length: count }, (_, n) => ({ n: n + 1 }));

function fake(answer: QueryResult | Error, extra: Record<string, unknown> = {}): DatabaseProvider {
  return Object.assign(
    createMockProvider(),
    {
      prepareQuery: mock(limiter),
      query: mock(async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      }),
    },
    extra,
  );
}

const callsOf = (fn: unknown) => (fn as ReturnType<typeof mock>).mock.calls;

/**
 * A provider with the five transaction methods, over a session whose state the test sets through `open`: a begin opens
 * it, a COMMIT or ROLLBACK closes it, and `isInTransaction` reads it. A begin answers `begun` when given.
 */
function transactionalFake(begun?: BeginTransactionResult, extra: Record<string, unknown> = {}) {
  const fx = {
    open: false,
    provider: undefined as unknown as DatabaseProvider & {
      beginTransaction: ReturnType<typeof mock>;
      commitTransaction: ReturnType<typeof mock>;
      rollbackTransaction: ReturnType<typeof mock>;
      isInTransaction: ReturnType<typeof mock>;
      queryInTransaction: ReturnType<typeof mock>;
    },
  };
  fx.provider = Object.assign(fake(resultOf([])), {
    beginTransaction: mock(async () => {
      fx.open = true;
      return begun;
    }),
    commitTransaction: mock(async () => {
      fx.open = false;
    }),
    rollbackTransaction: mock(async () => {
      fx.open = false;
    }),
    isInTransaction: mock(() => fx.open),
    queryInTransaction: mock(async () => resultOf([])),
    ...extra,
  });
  return fx;
}

function contextOf(): CallContext {
  return { deadline: Date.now() + HOUR, signal: new AbortController().signal, env: envReader([], () => undefined) };
}

function requestOf(over: Partial<ExecuteRequest> = {}): ExecuteRequest {
  return freezeData({ statement: "SELECT n FROM t", page: { limit: 2, offset: 0 }, ...over });
}

const PAGE = { maxRows: 1_000, maxBytes: PAGE_MAX_BYTES, batchMaxBytes: BATCH_MAX_BYTES } as const;

/** The tree call of the console session the bridge serves for `provider`, built with `objectReads` where given. */
function treeOf(provider: DatabaseProvider, objectReads?: ObjectReadOptions) {
  const { tree } = (
    objectReads === undefined ? bridgedConsole(provider, {}) : bridgedConsole(provider, {}, objectReads)
  ).session;
  return tree as NonNullable<typeof tree>;
}

/** What `run` threw; a run that does not throw fails the case. */
async function failure(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("The call was expected to fail, and it answered.");
}

// Each case that serves a legacy engine through the bridge left with LibreDB's move into its provider package (#3182),
// the last engine the bridge served; the bridge goes with the legacy machinery (backlog PP398).

/** A PostgreSQL-shaped declaration in Studio's form: vacuum, analyze and reindex on a row and whole, kill on neither. */
const POSTGRES_DECLARED: Required<MaintenanceDeclaration> = {
  maintenanceOperations: ["vacuum", "analyze", "reindex", "kill"],
  maintenanceOperationSpecs: {
    vacuum: { label: "Vacuum", perEntity: true, global: true, description: "Reclaims space." },
    analyze: { label: "Analyze", perEntity: true, global: true },
    reindex: { label: "Reindex", perEntity: true, global: true, confirmation: "typed-target", kinds: ["table"] },
    kill: { label: "Terminate", perEntity: false, global: false },
  },
};

/** A provider whose connected capabilities hold `maintenance`, with `supportsMaintenance` as given. */
function connectedWith(maintenance: MaintenanceDeclaration, supportsMaintenance = true): DatabaseProvider {
  const provider = fake(resultOf([]));
  const capabilities = { ...provider.getCapabilities(), ...maintenance, supportsMaintenance } as ProviderCapabilities;
  return Object.assign(provider, { getCapabilities: () => capabilities });
}

/** Whether `value` and every object it holds are frozen. */
function deepFrozen(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  return Object.isFrozen(value) && Object.values(value).every((member) => deepFrozen(member));
}

/** Each spec of the PostgreSQL-shaped declaration in the declaration's form, as a declaration states it. */
const POSTGRES_SPECS = {
  vacuum: {
    operation: "vacuum",
    label: "Vacuum",
    perEntity: true,
    global: true,
    title: null,
    description: "Reclaims space.",
    confirmation: null,
    preview: false,
    kinds: null,
  },
  analyze: {
    operation: "analyze",
    label: "Analyze",
    perEntity: true,
    global: true,
    title: null,
    description: null,
    confirmation: null,
    preview: false,
    kinds: null,
  },
  reindex: {
    operation: "reindex",
    label: "Reindex",
    perEntity: true,
    global: true,
    title: null,
    description: null,
    confirmation: "typed-target",
    preview: false,
    kinds: ["table"],
  },
  kill: {
    operation: "kill",
    label: "Terminate",
    perEntity: false,
    global: false,
    title: null,
    description: null,
    confirmation: null,
    preview: false,
    kinds: null,
  },
} as const;

describe("bridgedMaintenance", () => {
  test("a bridged session's maintenance is the provider's declaration, narrowed through sessionMaintenance by what the connected provider still accepts", () => {
    const unchanged = bridgedMaintenance(connectedWith(POSTGRES_DECLARED), POSTGRES_DECLARED);
    const cockroachLike = narrowMaintenance(POSTGRES_DECLARED, {
      vacuum: { perEntity: false, global: true },
      reindex: { perEntity: false, global: false },
    });
    const narrowed = bridgedMaintenance(connectedWith(cockroachLike), POSTGRES_DECLARED);
    const killWithdrawn = bridgedMaintenance(
      connectedWith({ ...POSTGRES_DECLARED, maintenanceOperations: ["vacuum", "analyze", "reindex"] }),
      POSTGRES_DECLARED,
    );
    const notSupported = bridgedMaintenance(connectedWith(POSTGRES_DECLARED, false), POSTGRES_DECLARED);

    expect(unchanged).toEqual({
      maintenance: ["vacuum", "analyze", "reindex", "kill"],
      maintenanceSpecs: [POSTGRES_SPECS.vacuum, POSTGRES_SPECS.analyze, POSTGRES_SPECS.reindex, POSTGRES_SPECS.kill],
    });
    expect(deepFrozen(unchanged)).toBe(true);
    expect(narrowed).toEqual({
      maintenance: ["vacuum", "analyze", "kill"],
      maintenanceSpecs: [{ ...POSTGRES_SPECS.vacuum, perEntity: false }, POSTGRES_SPECS.analyze, POSTGRES_SPECS.kill],
    });
    expect(deepFrozen(narrowed)).toBe(true);
    expect(killWithdrawn.maintenance).toEqual(["vacuum", "analyze", "reindex"]);
    expect(notSupported).toEqual({ maintenance: [], maintenanceSpecs: [] });
    expect(POSTGRES_DECLARED.maintenanceOperations).toEqual(["vacuum", "analyze", "reindex", "kill"]);
  });

  test("a bridged session's maintenance never offers more than the declaration", () => {
    const declared: Required<MaintenanceDeclaration> = {
      maintenanceOperations: ["vacuum", "kill"],
      maintenanceOperationSpecs: {
        vacuum: { label: "Vacuum", perEntity: false, global: true },
        kill: { label: "Terminate", perEntity: false, global: false },
      },
    };
    const wider = connectedWith({
      maintenanceOperations: ["vacuum", "kill", "optimize"],
      maintenanceOperationSpecs: {
        vacuum: { label: "Vacuum", perEntity: true, global: true },
        kill: { label: "Terminate", perEntity: true, global: true },
        optimize: { label: "Optimize", perEntity: true, global: true },
      },
    });

    const maintenance = bridgedMaintenance(wider, declared);

    expect(maintenance).toEqual({
      maintenance: ["vacuum", "kill"],
      maintenanceSpecs: [{ ...POSTGRES_SPECS.vacuum, description: null, perEntity: false }, POSTGRES_SPECS.kill],
    });
  });
});

/** A provider whose read-only statement path answers `answer`, beside a plain path that is never to be called. */
function readOnlyFake(answer: QueryResult | Error) {
  const queryReadOnly = mock<(...args: unknown[]) => Promise<QueryResult>>(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { provider: fake(resultOf([]), { queryReadOnly }), queryReadOnly };
}

function readOnlyRequest(readOnly: ReadOnlyExecute, statement = `SELECT ${marker()}`): ExecuteRequest {
  return freezeData({ statement, page: { unlimited: true }, readOnly });
}

describe("bridgedReadOnlyStatements", () => {
  test("a read-only statement session runs the provider's queryReadOnly with the request's rows, bytes and mode and the open's timeout and read allowance, and never its plain query", async () => {
    const result = resultOf(rowsOf(3), {
      resultSets: [
        { rows: rowsOf(3), fields: ["n"] },
        { rows: [{ m: 9 }], fields: ["m"] },
      ],
      warnings: [{ message: marker() }],
    });
    const { provider, queryReadOnly } = readOnlyFake(result);
    const readAllowance = new RunReadAllowance(5);
    const open = { type: "libredb" as const, statementTimeoutMs: 1_234, readAllowance };
    const bridged = bridgedReadOnlyStatements(provider, open);
    const statement = `SELECT ${marker()}`;

    const answer = await bridged.session.execute(
      readOnlyRequest({ budget: { maxRows: 7, maxBytes: 4_096 }, mode: "estimate-plan" }, statement),
      contextOf(),
    );

    expect(callsOf(queryReadOnly)).toEqual([
      [
        statement,
        { statementTimeoutMs: 1_234, maxResultRows: 7, maxResultBytes: 4_096, readAllowance },
        "estimate-plan",
      ],
    ]);
    const [, budget] = callsOf(queryReadOnly)[0] as [string, { readonly readAllowance: RunReadAllowance }];
    expect(budget.readAllowance).toBe(readAllowance);
    expect(Object.isFrozen(budget)).toBe(false);
    expect(callsOf(provider.query)).toEqual([]);
    expect(callsOf(provider.prepareQuery)).toEqual([]);
    expect(answer.results.map((source) => source.columns)).toEqual([[{ name: "n" }], [{ name: "m" }]]);
    expect(answer.results[0]?.rowCount).toBe(3);
    expect(answer.pageApplied).toBe(false);
    expect(answer.warnings).toEqual(result.warnings as never);
    expect(bridged.pumpLimits(answer)).toEqual({
      maxRows: 3,
      maxBytes: PAGE_MAX_BYTES,
      batchMaxBytes: BATCH_MAX_BYTES,
    });
    expect(bridged.answered()).toBe(result);

    const executing = readOnlyFake(resultOf([]));
    const withoutAllowance = bridgedReadOnlyStatements(executing.provider, { type: "libredb", statementTimeoutMs: 9 });
    const empty = await withoutAllowance.session.execute(
      readOnlyRequest({ budget: { maxRows: 1, maxBytes: 2 } }),
      contextOf(),
    );
    const [, , mode] = callsOf(executing.queryReadOnly)[0] as unknown[];
    expect(callsOf(executing.queryReadOnly)[0]?.[1]).toEqual({
      statementTimeoutMs: 9,
      maxResultRows: 1,
      maxResultBytes: 2,
    });
    expect(callsOf(executing.queryReadOnly)[0]).toHaveLength(3);
    expect(mode).toBeUndefined();
    expect(withoutAllowance.pumpLimits(empty).maxRows).toBe(1);
  });

  test("a read-only statement session over a provider without queryReadOnly is refused at its open by name, and nothing is called", () => {
    const provider = fake(resultOf([]));

    let thrown: unknown;
    try {
      bridgedReadOnlyStatements(provider, { type: "mysql", statementTimeoutMs: 10 });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(StudioProfileRefusal);
    expect((thrown as StudioProfileRefusal).reasonCode).toBe("PROFILE_UNSUPPORTED_BY_PROVIDER");
    expect((thrown as Error).message).toBe(
      'Provider type "mysql" implements no read-only statement path (queryReadOnly)',
    );
    expect(callsOf(provider.query)).toEqual([]);
    expect(callsOf(provider.prepareQuery)).toEqual([]);
  });
});

/**
 * A provider whose read-only statement path answers `answer` and whose prepare answers `prepared`, or throws it when it
 * is an error, beside a plain path that is never to be called.
 */
function pagingFake(prepared: PreparedQuery | Error, answer: QueryResult = resultOf(rowsOf(2))) {
  const prepareQuery = mock<(...args: unknown[]) => PreparedQuery>(() => {
    if (prepared instanceof Error) throw prepared;
    return prepared;
  });
  const queryReadOnly = mock<(...args: unknown[]) => Promise<QueryResult>>(async () => answer);
  return { provider: fake(resultOf([]), { prepareQuery, queryReadOnly }), prepareQuery, queryReadOnly };
}

function pagedRequest(statement: string, limit: number, offset: number): ExecuteRequest {
  return freezeData({
    statement,
    page: { limit, offset },
    readOnly: { budget: { maxRows: 11, maxBytes: 2_048 }, mode: "execute" },
  });
}

describe("bridgedReadOnlyStatements' page", () => {
  test("a read-only statement session honours offset, runs the provider's prepare on a bounded page with a fresh copy of it, and sends the statement it prepared to queryReadOnly", async () => {
    const statement = `SELECT ${marker()}`;
    const preparedText = `SELECT ${marker()}`;
    const result = resultOf(rowsOf(4));
    const { provider, prepareQuery, queryReadOnly } = pagingFake(
      { query: preparedText, wasLimited: true, limit: 3, offset: 5 },
      result,
    );
    const readAllowance = new RunReadAllowance(5);
    const bridged = bridgedReadOnlyStatements(provider, { type: "sqlite", statementTimeoutMs: 77, readAllowance });
    const request = pagedRequest(statement, 3, 5);

    const answer = await bridged.session.execute(request, contextOf());

    expect(callsOf(prepareQuery)).toEqual([[statement, { limit: 3, offset: 5 }]]);
    const [, options] = callsOf(prepareQuery)[0] as [string, QueryPrepareOptions];
    expect(options).not.toBe(request.page);
    expect(Object.isFrozen(options)).toBe(false);
    expect(callsOf(queryReadOnly)).toEqual([
      [preparedText, { statementTimeoutMs: 77, maxResultRows: 11, maxResultBytes: 2_048, readAllowance }, "execute"],
    ]);
    expect(callsOf(provider.query)).toEqual([]);
    expect(answer.pageApplied).toBe(true);
    expect(bridged.answered()).toBe(result);
    expect(bridged.pumpLimits(answer)).toEqual({
      maxRows: 4,
      maxBytes: PAGE_MAX_BYTES,
      batchMaxBytes: BATCH_MAX_BYTES,
    });
  });

  test("a bounded page the prepare did not apply with no offset sends the prepared statement and answers its page not applied", async () => {
    const statement = `SELECT ${marker()} LIMIT 2`;
    const preparedText = `SELECT ${marker()}`;
    const { provider, prepareQuery, queryReadOnly } = pagingFake({
      query: preparedText,
      wasLimited: false,
      limit: 3,
      offset: 0,
    });
    const bridged = bridgedReadOnlyStatements(provider, { type: "sqlite", statementTimeoutMs: 10 });

    const answer = await bridged.session.execute(pagedRequest(statement, 3, 0), contextOf());

    expect(callsOf(prepareQuery)).toEqual([[statement, { limit: 3, offset: 0 }]]);
    expect(callsOf(queryReadOnly).map(([sent]) => sent)).toEqual([preparedText]);
    expect(answer.pageApplied).toBe(false);
  });

  test("an offset the provider's prepare did not apply is refused as Studio's own refusal, not-sent, and no read-only path is called", async () => {
    const statement = `SELECT ${marker()} LIMIT 2`;
    const { provider, prepareQuery, queryReadOnly } = pagingFake({
      query: statement,
      wasLimited: false,
      limit: 3,
      offset: 5,
    });
    const bridged = bridgedReadOnlyStatements(provider, { type: "sqlite", statementTimeoutMs: 10 });

    const refused = await failure(() => bridged.session.execute(pagedRequest(statement, 3, 5), contextOf()));

    expect(refused).toBeInstanceOf(StudioOffsetRefusal);
    expect(refused).toBeInstanceOf(OffsetUnsupportedError);
    expect(
      errorRecord(providerTextScrub({ id: "c", name: "c", type: "sqlite", createdAt: new Date(0) }, "any"), refused),
    ).toEqual({
      kind: "studio-offset-refusal",
      code: "QUERY_ERROR",
      outcome: "not-sent",
    });
    expect((refused as Error).message).toBe(
      'The "sqlite" provider did not apply offset 5 to this statement, so Studio did not send it: its first rows would have been answered as the page that offset names.',
    );
    expect((refused as Error).message).not.toContain(statement);
    expect(callsOf(prepareQuery)).toHaveLength(1);
    expect(callsOf(queryReadOnly)).toEqual([]);
    expect(callsOf(provider.query)).toEqual([]);
  });

  test("a refusal or failure the prepare raises passes by reference, and no read-only path is called", async () => {
    const cases = [new OffsetUnsupportedError(marker(), "sqlite"), new TypeError(marker())].map((raised) =>
      Object.assign(pagingFake(raised), { raised }),
    );

    const failed = await Promise.all(
      cases.map(({ provider }) =>
        failure(() =>
          bridgedReadOnlyStatements(provider, { type: "sqlite", statementTimeoutMs: 10 }).session.execute(
            pagedRequest(`SELECT ${marker()}`, 3, 5),
            contextOf(),
          ),
        ),
      ),
    );

    cases.forEach(({ raised, provider, queryReadOnly }, index) => {
      expect(failed[index]).toBe(raised);
      expect(callsOf(queryReadOnly)).toEqual([]);
      expect(callsOf(provider.query)).toEqual([]);
    });
  });

  test("a read-only execute with an offset reaches the bridged read-only statement session through the host core", async () => {
    const statement = `SELECT ${marker()}`;
    const preparedText = `SELECT ${marker()}`;
    const { provider, prepareQuery, queryReadOnly } = pagingFake(
      { query: preparedText, wasLimited: true, limit: 3, offset: 5 },
      resultOf(rowsOf(3)),
    );
    const bridged = bridgedReadOnlyStatements(provider, { type: "sqlite", statementTimeoutMs: 10 });

    const record = await createHostCore().executeCall(
      bridged.session,
      pagedRequest(statement, 3, 5),
      contextOf(),
      bridged.pumpLimits,
      hostPorts("/test"),
    );

    if (record.kind !== "page") throw new Error(`The execute answered ${record.kind}, not a page.`);
    record.release();
    expect(record.pageApplied).toBe(true);
    expect(record.page.rows).toHaveLength(3);
    expect(callsOf(prepareQuery)).toEqual([[statement, { limit: 3, offset: 5 }]]);
    expect(callsOf(queryReadOnly).map(([sent]) => sent)).toEqual([preparedText]);
  });
});

function composedRequest(statement: string): ExecuteRequest {
  return freezeData({ statement, page: { unlimited: true } });
}

describe("bridgedComposedStatements", () => {
  test("a composed statement session runs the provider's plain query with the statement as composed and nothing else, never prepareQuery or the probe", async () => {
    const result = resultOf(rowsOf(3), {
      resultSets: [
        { rows: rowsOf(3), fields: ["n"] },
        { rows: [{ m: 9 }], fields: ["m"] },
      ],
      warnings: [{ message: marker() }],
    });
    const provider = fake(result);
    const bridged = bridgedComposedStatements(provider);
    const statement = `SELECT ${marker()} FROM sys.tables`;

    const answer = await bridged.session.execute(composedRequest(statement), contextOf());

    expect(callsOf(provider.query)).toEqual([[statement]]);
    expect(callsOf(provider.query)[0]).toHaveLength(1);
    expect(callsOf(provider.prepareQuery)).toEqual([]);
    expect(answer.results.map((source) => source.columns)).toEqual([[{ name: "n" }], [{ name: "m" }]]);
    expect(answer.results[0]?.rowCount).toBe(3);
    expect(answer.pageApplied).toBe(false);
    expect(answer.warnings).toEqual(result.warnings as never);
    expect(bridged.answered()).toBe(result);
    expect(bridged.pumpLimits(answer)).toEqual({
      maxRows: 3,
      maxBytes: PAGE_MAX_BYTES,
      batchMaxBytes: BATCH_MAX_BYTES,
    });

    const empty = bridgedComposedStatements(fake(resultOf([])));
    const none = await empty.session.execute(composedRequest(statement), contextOf());
    expect(empty.pumpLimits(none).maxRows).toBe(1);
  });

  test("a composed statement session offers execute alone, honouring no request field, and is no read-only statement session", async () => {
    const provider = fake(resultOf([]));
    const bridged = bridgedComposedStatements(provider);

    expect(bridged.session.readOnlyStatements).toBe(false);
    expect(bridged.session.calls).toEqual({
      console: {
        execute: { honours: [] },
        cancel: "not-offered",
        endScope: "not-offered",
        transaction: "not-offered",
      },
      objects: { tree: "not-offered", source: "not-offered" },
      maintenance: { run: "not-offered", preview: "not-offered" },
      monitoring: { panel: "not-offered", poolStats: "not-offered" },
    });
    expect(Object.isFrozen(bridged.session)).toBe(true);
    expect(Object.keys(bridged.session).sort()).toEqual(["calls", "execute", "readOnlyStatements"]);
    expect(() => bridged.answered()).toThrow(
      "The bridge's composed statement run was read before its execute answered, a defect of the host.",
    );
    expect(callsOf(provider.query)).toEqual([]);

    const rejection = new Error(marker());
    const failed = await failure(() =>
      bridgedComposedStatements(fake(rejection)).session.execute(composedRequest(marker()), contextOf()),
    );
    expect(failed).toBe(rejection);
  });
});

/** The execution units of `sql` under `type`'s grammar, as the script route splits them. */
function unitsOf(sql: string, type: DatabaseType): ExecutionUnit[] {
  return splitExecutionUnits(sql, resolveSqlGrammar(type));
}

/**
 * `sql` split into the units of a planted grammar whose script runs in batches: no engine Studio bundles states one
 * since SQL Server moved into its provider package.
 */
function batchUnitsOf(sql: string): ExecutionUnit[] {
  return splitExecutionUnits(sql, batchScriptGrammar());
}

/** A request for a script's unit: its text, every row unless `over` names a page, and `over`'s members. */
function unitRequest(statement: string, over: Partial<ExecuteRequest> = {}): ExecuteRequest {
  return freezeData({ statement, page: { unlimited: true }, ...over });
}

/** A request for a unit of a script inside a transaction: `unitRequest`'s, sent with `transaction`. */
function transactionUnitRequest(statement: string, over: Partial<ExecuteRequest> = {}): ExecuteRequest {
  return unitRequest(statement, { transaction: true, ...over });
}

describe("the one ender", () => {
  const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..");

  /** Every tracked `.ts` and `.tsx` source of Studio and the VS Code extension outside the providers, repository-relative. */
  function trackedSources(): string[] {
    return execFileSync("git", ["ls-files", "--", "src", "vscode-extension/src"], { cwd: ROOT, encoding: "utf8" })
      .split("\n")
      .filter((file) => /\.tsx?$/.test(file) && !file.startsWith("src/lib/db/providers/"));
  }

  test("only the legacy bridge calls a provider's endOpenQueryTransaction, so a run's open transaction ends through console.endScope alone", () => {
    const callers = trackedSources().filter((file) =>
      /\.endOpenQueryTransaction\s*\(/.test(readFileSync(path.join(ROOT, file), "utf8")),
    );

    expect(callers).toEqual(["src/lib/provider-host/legacy-bridge.ts"]);
  });
});
