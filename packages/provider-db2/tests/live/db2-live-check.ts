/**
 * Opt-in live check for the Db2 session (#786): does a real `Db2Session`, opened as the record opens it over the
 * workspace's installed db2-node, answer every surface v1 ships against the compose fixture?
 *
 * WHY THIS EXISTS, AND WHY IT CANNOT BE A UNIT TEST. The unit tests drive the session through a
 * fake driver seam, so they answer whatever the fake was told. Only the server can say that the
 * catalog SQL still reads SYSCAT the way the fixture was built, that a paged SELECT runs, that
 * RUNSTATS and REORG escape a quote and a blank inside a table name and refuse a view, that a
 * definition longer than one chunk reads whole and one over the bound reads as partial, that a
 * JS bigint of 2^63 - 1 is bound exactly while an array parameter is refused before db2-node can
 * read it as bytes, that an inline row edit and a parametrised insert write non-ASCII text and a DECIMAL
 * that read back byte for byte, that a BOOLEAN edit bound as text is stored, that `SELECT *` over
 * a table with LOB and XML columns answers what each column read alone answers, that a duplicated
 * column keeps both values, that a parameter the driver refuses is a QueryError, that a
 * transaction on its own session commits and rolls back, that a transaction statement past the
 * query timeout ends the wait at once and the server then rolls the transaction back, and that
 * `verify-ca` connects with a PEM held as text.
 *
 * Unlike the known-issue report, this one FAILS: every check prints PASS or FAIL with the
 * verbatim error, and the process exits non-zero when any check failed.
 *
 *   docker compose -f database-compose.yml up -d db2
 *   bun packages/provider-db2/tests/live/db2-live-check.ts
 *
 * DB2_HOST (127.0.0.1), DB2_PORT (50000), DB2_DATABASE (TESTDB), DB2_USER (db2inst1) and
 * DB2_PASSWORD default to the compose service, which loads `tests/fixtures/docker/db2-init/`. The TLS check
 * runs only when DB2_CA_FILE names the server's CA certificate (PEM); it connects with
 * `verify-ca` to DB2_TLS_HOST (172.17.0.2) on DB2_TLS_PORT (50001), and prints SKIP otherwise,
 * because the compose service has no TLS listener. The password check runs only when
 * DB2_K23_USER and DB2_K23_PASSWORD name a user whose password holds ! ^ [ ] and |, and
 * prints SKIP otherwise. It is NOT in `bun run test`: the runner
 * excludes a package's `tests/live/` by name.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ConnectionFieldValues, DatabaseObject, TlsSettings } from "@libredb/provider-sdk/calls";
import type { Db2Driver } from "../../src/driver";
import { DatabaseConfigError, QueryError, TimeoutError } from "../../src/errors";
import { Db2Session } from "../../src/session";
import { openContext } from "../helpers/open-context";

const CONNECTION: ConnectionFieldValues = {
  host: process.env.DB2_HOST ?? "127.0.0.1",
  port: Number(process.env.DB2_PORT ?? 50000),
  database: process.env.DB2_DATABASE ?? "TESTDB",
  user: process.env.DB2_USER ?? "db2inst1",
  password: process.env.DB2_PASSWORD ?? "Password123",
  // The compose service has no TLS listener, so this connection takes the explicit opt-in that
  // the provider otherwise refuses a connection without TLS for, which it passes to db2-node as
  // the plaintext mechanism by name.
  allowInsecureAuth: true,
};

/** A session of `fields`, with `tls` where given and the statement timeout `statementTimeoutMs`, over db2-node. */
function sessionOf(fields: ConnectionFieldValues, tls?: TlsSettings, statementTimeoutMs?: number): Db2Session {
  return new Db2Session(
    openContext(fields, {
      ...(tls === undefined ? {} : { tls }),
      ...(statementTimeoutMs === undefined ? {} : { statementTimeoutMs }),
    }),
    { loadDriver: async () => (await import("db2-node")).default as unknown as Db2Driver },
  );
}

/**
 * A scratch schema for the two long views, created and dropped by this run: the fixture holds no
 * definition longer than one source chunk, and loading one there would only reach a fresh volume.
 */
const SCRATCH = `LIBREDB_LC_${randomBytes(3).toString("hex").toUpperCase()}`;

