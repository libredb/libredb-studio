/**
 * Live check of the Firebird record against a real server (the lead's live checks L1, L2 and L4 of #3185): does every
 * surface the package serves answer what the server holds, exactly?
 *
 * WHY IT CANNOT BE A UNIT TEST. The package's tests drive the record over a stand-in of node-firebird
 * (../helpers/fake-driver.ts), which answers what its author wrote. Only a server says that a page reads through the
 * cursor, how each value type decodes, where the driver's DECFLOAT failure arises, what a zoned literal stores, how a
 * refused attach and a constraint violation are coded, that a running statement is cancelled, and that each statement
 * the package writes (the catalog reads, the sources, the panels, maintenance, the migration DDL functions and the
 * inline edit of a zoned column) runs.
 *
 * WHAT IT CHECKS, in order, through the record's own calls (./live-support.ts):
 *  - L1: the open's version and health; a page of 501 rows, a page at offset 100,000 (its time printed), an empty
 *    result's columns, two columns of one name; every value type of the fixture's VALUE_SAMPLES row 1 against the
 *    value the package answers for it, each printed beside the server's own CAST to text; a DECFLOAT column refused
 *    before it is read, naming the column, and the same column read through the CAST the refusal suggests; a value
 *    bound to a zoned parameter refused and a null bound to one sent; each zoned edit the package's bound edit writes
 *    read back as the literal it wrote; a wrong password, a database file that does not exist and a duplicate key
 *    each classified; a running statement cancelled by its run id, and the session answering after it;
 *  - L2: the object tree (the count, a listing, a table's detail) and the source of a view, a procedure, a function
 *    and a trigger; the overview, performance and active sessions panels and the pool's counts; `analyze` of a table,
 *    and `kill` refusing the session's own attachment and ending another one; the three migration DDL functions run on
 *    a scratch table. The statements Studio's core writes from the manifest (a tree click's preview, Generate Query, the
 *    count, the Create Table form, the inline row edit, the import's INSERT) are checked through a running Studio, not
 *    here;
 *  - L4: VALUE_SAMPLES rows 2 to 4, a year below 100, a fourth fractional digit and a wall time in a daylight saving
 *    gap of Europe/Istanbul and of America/New_York, printed as MEASURE lines with the process's zone. Run it under
 *    `TZ=Europe/Istanbul` and `TZ=America/New_York`, under Bun and under Node.js (`node --experimental-strip-types`
 *    cannot load the workspace's TypeScript entry, so Node.js reads the built artifact through
 *    ./firebird-artifact-check.mjs instead).
 *
 * SETUP: Studio's `database-compose.yml` `firebird` service, which loads ../fixtures/docker/firebird-init/ on a fresh
 * volume as the user FIREBIRD_USER names:
 *
 *   FIREBIRD_PASSWORD=<a password of your choosing> docker compose -f database-compose.yml up -d firebird
 *   LIBREDB_LIVE_FIREBIRD_PASSWORD=<the same> bun packages/provider-firebird/tests/live/firebird-live-check.ts
 *
 * LIBREDB_LIVE_FIREBIRD_HOST (127.0.0.1), _PORT (3050), _DATABASE (/var/lib/firebird/data/libredb.fdb) and _USER
 * (LIBREDB) default to that service; the password has no default. Every object it creates carries the `LIBREDB_LC_`
 * prefix and is dropped on exit, and each zoned edit is set back to null. It is NOT in `bun run test`: the runner
 * excludes a package's `tests/live/` by name. It exits non-zero when any check fails.
 */
// oxlint-disable no-await-in-loop -- the checks run one at a time on purpose: each reads what the server holds after the one before.
import { randomBytes } from "node:crypto";
import type { MigrationColumn } from "@libredb/provider-sdk/sql";
import { firebirdProviderImpl } from "../../src/provider";
import { firebirdAddColumn, firebirdColumnDef, firebirdDropColumn } from "../../src/migration-ddl";
import type { FirebirdSession } from "../../src/session";
import { firebirdBoundEdit } from "../../src/sql-writing";
import {
  callContext,
  closeSession,
  connectionFromEnvironment,
  describeRefusal,
  EDITOR_POLICY,
  errorRecordOf,
  execute,
  must,
  Outcomes,
  openSession,
  requireEnvironment,
  thrownBy,
} from "./live-support";

const env = requireEnvironment(["LIBREDB_LIVE_FIREBIRD_PASSWORD"]);
const PASSWORD = env.LIBREDB_LIVE_FIREBIRD_PASSWORD;
const CONNECTION = connectionFromEnvironment(PASSWORD);
const SCRATCH = `LIBREDB_LC_${randomBytes(3).toString("hex").toUpperCase()}`;
/** The call a close of a session whose attachment the server ended is given: it raises past it rather than hang. */
const KILLED_CLOSE_MS = 10_000;

