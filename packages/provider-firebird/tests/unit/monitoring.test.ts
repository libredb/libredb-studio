/**
 * Firebird's monitoring panels (src/monitoring.ts) over a stand-in reader: the overview from `MON$DATABASE` and the
 * catalog, the cache hit ratio from the database's `MON$IO_STATS`, and the attachments of `MON$ATTACHMENTS` with the
 * statement each one runs, each answered in the SDK's shapes. A panel the monitoring tables do not answer is refused
 * by name, and a figure the server answered in no number's form is raised, never answered as a zero.
 */
import { describe, expect, test } from "bun:test";
import { QueryError } from "../../src/errors";
import type { CatalogReader } from "../../src/objects";
import { ACTIVE_SESSIONS_STATEMENT, OVERVIEW_STATEMENT, PERFORMANCE_STATEMENT, readPanel } from "../../src/monitoring";

interface Read {
  readonly statement: string;
  readonly params: readonly unknown[];
  readonly byteLimit: number;
}

/** A reader answering each statement's rows from `answers`, recording every read; a statement not named is refused. */
function reader(answers: ReadonlyMap<string, Record<string, unknown>[]>): { read: CatalogReader; reads: Read[] } {
  const reads: Read[] = [];
  return {
    reads,
    read: async (statement, params, byteLimit) => {
      reads.push({ statement, params, byteLimit });
      const rows = answers.get(statement);
      if (rows === undefined) throw new Error(`No answer for: ${statement}`);
      return rows;
    },
  };
}

/** What `work` rejected with, or a failure of the test when it settled. */
async function rejected(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was raised.");
}

/** A name as the monitoring tables hold it: a CHAR(63), padded with spaces. */
function padded(name: string): string {
  return name.padEnd(63, " ");
}

describe("the overview", () => {
  test("the version, the file's size and the user's tables and indexes are read in one statement", async () => {
    const { read, reads } = reader(
      new Map([
        [OVERVIEW_STATEMENT, [{ VERSION: "5.0.4", SIZE_BYTES: "1572864", TABLE_COUNT: "12", INDEX_COUNT: "30" }]],
      ]),
    );
    expect(await readPanel(read, { panel: "overview" })).toEqual({
      overview: {
        version: "5.0.4",
        uptime: "N/A",
        maxConnections: 0,
        databaseSize: "1.5 MB",
        databaseSizeBytes: 1_572_864,
        tableCount: 12,
        indexCount: 30,
      },
    });
    expect(reads.map((one) => one.statement)).toEqual([OVERVIEW_STATEMENT]);
    // No open connection count: a user who may not read every attachment sees only their own in MON$ATTACHMENTS.
    expect(OVERVIEW_STATEMENT).not.toContain("MON$ATTACHMENTS");
  });

  test("a count the server answered in no whole number's form is raised, never read as 0", async () => {
    const { read } = reader(
      new Map([[OVERVIEW_STATEMENT, [{ VERSION: "5.0.4", SIZE_BYTES: "1024", TABLE_COUNT: null, INDEX_COUNT: "1" }]]]),
    );
    const error = await rejected(readPanel(read, { panel: "overview" }));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain("TABLE_COUNT");
  });

  test("an overview read that answers no row is raised", async () => {
    const { read } = reader(new Map([[OVERVIEW_STATEMENT, []]]));
    expect(await rejected(readPanel(read, { panel: "overview" }))).toBeInstanceOf(QueryError);
  });
});

describe("the performance panel", () => {
  test("the cache hit ratio is the share of page fetches the cache answered without a read", async () => {
    const { read } = reader(new Map([[PERFORMANCE_STATEMENT, [{ PAGE_FETCHES: "1000", PAGE_READS: "125" }]]]));
    expect(await readPanel(read, { panel: "performance" })).toEqual({ performance: { cacheHitRatio: 87.5 } });
  });

  test("a database no page was fetched from yet states no ratio", async () => {
    const { read } = reader(new Map([[PERFORMANCE_STATEMENT, [{ PAGE_FETCHES: "0", PAGE_READS: "0" }]]]));
    expect(await readPanel(read, { panel: "performance" })).toEqual({ performance: {} });
  });
});