/** A view whose stored text is about `bytes` long: an IN list of numbers, all ASCII. */
function longViewSql(name: string, bytes: number): string {
  const values: string[] = [];
  for (let total = 0, n = 1; total < bytes; n++) {
    values.push(String(n));
    total += String(n).length + 2;
  }
  return `CREATE VIEW ${SCRATCH}.${name} AS SELECT ID FROM APP.ORDERS WHERE ID IN (${values.join(", ")})`;
}

let failures = 0;

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error);
}

async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name}: ${errorText(error)}`);
  }
}

function expect(condition: boolean, what: string): void {
  if (!condition) throw new Error(what);
}

function names(objects: readonly DatabaseObject[]): string[] {
  return objects.map((object) => object.name);
}

async function main(): Promise<void> {
  const provider = sessionOf(CONNECTION);

  await check("connect", () => provider.connect());

  await check("listContainers holds both fixture schemas", async () => {
    const containers = (await provider.listContainers()).map((container) => container.name);
    expect(containers.includes("APP") && containers.includes("REPORTING"), `got ${containers.join(", ")}`);
  });

  await check("countObjects counts APP's tables and views", async () => {
    const counts = await provider.countObjects(["APP"]);
    const count = (kind: string) => {
      const entry = counts[kind];
      return entry !== undefined && "count" in entry ? entry.count : -1;
    };
    expect(count("table") >= 5, `table count ${JSON.stringify(counts.table)}`);
    expect(count("view") >= 2, `view count ${JSON.stringify(counts.view)}`);
  });

  await check("listObjects lists tables in both schemas, quoted names included", async () => {
    const app = names(await provider.listObjects(["APP"], "table"));
    for (const expected of ["ORDERS", "CUSTOMERS", "Mixed Case", "O'Brien"]) {
      expect(app.includes(expected), `APP tables lack ${expected}: ${app.join(", ")}`);
    }
    const reporting = names(await provider.listObjects(["REPORTING"], "table"));
    expect(reporting.includes("DAILY"), `REPORTING tables lack DAILY: ${reporting.join(", ")}`);
  });

  await check("describeObject reads APP.ORDERS with its foreign key and index", async () => {
    const detail = await provider.describeObject(["APP", "ORDERS"], "table");
    const columns = detail.columns.map((column) => column.name);
    expect(columns.includes("ID") && columns.includes("CUSTOMER_ID"), `columns ${columns.join(", ")}`);
    expect(
      detail.foreignKeys.some((fk) => fk.columnName === "CUSTOMER_ID" && fk.referencedTable.endsWith("CUSTOMERS")),
      `foreign keys ${JSON.stringify(detail.foreignKeys)}`,
    );
    expect(
      Array.isArray(detail.indexes) && detail.indexes.some((index) => index.name === "ORDERS_CUSTOMER_IX"),
      `indexes ${JSON.stringify(detail.indexes)}`,
    );
  });

  await check("readObjectSource reads a view's definition", async () => {
    const document = await provider.readObjectSource(["APP", "ORDER_SUMMARY"], "view");
    const part = document.parts[0];
    expect("text" in part && /SELECT/i.test(part.text), `first part ${JSON.stringify(part)}`);
  });

  await check("describeObject reads the materialized query table APP.ORDER_TOTALS", async () => {
    const detail = await provider.describeObject(["APP", "ORDER_TOTALS"], "materialized_query_table");
    expect(detail.columns.length > 0, `columns ${JSON.stringify(detail.columns)}`);
  });

  await check("setup: two long views in a scratch schema", async () => {
    await provider.query(`CREATE SCHEMA ${SCRATCH}`);
    // One chunk is 16336 bytes and the bound is two: one view needs the tail read, one is cut.
    await provider.query(longViewSql("LONG_VIEW", 20_000));
    await provider.query(longViewSql("HUGE_VIEW", 40_000));
  });

  await check("readObjectSource reads a definition longer than one chunk whole", async () => {
    const document = await provider.readObjectSource([SCRATCH, "LONG_VIEW"], "view");
    const part = document.parts[0];
    expect("text" in part, `first part ${JSON.stringify(part).slice(0, 300)}`);
    if (!("text" in part)) return;
    expect(part.form === "complete" && part.truncated === undefined, `form ${part.form}`);
    expect(
      part.text.length > 16_336 && /\)\s*$/.test(part.text),
      `${part.text.length} chars, ends ${part.text.slice(-40)}`,
    );
  });

  await check("readObjectSource reads a definition over the byte bound as partial, saying why", async () => {
    const document = await provider.readObjectSource([SCRATCH, "HUGE_VIEW"], "view");
    const part = document.parts[0];
    expect("text" in part, `first part ${JSON.stringify(part).slice(0, 300)}`);
    if (!("text" in part)) return;
    expect(part.form === "partial", `form ${part.form}`);
    expect(part.truncated?.limit === 32_672, `truncated ${JSON.stringify(part.truncated)}`);
    expect(part.text.length === 32_672, `${part.text.length} chars`);
  });

  await check("readObjectSource refuses an EXTERNAL function's body", async () => {
    const functions = await provider.listObjects(["APP"], "function");
    const external = functions.find((fn) => fn.name === "EXT_FN");
    expect(external !== undefined, `APP functions lack EXT_FN: ${names(functions).join(", ")}`);
    const document = await provider.readObjectSource(external!.path, "function");
    const part = document.parts[0];
    expect("unavailable" in part && part.unavailable.includes("EXTERNAL"), `first part ${JSON.stringify(part)}`);
  });

  await check("a paged SELECT returns the requested page", async () => {
    const prepared = provider.prepareQuery("SELECT ID FROM APP.ORDERS ORDER BY ID", { limit: 1, offset: 1 });
    expect(prepared.wasLimited, `not limited: ${prepared.query}`);
    const result = await provider.query(prepared.query);
    expect(
      result.rows.length === 1 && Number(result.rows[0]?.ID) === 2,
      `${prepared.query} gave ${JSON.stringify(result.rows)}`,
    );
  });

  for (const [operation, word] of [
    ["analyze", "RUNSTATS"],
    ["optimize", "REORG"],
  ] as const) {
    await check(`${word} runs on a table whose name holds a quote`, async () => {
      const result = await provider.runMaintenance(operation, "O'Brien", "APP");
      expect(result.success, result.message);
    });
    await check(`${word} runs on a table whose name holds a blank and lower case`, async () => {
      const result = await provider.runMaintenance(operation, "Mixed Case", "APP");
      expect(result.success, result.message);
    });
    await check(`${word} on a view is refused with DatabaseConfigError`, async () => {
      let refused: unknown;
      try {
        await provider.runMaintenance(operation, "ORDER_SUMMARY", "APP");
      } catch (error) {
        refused = error;
      }
      expect(refused instanceof DatabaseConfigError, `got ${refused === undefined ? "a result" : errorText(refused)}`);
    });
  }

  await check("getOverview answers the product version and the object counts", async () => {
    const overview = await provider.getOverview();
    expect(overview.version.startsWith("DB2 v"), `version ${overview.version}`);
    expect(overview.tableCount > 0, `overview ${JSON.stringify(overview)}`);
  });

  await check("getTableStats lists the fixture's tables and its materialized query table, no view", async () => {
    const names = (await provider.getTableStats()).map((row) => `${row.schemaName}.${row.tableName}`);
    for (const name of ["APP.ORDERS", "APP.O'Brien", "APP.Mixed Case", "APP.ORDER_TOTALS", "REPORTING.DAILY"]) {
      expect(names.includes(name), `${name} missing from ${JSON.stringify(names)}`);
    }
    expect(!names.includes("APP.ORDER_SUMMARY"), `the view APP.ORDER_SUMMARY is listed: ${JSON.stringify(names)}`);
  });

  await check("a JS bigint of 2^63 - 1 is bound exactly", async () => {
    const result = await provider.query(
      "SELECT 1 AS HIT FROM SYSIBM.SYSDUMMY1 WHERE CAST(9223372036854775807 AS BIGINT) = ?",
      [BigInt(2) ** BigInt(63) - BigInt(1)],
    );
    expect(result.rows.length === 1, `got ${JSON.stringify(result.rows)}`);
  });

  await check("an array parameter is refused with QueryError and the connection still answers", async () => {
    let refused: unknown;
    try {
      await provider.query("VALUES CAST(? AS VARCHAR(10))", [[1, 2]]);
    } catch (error) {
      refused = error;
    }
    expect(refused instanceof QueryError, `got ${refused === undefined ? "a result" : errorText(refused)}`);
    const after = await provider.query("VALUES 1");
    expect(after.rows.length === 1, "the connection did not answer after the refusal");
  });

  await check("a statement that starts with a comment runs as written", async () => {
    const result = await provider.query("-- note\n/* more */ VALUES 1");
    expect(result.rows.length === 1, `got ${JSON.stringify(result.rows)}`);
  });

  await check("an UPDATE that matches no row reports zero changed rows", async () => {
    const result = await provider.query(`UPDATE APP.ORDERS SET ID = ID WHERE ID = -1`);
    expect(result.rowCount === 0, `rowCount ${result.rowCount}`);
  });

  await check("SELECT * over APP.ALLTYPES answers what each column read alone answers (K4)", async () => {
    const all = await provider.query("SELECT * FROM APP.ALLTYPES ORDER BY ID");
    expect(all.rows.length === 3, `${all.rows.length} rows`);
    expect(all.fields.length === 25, `${all.fields.length} columns: ${all.fields.join(", ")}`);
    const text = (value: unknown) =>
      value instanceof Uint8Array ? Buffer.from(value).toString("hex") : JSON.stringify(value);
    for (const field of all.fields) {
      const alone = await provider.query(`SELECT "${field}" FROM APP.ALLTYPES ORDER BY ID`);
      alone.rows.forEach((row, index) => {
        const mixed = all.rows[index]?.[field];
        expect(
          text(row[field]) === text(mixed),
          `${field} row ${index + 1}: ${text(mixed)} beside, ${text(row[field])} alone`,
        );
      });
    }
    expect(
      all.warnings?.some((warning) => warning.message.includes("(K24)")) === true,
      `no K24 warning: ${JSON.stringify(all.warnings)}`,
    );
  });

  await check("a duplicated column name keeps both values (K15)", async () => {
    const result = await provider.query("SELECT 1 AS A, 2 AS A FROM SYSIBM.SYSDUMMY1");
    expect(JSON.stringify(result.fields) === '["A","A (2)"]', `fields ${JSON.stringify(result.fields)}`);
    expect(JSON.stringify(result.rows) === '[{"A":1,"A (2)":2}]', `rows ${JSON.stringify(result.rows)}`);
  });

  await check("a parameter the driver refuses is a QueryError, classified by its driverCode (K17)", async () => {
    let refused: unknown;
    try {
      await provider.query("VALUES CAST(? AS INTEGER)", [1, 2]);
    } catch (error) {
      refused = error;
    }
    expect(refused instanceof QueryError, `got ${refused === undefined ? "a result" : errorText(refused)}`);
  });

  // The inline editor's own statement shape (`src/hooks/use-inline-editing.ts`): every value
  // bound as text, the key bound as a number, one UPDATE per row.
  const text = "Grüße, 世界 𝄞 çğış";
  const hexOf = (value: string) => Buffer.from(value, "utf8").toString("hex").toUpperCase();
  await check("setup: a scratch table for the write round trip", async () => {
    await provider.query(
      `CREATE TABLE ${SCRATCH}.EDITS (ID INTEGER NOT NULL PRIMARY KEY, NAME VARCHAR(100), AMT DECIMAL(7,2), FLAG BOOLEAN)`,
    );
    await provider.query(`INSERT INTO ${SCRATCH}.EDITS VALUES (1, 'a', 1.00, TRUE)`);
  });

  await check("an inline edit writes non-ASCII text and a DECIMAL that read back byte for byte", async () => {
    const update = await provider.query(`UPDATE "${SCRATCH}"."EDITS" SET "NAME" = ?, "AMT" = ? WHERE "ID" = ?`, [
      text,
      "12345.67",
      1,
    ]);
    expect(update.rowCount === 1, `rowCount ${update.rowCount}`);
    const [row] = (await provider.query(`SELECT HEX(NAME) AS H, VARCHAR(AMT) AS A, NAME FROM ${SCRATCH}.EDITS`)).rows;
    expect(row?.H === hexOf(text), `HEX ${String(row?.H)} for ${hexOf(text)}`);
    expect(row?.A === "12345.67", `AMT ${String(row?.A)}`);
    expect(row?.NAME === text, `NAME read back as ${String(row?.NAME)}`);
  });

  await check("an inline edit of a BOOLEAN, bound as the text the grid sends, is stored (K16)", async () => {
    for (const [word, expected] of [
      ["false", false],
      ["true", true],
    ] as const) {
      const update = await provider.query(`UPDATE "${SCRATCH}"."EDITS" SET "FLAG" = ? WHERE "ID" = ?`, [word, 1]);
      expect(update.rowCount === 1, `rowCount ${update.rowCount}`);
      const [row] = (await provider.query(`SELECT FLAG FROM ${SCRATCH}.EDITS WHERE ID = 1`)).rows;
      expect(row?.FLAG === expected, `FLAG ${String(row?.FLAG)} after "${word}"`);
    }
  });

  await check("a DECIMAL that does not fit its column is refused and the stored value is kept", async () => {
    let refused: unknown;
    try {
      await provider.query(`UPDATE "${SCRATCH}"."EDITS" SET "AMT" = ? WHERE "ID" = ?`, ["123456.78", 1]);
    } catch (error) {
      refused = error;
    }
    expect(refused !== undefined, "the overflowing value was accepted");
    const [row] = (await provider.query(`SELECT VARCHAR(AMT) AS A FROM ${SCRATCH}.EDITS`)).rows;
    expect(row?.A === "12345.67", `AMT ${String(row?.A)}`);
  });

  // Studio's data import writes its rows with its own writer, which Studio's tests hold; this binds them as a
  // parametrised insert, the session's own part.
  await check("a parametrised insert writes non-ASCII text and a DECIMAL that read back byte for byte", async () => {
    await provider.query(`INSERT INTO "${SCRATCH}"."EDITS" ("ID", "NAME", "AMT") VALUES (?, ?, ?)`, [
      2,
      text,
      "98765.43",
    ]);
    const [row] = (await provider.query(`SELECT HEX(NAME) AS H, VARCHAR(AMT) AS A FROM ${SCRATCH}.EDITS WHERE ID = 2`))
      .rows;
    expect(row?.H === hexOf(text), `HEX ${String(row?.H)} for ${hexOf(text)}`);
    expect(row?.A === "98765.43", `AMT ${String(row?.A)}`);
  });

  const txIds = async (): Promise<number[]> =>
    (await provider.query(`SELECT ID FROM ${SCRATCH}.TX ORDER BY ID`)).rows.map((row) => Number(row.ID));

  await check("a transaction runs on its own session: ROLLBACK discards and COMMIT keeps", async () => {
    await provider.query(`CREATE TABLE ${SCRATCH}.TX (ID INTEGER NOT NULL)`);
    await provider.beginTransaction();
    await provider.queryInTransaction(`INSERT INTO ${SCRATCH}.TX VALUES (?)`, [1]);
    const inside = await provider.queryInTransaction(`SELECT COUNT(*) AS N FROM ${SCRATCH}.TX`);
    expect(Number(inside.rows[0]?.N) === 1, `inside the transaction ${JSON.stringify(inside.rows)}`);
    // The shared client autocommits beside the open transaction and does not wait on its lock.
    expect((await txIds()).length === 0, "the uncommitted row is visible outside the transaction");
    await provider.rollbackTransaction();
    expect((await txIds()).length === 0, `after ROLLBACK ${JSON.stringify(await txIds())}`);

    await provider.beginTransaction();
    await provider.queryInTransaction(`INSERT INTO ${SCRATCH}.TX VALUES (?)`, [2]);
    await provider.commitTransaction();
    expect(JSON.stringify(await txIds()) === "[2]", `after COMMIT ${JSON.stringify(await txIds())}`);
  });

  // An uncommitted change is invisible to the shared client either way (Db2 reads the currently
  // committed row), so the transaction's row lock tells an open transaction from a rolled-back one:
  // a write to that row times out while the transaction holds it.
  const rowLocked = async (): Promise<boolean> => {
    try {
      await provider.query(`UPDATE ${SCRATCH}.TX SET ID = ID WHERE ID = 2`);
      return false;
    } catch (error) {
      if (/SQLCODE=-91[13]/.test(errorText(error))) return true;
      throw error;
    }
  };

  await check("a transaction statement past the query timeout ends the wait, then the server rolls back", async () => {
    const bounded = sessionOf(CONNECTION, undefined, 2000);
    await bounded.connect();
    await provider.query("SET CURRENT LOCK TIMEOUT 1");
    try {
      await bounded.beginTransaction();
      await bounded.queryInTransaction(`UPDATE ${SCRATCH}.TX SET ID = ? WHERE ID = ?`, [3, 2]);
      const started = Date.now();
      const refused = await bounded
        .queryInTransaction("SELECT COUNT(*) AS N FROM SYSCAT.COLUMNS A, SYSCAT.COLUMNS B, SYSCAT.TABLES C")
        .catch((caught: unknown) => caught);
      const waited = Date.now() - started;
      expect(refused instanceof TimeoutError, `answered ${errorText(refused)}`);
      expect(waited < 4000, `the wait ended after ${waited} ms`);
      expect(!bounded.isInTransaction(), "the transaction is still open after the deadline");
      console.log(`  the deadline ended the wait after ${waited} ms`);
      // The statement runs on until it ends, and the connection closes then, releasing the lock.
      expect(await rowLocked(), "the row lock was gone at the deadline: the statement did not run on");
      while (await rowLocked()) {
        expect(Date.now() - started < 300_000, "the row was still locked 300 s after the statement began");
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      console.log(`  the server released the transaction ${Date.now() - started} ms after the statement began`);
      expect(JSON.stringify(await txIds()) === "[2]", `after the close ${JSON.stringify(await txIds())}`);
    } finally {
      await provider.query("SET CURRENT LOCK TIMEOUT NULL");
      await bounded.disconnect();
    }
  });

  await check("cleanup: the scratch schema is dropped", async () => {
    for (const view of ["LONG_VIEW", "HUGE_VIEW"]) {
      await provider.query(`DROP VIEW ${SCRATCH}.${view}`).catch(() => undefined);
    }
    await provider.query(`DROP TABLE ${SCRATCH}.EDITS`).catch(() => undefined);
    await provider.query(`DROP TABLE ${SCRATCH}.TX`).catch(() => undefined);
    await provider.query(`DROP SCHEMA ${SCRATCH} RESTRICT`);
  });

  await check("disconnect", () => provider.disconnect());

  const caFile = process.env.DB2_CA_FILE;
  if (caFile === undefined) {
    console.log("SKIP verify-ca over TLS: DB2_CA_FILE is not set");
  } else {
    await check("verify-ca over TLS with the CA held as PEM text", async () => {
      const tls = sessionOf(
        {
          ...CONNECTION,
          host: process.env.DB2_TLS_HOST ?? "172.17.0.2",
          port: Number(process.env.DB2_TLS_PORT ?? 50001),
        },
        { mode: "verify-ca", caCert: readFileSync(caFile, "utf8") },
      );
      await tls.connect();
      try {
        const result = await tls.query("VALUES 1");
        expect(result.rows.length === 1, `VALUES 1 gave ${JSON.stringify(result.rows)}`);
      } finally {
        await tls.disconnect();
      }
    });
  }

  const k23User = process.env.DB2_K23_USER;
  const punctuatedsecret = process.env.DB2_K23_PASSWORD;
  if (k23User === undefined || punctuatedsecret === undefined) {
    console.log("SKIP a password holding ! ^ [ ] and | connects: DB2_K23_USER is not set");
  } else {
    await check("a password holding ! ^ [ ] and | connects (K23)", async () => {
      const held = ["!", "^", "[", "]", "|"].filter((character) => punctuatedsecret.includes(character));
      expect(held.length === 5, `DB2_K23_PASSWORD holds only ${held.join(" ")}`);
      const punctuated = sessionOf({ ...CONNECTION, user: k23User, password: punctuatedsecret });
      await punctuated.connect();
      try {
        const [row] = (await punctuated.query("VALUES CURRENT USER")).rows;
        expect(
          String(Object.values(row ?? {})[0]).trim() === k23User.toUpperCase(),
          `CURRENT USER ${JSON.stringify(row)}`,
        );
      } finally {
        await punctuated.disconnect();
      }
    });
  }

  console.log(failures === 0 ? "db2 live check: all checks passed" : `db2 live check: ${failures} check(s) failed`);
  process.exit(failures === 0 ? 0 : 1);
}

await main();