const outcomes = new Outcomes([PASSWORD]);
const check = outcomes.check.bind(outcomes);

/** What the package answers for each column of VALUE_SAMPLES row 1, as values.ts reads each type. */
const ROW_ONE: readonly (readonly [string, unknown])[] = [
  ["A_SMALLINT", -32768],
  ["A_INTEGER", 2147483647],
  ["A_BIGINT", "9223372036854775807"],
  ["A_INT128", "12345678901234567890123456789"],
  ["A_NUMERIC", "1234567890123456789012345678.1234"],
  ["A_SCALED", "1234567.89"],
  ["A_DOUBLE", 0.1],
  ["A_BOOLEAN", true],
  ["A_CHAR", "padded    "],
  ["A_VARCHAR", "Çağrı ü"],
  ["A_DATE", "2024-06-01"],
  // The driver drops the fourth fractional digit (gap record K3).
  ["A_TIME", "12:34:56.789"],
  ["A_TIMESTAMP", "2024-06-01 12:34:56.789"],
  ["A_TIMESTAMP_TZ", new Date("2024-06-01T09:00:00.000Z")],
  ["A_TIME_TZ", "09:00:00.000 +00:00"],
  ["A_TEXT", "a text BLOB, Çağrı ü"],
  ["A_BINARY", Uint8Array.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff])],
];

/** Whether `actual` is the value `expected` states: a Date by its instant, bytes by their content. */
function sameValue(actual: unknown, expected: unknown): boolean {
  if (expected instanceof Date) return actual instanceof Date && actual.getTime() === expected.getTime();
  if (expected instanceof Uint8Array) {
    return actual instanceof Uint8Array && Buffer.from(actual).equals(Buffer.from(expected));
  }
  return actual === expected;
}

function shown(value: unknown): string {
  if (value instanceof Date) return `Date(${value.toISOString()})`;
  if (value instanceof Uint8Array) return `bytes(${Buffer.from(value).toString("hex")})`;
  return JSON.stringify(value);
}

/** The one cell `statement` answers. */
async function cell(session: FirebirdSession, statement: string, params: readonly unknown[] = []): Promise<unknown> {
  const { rows } = await execute(session, { statement, params });
  must(rows.length === 1 && rows[0]?.length === 1, `expected one cell, got ${JSON.stringify(rows.length)} rows`);
  return rows[0]?.[0];
}

/** A statement the package writes ending in `;`, sent as Studio's statement cutting sends it, without the `;`. */
function cut(statement: string): string {
  return statement.replace(/;\s*$/, "");
}

const tree = firebirdProviderImpl.objects?.tree;
const source = firebirdProviderImpl.objects?.source;
const panel = firebirdProviderImpl.monitoring?.panel;
const poolStats = firebirdProviderImpl.monitoring?.poolStats;
const maintenance = firebirdProviderImpl.maintenance?.run;
const cancel = firebirdProviderImpl.console?.cancel;
const health = firebirdProviderImpl.health;