describe("the active sessions panel", () => {
  const STARTED = new Date("2026-12-08T04:00:00.000Z");

  test("each attachment answers its user, its client, its state and the statement it runs, bound by the limit", async () => {
    const { read, reads } = reader(
      new Map([
        [
          ACTIVE_SESSIONS_STATEMENT,
          [
            {
              ID: "41",
              USER_NAME: padded("APP"),
              DATABASE_NAME: "/var/lib/firebird/data/employee.fdb",
              PROCESS: "/usr/bin/node",
              ADDRESS: "10.0.0.7/50412",
              STATE: 1,
              SYSTEM_FLAG: 0,
              OWN: 0,
              QUERY: "SELECT * FROM EMPLOYEE",
              QUERY_START: STARTED,
              DURATION_MS: "65000",
            },
            {
              ID: "42",
              USER_NAME: padded("SYSDBA"),
              DATABASE_NAME: "/var/lib/firebird/data/employee.fdb",
              PROCESS: null,
              ADDRESS: null,
              STATE: 0,
              SYSTEM_FLAG: 0,
              OWN: 1,
              QUERY: null,
              QUERY_START: null,
              DURATION_MS: "1200",
            },
            {
              ID: "3",
              USER_NAME: padded("Garbage Collector"),
              DATABASE_NAME: "/var/lib/firebird/data/employee.fdb",
              PROCESS: null,
              ADDRESS: null,
              STATE: 0,
              SYSTEM_FLAG: 1,
              OWN: 0,
              QUERY: null,
              QUERY_START: null,
              DURATION_MS: "0",
            },
          ],
        ],
      ]),
    );
    const answer = await readPanel(read, { panel: "activeSessions", limit: 3 });
    expect(reads).toEqual([{ statement: ACTIVE_SESSIONS_STATEMENT, params: [3], byteLimit: expect.any(Number) }]);
    expect(answer).toEqual({
      activeSessions: [
        {
          pid: "41",
          user: "APP",
          database: "/var/lib/firebird/data/employee.fdb",
          applicationName: "/usr/bin/node",
          clientAddr: "10.0.0.7/50412",
          state: "active",
          activity: "active",
          query: "SELECT * FROM EMPLOYEE",
          queryStart: STARTED,
          duration: "1m 5s",
          durationMs: 65_000,
          terminable: true,
        },
        {
          pid: "42",
          user: "SYSDBA",
          database: "/var/lib/firebird/data/employee.fdb",
          state: "idle",
          activity: "idle",
          query: "",
          duration: "1.2s",
          durationMs: 1200,
          // The panel's own attachment: ending it would end the read that lists it.
          terminable: false,
        },
        {
          pid: "3",
          user: "Garbage Collector",
          database: "/var/lib/firebird/data/employee.fdb",
          state: "idle",
          activity: "idle",
          query: "",
          duration: "0s",
          durationMs: 0,
          // The engine's own worker, which a delete from MON$ATTACHMENTS cannot end.
          terminable: false,
        },
      ],
    });
  });

  test("the duration is cast to a BIGINT in the statement, since DATEDIFF in milliseconds answers a NUMERIC(18,1)", () => {
    // Firebird 5.0.4 answered the bare DATEDIFF as 0.0, which the panel refused as no whole number.
    expect(ACTIVE_SESSIONS_STATEMENT).toContain(
      "CAST(DATEDIFF(MILLISECOND FROM COALESCE(s.MON$TIMESTAMP, a.MON$TIMESTAMP) TO CURRENT_TIMESTAMP) AS BIGINT) AS DURATION_MS",
    );
  });

  test("an attachment state the engine does not define is raised, naming it", async () => {
    const { read } = reader(
      new Map([
        [
          ACTIVE_SESSIONS_STATEMENT,
          [
            {
              ID: "9",
              USER_NAME: "APP",
              DATABASE_NAME: "employee",
              PROCESS: null,
              ADDRESS: null,
              STATE: 7,
              SYSTEM_FLAG: 0,
              OWN: 0,
              QUERY: null,
              QUERY_START: null,
              DURATION_MS: "0",
            },
          ],
        ],
      ]),
    );
    const error = await rejected(readPanel(read, { panel: "activeSessions", limit: 10 }));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain("7");
  });
});

describe("the panels the monitoring tables do not answer", () => {
  test.each([
    ["slowQueries", { panel: "slowQueries", limit: 10 }],
    ["tables", { panel: "tables" }],
    ["indexes", { panel: "indexes" }],
    ["storage", { panel: "storage" }],
  ] as const)("the %s panel is refused by name, and nothing is read", async (name, request) => {
    const { read, reads } = reader(new Map());
    const error = await rejected(readPanel(read, request));
    expect(error).toBeInstanceOf(QueryError);
    expect((error as Error).message).toContain(name);
    expect(reads).toEqual([]);
  });
});