async function main(): Promise<void> {
  let session: FirebirdSession | undefined;
  await check("the open attaches and reads the server's version", async () => {
    session = await openSession(CONNECTION, EDITOR_POLICY);
    const version = await session.serverVersion();
    must(/^\d+\.\d+/.test(version), `version ${version}`);
    return version;
  });
  if (session === undefined) return;
  const s = session;

  await check("health reaches the engine", async () => JSON.stringify(await health(s, callContext())));

  // L1: the page and its values.
  await check("a page of 501 rows reads the cursor's first 501", async () => {
    const { rows, answer } = await execute(s, {
      statement: "SELECT N FROM MANY_ROWS ORDER BY N",
      page: { limit: 501, offset: 0 },
    });
    must(answer.pageApplied === true, "pageApplied is not true");
    must(rows.length === 501 && rows[0]?.[0] === 0 && rows[500]?.[0] === 500, `rows ${rows.length}`);
    return "501 rows, 0 to 500";
  });

  await check("a page at offset 100,000 skips 100,000 rows", async () => {
    const started = performance.now();
    const { rows } = await execute(s, {
      statement: "SELECT N FROM MANY_ROWS ORDER BY N",
      page: { limit: 10, offset: 100_000 },
    });
    const elapsed = Math.round(performance.now() - started);
    must(rows.length === 10 && rows[0]?.[0] === 100_000, `first ${JSON.stringify(rows[0])}`);
    return `first row 100000, ${elapsed} ms`;
  });

  await check("an empty result answers its columns", async () => {
    const { names, rows } = await execute(s, { statement: "SELECT N, N * 2 AS TWICE FROM MANY_ROWS WHERE N < 0" });
    must(rows.length === 0 && names.join(",") === "N,TWICE", `names ${names.join(",")}`);
    return names.join(", ");
  });

  await check("two columns of one name keep both cells", async () => {
    // N is an INTEGER, read as a number; N + 1 is a BIGINT in dialect 3, which the package reads as its digits.
    const { names, rows } = await execute(s, { statement: "SELECT N, N + 1 AS N FROM MANY_ROWS WHERE N = 7" });
    must(names.join(",") === "N,N" && JSON.stringify(rows) === '[[7,"8"]]', `got ${JSON.stringify(rows)}`);
    return 'N = 7, N = "8"';
  });

  for (const [column, expected] of ROW_ONE) {
    await check(`${column} reads exactly`, async () => {
      const value = await cell(s, `SELECT ${column} FROM VALUE_SAMPLES WHERE ID = 1`);
      const isBlob = column === "A_TEXT" || column === "A_BINARY";
      const server = isBlob
        ? "(a BLOB, not cast)"
        : await cell(s, `SELECT CAST(${column} AS VARCHAR(100)) FROM VALUE_SAMPLES WHERE ID = 1`);
      must(
        sameValue(value, expected),
        `answered ${shown(value)}, expected ${shown(expected)}, server ${shown(server)}`,
      );
      return `${shown(value)}, server ${shown(server)}`;
    });
  }

  await check("a null of every type reads as null", async () => {
    const { rows } = await execute(s, { statement: "SELECT * FROM VALUE_SAMPLES WHERE ID = 5" });
    must(rows[0]?.slice(1).every((value) => value === null) === true, `got ${JSON.stringify(rows[0])}`);
    return `${(rows[0]?.length ?? 1) - 1} nulls`;
  });

  // L4: printed with the process's zone, for the lead to compare across zones and runtimes.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const id of [2, 3, 4]) {
    const { rows } = await execute(s, { statement: `SELECT A_DATE, A_TIMESTAMP FROM VALUE_SAMPLES WHERE ID = ${id}` });
    const server = await execute(s, {
      statement: `SELECT CAST(A_DATE AS VARCHAR(30)), CAST(A_TIMESTAMP AS VARCHAR(30)) FROM VALUE_SAMPLES WHERE ID = ${id}`,
    });
    outcomes.measure(
      `VALUE_SAMPLES row ${id} under TZ=${zone}`,
      `answered ${JSON.stringify(rows[0])}, server ${JSON.stringify(server.rows[0])}`,
    );
  }
  await check("a year below 100 reads as its own year", async () => {
    const value = await cell(s, "SELECT A_DATE FROM VALUE_SAMPLES WHERE ID = 2");
    must(value === "0099-03-01", `answered ${shown(value)}`);
    return shown(value);
  });

  // The owner's decision 1: DECFLOAT.
  await check("a DECFLOAT column is refused before it is read, naming the column and the CAST", async () => {
    const error = await thrownBy(() => execute(s, { statement: "SELECT ID, A_DECFLOAT16 FROM DECFLOAT_SAMPLES" }));
    const message = error instanceof Error ? error.message : "";
    must(
      errorRecordOf(error)?.kind === "query" &&
        message.includes("A_DECFLOAT16") &&
        message.includes("DECFLOAT(16)") &&
        message.includes("CAST("),
      describeRefusal(error),
    );
    return describeRefusal(error);
  });
  await check("a DECFLOAT column reads through the CAST the refusal suggests", async () => {
    const value = await cell(s, "SELECT CAST(A_DECFLOAT34 AS VARCHAR(60)) FROM DECFLOAT_SAMPLES WHERE ID = 1");
    must(value === "12345678901234567890.123", `answered ${shown(value)}`);
    return shown(value);
  });

  // The owner's decision 2: zoned values.
  for (const column of ["A_TIMESTAMP_TZ", "A_TIME_TZ"]) {
    await check(`a value bound to ${column} is refused before the execute`, async () => {
      const error = await thrownBy(() =>
        execute(s, {
          statement: `UPDATE ZONED_EDITS SET ${column} = ? WHERE ID = 1`,
          params: ["2024-06-01T09:00:00Z"],
        }),
      );
      must(errorRecordOf(error)?.kind === "query", describeRefusal(error));
      const stored = await cell(s, `SELECT ${column} FROM ZONED_EDITS WHERE ID = 1`);
      must(stored === null, `the row holds ${shown(stored)}`);
      return describeRefusal(error);
    });
    await check(`a null bound to ${column} is sent`, async () => {
      await execute(s, { statement: `UPDATE ZONED_EDITS SET ${column} = ? WHERE ID = 1`, params: [null] });
      return "sent";
    });
  }
  const ZONED_EDITS: readonly (readonly [string, string, string])[] = [
    ["A_TIMESTAMP_TZ", "TIMESTAMP WITH TIME ZONE", "2024-06-01 12:00:00.1234 Europe/Istanbul"],
    ["A_TIME_TZ", "TIME WITH TIME ZONE", "12:00:00.1234 +03:00"],
  ];
  for (const [column, type, text] of ZONED_EDITS) {
    await check(`the bound edit of ${column} stores its literal exactly`, async () => {
      const value = firebirdBoundEdit(text, type, () => "?");
      must(value !== null, "the bound edit wrote nothing for a zoned column");
      try {
        await execute(s, { statement: `UPDATE ZONED_EDITS SET ${column} = ${value} WHERE ID = 1` });
        const stored = await cell(s, `SELECT CAST(${column} AS VARCHAR(60)) FROM ZONED_EDITS WHERE ID = 1`);
        must(stored === text, `stored ${shown(stored)}`);
        return `${value} stored ${shown(stored)}`;
      } finally {
        await execute(s, { statement: `UPDATE ZONED_EDITS SET ${column} = NULL WHERE ID = 1` });
      }
    });
  }

  // Errors by gdscode.
  await check("a wrong password is refused as authentication", async () => {
    const error = await thrownBy(() =>
      openSession({ ...CONNECTION, password: randomBytes(12).toString("hex") }, EDITOR_POLICY),
    );
    must(errorRecordOf(error)?.kind === "authentication", describeRefusal(error));
    return describeRefusal(error);
  });
  await check("a database file that does not exist is refused as a connection failure", async () => {
    const error = await thrownBy(() =>
      openSession({ ...CONNECTION, database: `/var/lib/firebird/data/${SCRATCH}-absent.fdb` }, EDITOR_POLICY),
    );
    must(errorRecordOf(error)?.kind === "connection", describeRefusal(error));
    return describeRefusal(error);
  });
  await check("a duplicate key is answered with the server's code and words", async () => {
    const error = await thrownBy(() => execute(s, { statement: "INSERT INTO CUSTOMERS (NAME) VALUES ('Ada')" }));
    const found = errorRecordOf(error);
    must(found?.kind === "query" && found.engineCode === "335544665", describeRefusal(error));
    return describeRefusal(error);
  });

  await check("a running statement is cancelled by its run id, and the session answers after it", async () => {
    must(cancel !== undefined, "the record serves no cancel");
    const runId = `live-${randomBytes(4).toString("hex")}`;
    const running = thrownBy(() =>
      execute(s, { statement: "SELECT COUNT(*) FROM MANY_ROWS A CROSS JOIN MANY_ROWS B", runId }),
    );
    let cancelled = false;
    for (let attempt = 0; attempt < 100 && !cancelled; attempt++) {
      // A live script waits on the server; no test reads this timer.
      await new Promise((resolve) => setTimeout(resolve, 50));
      cancelled = (await cancel(s, { runId }, callContext())).cancelled;
    }
    must(cancelled, "the run was never found under its run id");
    const error = await running;
    must(errorRecordOf(error)?.kind === "cancelled", describeRefusal(error));
    must((await cell(s, "SELECT 1 FROM RDB$DATABASE")) === 1, "the session does not answer after the cancel");
    return describeRefusal(error);
  });

  // L2: the object tree and the sources.
  must(tree !== undefined && source !== undefined, "the record serves no object tree");
  await check("the tree counts and lists the fixture's tables, quoted names included", async () => {
    const counts = await tree(s, { action: "count", container: [] }, callContext());
    const listed = await tree(s, { action: "list", container: [], kind: "table" }, callContext());
    const names = "objects" in listed ? listed.objects.map((object) => object.name) : [];
    for (const name of ["CUSTOMERS", "ORDERS", "Mixed Case", "VALUE_SAMPLES"]) {
      must(names.includes(name), `the listing lacks ${name}: ${names.join(", ")}`);
    }
    return `${JSON.stringify("counts" in counts ? counts.counts : counts)}`;
  });
  await check("ORDERS' detail holds its foreign key and its index", async () => {
    const answer = await tree(s, { action: "describe", path: ["ORDERS"], kind: "table" }, callContext());
    const text = JSON.stringify(answer);
    must(text.includes("CUSTOMERS") && text.includes("IX_ORDERS_CREATED_AT"), text.slice(0, 400));
    return "foreign key to CUSTOMERS, IX_ORDERS_CREATED_AT";
  });
  const SOURCES: readonly (readonly [string, string, string])[] = [
    ["ORDERS_VIEW", "view", "JOIN CUSTOMERS"],
    ["ORDERS_OF", "procedure", "SUSPEND"],
    ["ORDER_TOTAL", "function", "COALESCE"],
    ["ORDERS_DEFAULT_AMOUNT", "trigger", "NEW.AMOUNT"],
  ];
  for (const [name, kind, held] of SOURCES) {
    await check(`the source of the ${kind} ${name}`, async () => {
      // The path the tree lists the object under: a relation's trigger is nested under its relation.
      const listed = await tree(s, { action: "list", container: [], kind }, callContext());
      const object = "objects" in listed ? listed.objects.find((entry) => entry.name === name) : undefined;
      must(object !== undefined, `the ${kind} listing lacks ${name}`);
      const document = await source(s, { path: object.path, kind }, callContext());
      const text = JSON.stringify(document);
      must(text.includes(held), text.slice(0, 400));
      return `holds ${held}, at the listed path ${JSON.stringify(object.path)}`;
    });
  }

  // L2: monitoring.
  must(panel !== undefined && poolStats !== undefined, "the record serves no monitoring");
  for (const name of ["overview", "performance", "activeSessions"] as const) {
    await check(`the ${name} panel`, async () => {
      const request = name === "activeSessions" ? { panel: name, limit: 50 } : { panel: name };
      return JSON.stringify(await panel(s, request, callContext())).slice(0, 300);
    });
  }
  await check("the pool's counts", async () => JSON.stringify(await poolStats(s, callContext())));

  // L2: maintenance.
  must(maintenance !== undefined, "the record serves no maintenance");
  await check("analyze sets the statistics of ORDERS' indexes", async () => {
    const answer = await maintenance(s, { operation: "analyze", target: "ORDERS" }, callContext());
    must(answer.success, answer.message);
    return answer.message;
  });
  await check("kill refuses the session's own attachment and ends another one", async () => {
    const own = String(await cell(s, "SELECT CURRENT_CONNECTION FROM RDB$DATABASE"));
    const refused = await thrownBy(() => maintenance(s, { operation: "kill", target: own }, callContext()));
    must(refused !== undefined, "the own attachment was not refused");
    const other = await openSession(CONNECTION, EDITOR_POLICY);
    let ended: string;
    let closed: unknown;
    try {
      const target = String(await cell(other, "SELECT CURRENT_CONNECTION FROM RDB$DATABASE"));
      const answer = await maintenance(s, { operation: "kill", target }, callContext());
      must(answer.success, answer.message);
      const after = await thrownBy(() => cell(other, "SELECT 1 FROM RDB$DATABASE"));
      ended = `own: ${describeRefusal(refused)}; other: ${answer.message}; its next statement: ${describeRefusal(after)}`;
    } finally {
      // The close of a session whose attachment the server ended settles within its call: closed, or raised.
      closed = await thrownBy(() => closeSession(other, KILLED_CLOSE_MS));
    }
    return `${ended}; its close: ${closed === undefined ? "closed" : describeRefusal(closed)}`;
  });

  // L2: the migration DDL functions, on a scratch table.
  await check("the three migration DDL functions run", async () => {
    const table = `"${SCRATCH}"`;
    const column: MigrationColumn = {
      action: "added",
      columnName: "NOTE",
      targetType: "VARCHAR(40)",
      targetDefault: "'none'",
      targetNullable: false,
      changes: [],
    };
    await execute(s, { statement: `CREATE TABLE ${table} (ID INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY)` });
    try {
      const add = firebirdAddColumn(firebirdColumnDef(column, '"NOTE"'), table);
      await execute(s, { statement: cut(add) });
      await execute(s, { statement: `INSERT INTO ${table} (ID) VALUES (1)` });
      const stored = await cell(s, `SELECT "NOTE" FROM ${table}`);
      must(stored === "none", `the default stored ${shown(stored)}`);
      const drop = firebirdDropColumn(column, '"NOTE"', table);
      await execute(s, { statement: cut(drop) });
      const { names } = await execute(s, { statement: `SELECT * FROM ${table}` });
      must(names.join(",") === "ID", `columns after the drop ${names.join(",")}`);
      return `${add} / ${drop}`;
    } finally {
      await execute(s, { statement: `DROP TABLE ${table}` });
    }
  });

  await closeSession(s);
}

await check("the run ends", async () => {
  await main();
  return "every step ran";
});
outcomes.finish();
