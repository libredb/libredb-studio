/**
 * MySQL's session over the real mysql2 driver, against an in-process server: Studio's
 * tests/integration/db/mysql-wire-decoding.test.ts (at a3e79b594), which drove the legacy `MySQLProvider`, with its
 * titles kept and run over the package's `MysqlSession`.
 *
 * tests/integration/mysql-provider.test.ts replaces `mysql2/promise` with a mock, so mysql2's own
 * column decoding is never in its path. Here nothing is mocked: the real `MysqlSession` builds a real
 * mysql2 pool, dialled through the open's egress service (a recording one that answers 127.0.0.1), and the far side is
 * mysql2's own `createServer()`, answering with column definitions
 * written byte for byte the way Databend, StarRocks and Apache Doris write them: collation 33
 * (utf8mb3_general_ci) on every text column, over plain UTF-8 bytes. The values then go through
 * mysql2's real text parser (`query`) and binary parser (`execute`).
 *
 * The server is also run as an honest MySQL, which labels a utf8mb4 session's text utf8mb4, to pin that
 * a connection the probe does not flag decodes exactly as mysql2 decides, and that mysql2's shared
 * `CharsetToEncoding` table is never written.
 *
 * What changed with the move: a refusal is the package's own error (`MysqlError`) where the legacy case asserted
 * Studio's `DatabaseError`, and the driver's error is read where the package maps it (`mapDriverError` of
 * src/errors.ts) where the legacy case read Studio's `mapDatabaseError`.
 */
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { AddressInfo } from "node:net";
import mysql2 from "mysql2";
import * as errorMapping from "../../src/errors";
import { MysqlError } from "../../src/errors";
import { MysqlSession } from "../../src/session";
import { openContext } from "../helpers/open-context";

const EMOJI = "\u{1F600}";
const TEXT = `Türkçe ğüşıöç İ ${EMOJI} 中文`;

const UTF8MB3_GENERAL_CI = 33;
const UTF8MB4_UNICODE_CI = 224;
const BINARY = 63;
const VAR_STRING = 253;
const BINARY_FLAG = 128;

/** mysql2's collation-id table as it ships, taken before any connection exists. */
const charsetToEncoding = (mysql2 as unknown as { CharsetToEncoding: string[] }).CharsetToEncoding;
const shipped = [...charsetToEncoding];

interface Column {
  name: string;
  characterSet: number;
  columnType: number;
  flags: number;
}

/** The part of mysql2's server-side connection these fakes drive. */
interface ServerConnection {
  sequenceId: number;
  serverHandshake(args: Record<string, unknown>): void;
  on(event: "query" | "stmt_prepare", listener: (sql: string) => void): void;
  on(event: "stmt_execute", listener: (statementId: number) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  writeTextResult(rows: Record<string, string>[], columns: Record<string, unknown>[], binary?: boolean): void;
  writeError(args: { message: string; code: number }): void;
  writeOk(args?: { affectedRows?: number; insertId?: number; serverStatus?: number }): void;
  writeEof(warnings?: number, statusFlags?: number): void;
  writeColumns(columns: Record<string, unknown>[]): void;
  writeTextRow(values: string[]): void;
  writeBinaryRow(values: string[]): void;
  writePacket(packet: unknown): void;
}

interface FakeServer {
  listen(port: number, host: string, callback: () => void): void;
  on(event: "connection", listener: (connection: ServerConnection) => void): void;
  close(): void;
  _server: { address(): AddressInfo };
}

const definition = (column: Column) => ({
  catalog: "def",
  schema: "s",
  table: "t",
  orgTable: "t",
  name: column.name,
  orgName: column.name,
  characterSet: column.characterSet,
  columnLength: 400,
  columnType: column.columnType,
  flags: column.flags,
  decimals: 0,
});

/** A packet `writePacket` accepts, for the two the server side of mysql2 cannot write itself. */
const rawPacket = (payload: Buffer) => {
  const buffer = Buffer.concat([Buffer.alloc(4), payload]);
  return {
    buffer,
    length: () => payload.length,
    writeHeader(sequenceId: number) {
      buffer.writeUIntLE(payload.length, 0, 3);
      buffer[3] = sequenceId;
    },
  };
};

const lengthCoded = (text: string) => Buffer.concat([Buffer.from([Buffer.byteLength(text)]), Buffer.from(text)]);

/** One parameter definition of a COM_STMT_PREPARE answer. */
const parameterPacket = () => {
  const tail = Buffer.alloc(13);
  tail.writeUInt8(0x0c, 0);
  tail.writeUInt16LE(BINARY, 1);
  tail.writeUInt8(VAR_STRING, 7);
  return rawPacket(
    Buffer.concat([
      lengthCoded("def"),
      lengthCoded(""),
      lengthCoded(""),
      lengthCoded(""),
      lengthCoded("?"),
      lengthCoded(""),
      tail,
    ]),
  );
};

/** COM_STMT_PREPARE OK: no columns announced, one parameter. */
const prepareOkPacket = (statementId: number) => {
  const payload = Buffer.alloc(12);
  payload.writeUInt32LE(statementId, 1);
  payload.writeUInt16LE(0, 5);
  payload.writeUInt16LE(1, 7);
  return rawPacket(payload);
};

/**
 * A server answering the provider's connect probes, a result set, OK packets and a multi-result answer.
 *
 * `textLabel` is what the server puts on every text column, the probe's included. 33 is what Databend,
 * StarRocks and Doris send in a utf8mb4 session; 224 is what MySQL sends there. The handshake announces
 * utf8mb4 (45), so mysql2's server side writes every value as UTF-8 whatever the column says.
 *
 * `binding` is how the server meets a statement with parameters:
 *
 * - `prepares`: COM_STMT_PREPARE is answered, as MySQL, MariaDB, TiDB, StarRocks and Doris answer it.
 * - `refuses-prepare`: COM_STMT_PREPARE is refused with Databend's own error, and a string literal in
 *   the text protocol reads backslash escapes the way MySQL does, as Databend's does.
 * - `refuses-prepare-verbatim`: the same refusal, but a backslash in a literal is an ordinary
 *   character, the reading a MySQL server has under NO_BACKSLASH_ESCAPES.
 * - `refuses-both`: the same refusal, and the text protocol refuses the binding probe too.
 * - `switches-to-verbatim`: refuses COM_STMT_PREPARE and reads backslash escapes while the provider
 *   connects, then reads a backslash as an ordinary character, as a session does after
 *   `SET SESSION sql_mode = CONCAT(@@sql_mode, ',NO_BACKSLASH_ESCAPES')`.
 * - `refuses-dml-prepare`: COM_STMT_PREPARE is answered for a SELECT and refused with
 *   `ER_UNSUPPORTED_PS` for an UPDATE, an INSERT or a DELETE, as StarRocks refuses them (#1403).
 * - `refuses-dml-prepare-verbatim`: the same, with a literal's backslash read as a character.
 * - `refuses-dml-prepare-no-probe`: the same, and the text protocol refuses the binding probe.
 * - `refuses-dml-otherwise`: the DML is refused at prepare with an error that is not 1295.
 *
 * Every text statement the server receives is kept in `received`, so a test can read what the
 * client-side binding actually sent, and every statement it is asked to prepare in `prepared`.
 */
type Binding =
  | "prepares"
  | "refuses-prepare"
  | "refuses-prepare-verbatim"
  | "refuses-both"
  | "switches-to-verbatim"
  | "refuses-dml-prepare"
  | "refuses-dml-prepare-verbatim"
  | "refuses-dml-prepare-no-probe"
  | "refuses-dml-otherwise";

interface StartedServer {
  port: number;
  close: () => void;
  received: string[];
  prepared: string[];
}

/** Databend's refusal of COM_STMT_PREPARE, measured 2026-10-04 on 1.2.881: errno 1105. */
const PREPARE_REFUSAL = { message: "Prepare is not support in Databend.", code: 1105 };

/**
 * StarRocks's refusal of a prepared UPDATE, INSERT or DELETE, measured 2026-10-09 on
 * `starrocks/allin1-ubuntu:latest` and `:3.3.22`: errno 1295, `ER_UNSUPPORTED_PS`.
 */
const UNSUPPORTED_PS_REFUSAL = {
  message: "This command is not supported in the prepared statement protocol yet",
  code: 1295,
};

/** A prepare refusal that is not 1295, which the provider must not answer by writing values in. */
const OTHER_DML_REFUSAL = { message: "You have an error in your SQL syntax", code: 1064 };

/** `SELECT '<literal>' AS bound`: the provider's binding probe, its literal in group 1. */
const BOUND_PROBE = /^SELECT '((?:[^'\\]|\\[\s\S]|'')*)' AS bound$/;

/**
 * A single-quoted literal's content as a server reads it: with backslash escapes (`\x` is `x`)
 * or verbatim (a backslash is a character), and `''` as one quote either way.
 */
const readLiteral = (content: string, verbatim: boolean): string =>
  verbatim ? content.replace(/''/g, "'") : content.replace(/\\([\s\S])|''/g, (_m, ch: string | undefined) => ch ?? "'");

/** The provider's check of how the session reads a backslash: `SELECT 'a\\b' AS backslash`. */
const BACKSLASH_CHECK = "SELECT 'a\\\\b' AS backslash";

const startServer = (textLabel: number, binding: Binding = "prepares"): Promise<StartedServer> => {
  const server = (mysql2 as unknown as { createServer(): FakeServer }).createServer();
  const received: string[] = [];
  const prepares: string[] = [];
  let connectionId = 0;
  const result: Column[] = [
    { name: "v", characterSet: textLabel, columnType: VAR_STRING, flags: 0 },
    { name: "b", characterSet: BINARY, columnType: VAR_STRING, flags: BINARY_FLAG },
  ];
  const rows = [{ v: TEXT, b: "AB" }];
  const legacy = [definition({ name: "legacy", characterSet: UTF8MB3_GENERAL_CI, columnType: VAR_STRING, flags: 0 })];
  // Two columns of one name, as `SELECT 1 AS a, 2 AS a` or a join of two tables that both have an `id`
  // declares them. `writeTextResult` keys a row by column name and could not answer two values.
  const repeated = [
    definition({ name: "a", characterSet: textLabel, columnType: VAR_STRING, flags: 0 }),
    definition({ name: "a", characterSet: textLabel, columnType: VAR_STRING, flags: 0 }),
  ];
  server.on("connection", (connection) => {
    connection.serverHandshake({
      protocolVersion: 10,
      serverVersion: "8.0.90-fake",
      connectionId: ++connectionId,
      statusFlags: 2,
      characterSet: 45,
      capabilityFlags: 0xffffff,
    });
    // The client's QUIT at disconnect surfaces here as "Connection lost"; it is the end of a
    // conversation, not a failure.
    connection.on("error", () => {});
    // mysql2's server side never resets its packet counter between commands, so each answer
    // restarts it where a real server does, one past the client's command packet, and leaves
    // it at 0 for the next command.
    // SERVER_STATUS_AUTOCOMMIT (2), plus SERVER_STATUS_IN_TRANS (1) between BEGIN and
    // COMMIT, which is how a server that really opened a transaction answers.
    let inTransaction = false;
    const status = () => 2 | (inTransaction ? 1 : 0);
    const answer = (sql: string) => {
      const bound = BOUND_PROBE.exec(sql);
      if (sql === BACKSLASH_CHECK) {
        connection.writeTextResult(
          [{ backslash: binding === "switches-to-verbatim" ? "a\\\\b" : "a\\b" }],
          [definition({ name: "backslash", characterSet: textLabel, columnType: VAR_STRING, flags: 0 })],
        );
      } else if (bound !== null) {
        const literal = readLiteral(
          bound[1],
          binding === "refuses-prepare-verbatim" || binding === "refuses-dml-prepare-verbatim",
        );
        if (binding === "refuses-both" || binding === "refuses-dml-prepare-no-probe") {
          connection.writeError({ message: `unsupported: ${sql}`, code: 1064 });
        } else {
          connection.writeTextResult(
            [{ bound: literal }],
            [definition({ name: "bound", characterSet: textLabel, columnType: VAR_STRING, flags: 0 })],
          );
        }
      } else if (sql === "SELECT '', ''") {
        // MySQL names a column holding an empty string literal by that literal: an empty name.
        connection.writeColumns([
          definition({ name: "", characterSet: textLabel, columnType: VAR_STRING, flags: 0 }),
          definition({ name: "", characterSet: textLabel, columnType: VAR_STRING, flags: 0 }),
        ]);
        connection.writeTextRow(["", ""]);
        connection.writeEof();
      } else if (sql.startsWith("SELECT '")) {
        connection.writeTextResult(
          [{ probe: EMOJI }],
          [definition({ name: "probe", characterSet: textLabel, columnType: VAR_STRING, flags: 0 })],
        );
      } else if (sql.includes("VERSION()")) {
        connection.writeTextResult(
          [{ version: "8.0.90" }],
          [definition({ name: "version", characterSet: textLabel, columnType: VAR_STRING, flags: 0 })],
        );
      } else if (sql.startsWith("SELECT v, b")) {
        connection.writeTextResult(rows, result.map(definition));
      } else if (sql.startsWith("SELECT a, a")) {
        connection.writeColumns(repeated);
        connection.writeTextRow(["first", "second"]);
        connection.writeEof();
      } else if (sql.startsWith("SELECT legacy")) {
        connection.writeTextResult([{ legacy: TEXT }], legacy);
      } else if (/^(BEGIN|START TRANSACTION)/.test(sql)) {
        inTransaction = true;
        connection.writeOk({ serverStatus: status() });
      } else if (/^(COMMIT|ROLLBACK)/.test(sql)) {
        inTransaction = false;
        connection.writeOk({ serverStatus: status() });
      } else if (sql.startsWith("INSERT")) {
        connection.writeOk({ affectedRows: 2, insertId: 7, serverStatus: status() });
      } else if (/^(UPDATE|DELETE|CREATE)/.test(sql)) {
        connection.writeOk({ affectedRows: sql.startsWith("UPDATE") ? 1 : 0, serverStatus: status() });
      } else if (sql.startsWith("CALL")) {
        // Three results chained by SERVER_MORE_RESULTS_EXISTS (8): an OK packet, a result set,
        // and the closing OK packet a stored procedure's CALL always ends with.
        connection.writeOk({ affectedRows: 1, serverStatus: 2 | 8 });
        connection.writeColumns(legacy);
        connection.writeTextRow([TEXT]);
        connection.writeEof(0, 2 | 8);
        connection.writeOk({ affectedRows: 0, serverStatus: 2 });
      } else if (sql.startsWith("BROKEN")) {
        connection.writeError({ message: "You have an error in your SQL syntax", code: 1064 });
      } else {
        // The EXPLAIN grammar probes among them: refused, as Databend refuses them.
        connection.writeError({ message: `unsupported: ${sql}`, code: 1064 });
      }
    };
    connection.on("query", (sql) => {
      received.push(sql);
      connection.sequenceId = 1;
      answer(sql);
      connection.sequenceId = 0;
    });
    const prepared = new Map<number, string>();
    connection.on("stmt_prepare", (sql) => {
      connection.sequenceId = 1;
      const refusesDml = binding.startsWith("refuses-dml");
      prepares.push(sql);
      if (refusesDml ? /^(UPDATE|INSERT|DELETE)/.test(sql) : binding !== "prepares") {
        connection.writeError(
          !refusesDml
            ? PREPARE_REFUSAL
            : binding === "refuses-dml-otherwise"
              ? OTHER_DML_REFUSAL
              : UNSUPPORTED_PS_REFUSAL,
        );
        connection.sequenceId = 0;
        return;
      }
      prepared.set(prepared.size + 1, sql);
      connection.writePacket(prepareOkPacket(prepared.size));
      connection.writePacket(parameterPacket());
      connection.writeEof();
      connection.sequenceId = 0;
    });
    connection.on("stmt_execute", (statementId) => {
      connection.sequenceId = 1;
      if (prepared.get(statementId)?.startsWith("INSERT")) {
        // A prepared statement answering zero columns.
        connection.writeOk({ affectedRows: 2, insertId: 7, serverStatus: status() });
      } else if (prepared.get(statementId)?.startsWith("SELECT a, a")) {
        connection.writeColumns(repeated);
        connection.writeBinaryRow(["first", "second"]);
        connection.writeEof();
      } else {
        connection.writeTextResult(rows, result.map(definition), true);
      }
      connection.sequenceId = 0;
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ port: server._server.address().port, close: () => server.close(), received, prepared: prepares }),
    );
  });
};

/** The fields of a connection to the fake server on `port`, which takes any password. */
const config = (port: number) => ({ host: "127.0.0.1", port, database: "d", user: "u", password: "" });

let labelling33: StartedServer;
let honest: StartedServer;
const providers: MysqlSession[] = [];

const connected = async (port: number): Promise<MysqlSession> => {
  const provider = new MysqlSession(openContext(config(port)));
  providers.push(provider);
  await provider.connect();
  return provider;
};

beforeAll(async () => {
  labelling33 = await startServer(UTF8MB3_GENERAL_CI);
  honest = await startServer(UTF8MB4_UNICODE_CI);
});

afterEach(async () => {
  await Promise.all(providers.splice(0).map((provider) => provider.disconnect()));
  // Whatever a test did, the process-wide table is the one mysql2 ships.
  expect(charsetToEncoding).toEqual(shipped);
});

afterAll(() => {
  labelling33.close();
  honest.close();
});

describe("a server that labels UTF-8 text utf8mb3 (Databend, StarRocks, Doris)", () => {
  test("the shipped decoder for 33 is cesu8, which is the defect being worked around", () => {
    expect(shipped[UTF8MB3_GENERAL_CI]).toBe("cesu8");
  });

  test("a value outside the BMP reads as itself over the text protocol", async () => {
    const provider = await connected(labelling33.port);
    const result = await provider.query("SELECT v, b FROM t");
    const row = result.rows[0] as Record<string, unknown>;
    expect(row.v).toBe(TEXT);
    expect(row.v).not.toContain("\uFFFD");
  });

  test("and over the prepared protocol", async () => {
    const provider = await connected(labelling33.port);
    const result = await provider.query("SELECT v, b FROM t WHERE v = ?", ["x"]);
    expect((result.rows[0] as Record<string, unknown>).v).toBe(TEXT);
  });

  test("a binary (63) column still arrives as bytes", async () => {
    const provider = await connected(labelling33.port);
    const text = await provider.query("SELECT v, b FROM t");
    const prepared = await provider.query("SELECT v, b FROM t", ["x"]);
    for (const result of [text, prepared]) {
      const value = (result.rows[0] as Record<string, unknown>).b;
      expect(Buffer.isBuffer(value)).toBe(true);
      expect((value as Buffer).toString("latin1")).toBe("AB");
    }
  });

  /**
   * The relabelled path runs over mysql2's callback API, so its error is the driver's own error
   * object as the promise wrapper would have rejected with: same class, message, `code`, `errno`
   * and `sqlState`. Only the stack differs, because the wrapper rewrites it to the caller's.
   */
  test("a statement the server refuses fails exactly as it does on mysql2's own path", async () => {
    const raw = spyOn(errorMapping, "mapDriverError");
    const refusal = async (port: number) => {
      const provider = await connected(port);
      const mapped = await provider.query("BROKEN").catch((error: unknown) => error);
      return { mapped, driver: raw.mock.calls.at(-1)?.[0] as Record<string, unknown> };
    };
    const relabelled = await refusal(labelling33.port);
    const plain = await refusal(honest.port);
    raw.mockRestore();

    expect(relabelled.mapped).toBeInstanceOf(MysqlError);
    expect((relabelled.mapped as Error).message).toBe("You have an error in your SQL syntax");
    expect(relabelled.mapped?.constructor).toBe(plain.mapped?.constructor);
    expect((relabelled.mapped as Error).message).toBe((plain.mapped as Error).message);
    for (const key of ["message", "code", "errno", "sqlState", "sqlMessage"]) {
      expect(relabelled.driver[key]).toBe(plain.driver[key]);
    }
    expect(relabelled.driver.errno).toBe(1064);
  });
});

describe("a server that labels utf8mb4 text honestly (MySQL, MariaDB, TiDB)", () => {
  test("the probe leaves the connection on mysql2's own decoding", async () => {
    const provider = await connected(honest.port);
    const result = await provider.query("SELECT v, b FROM t");
    expect((result.rows[0] as Record<string, unknown>).v).toBe(TEXT);
  });

  /**
   * The relabelling belongs to the pool that was measured, not to the process. With a flagged
   * provider connected beside it, a column the honest server labels 33 over 4-byte UTF-8 (which
   * MySQL itself never sends) reads exactly as mysql2 alone reads it, cesu8 and all.
   */
  test("a flagged pool beside it changes nothing on its connections", async () => {
    const flagged = await connected(labelling33.port);
    const provider = await connected(honest.port);

    const unflagged = (await provider.query("SELECT legacy FROM t")).rows[0] as Record<string, unknown>;
    expect(unflagged.legacy).toBe(TEXT.replace(EMOJI, "\uFFFD".repeat(4)));

    const relabelled = (await flagged.query("SELECT legacy FROM t")).rows[0] as Record<string, unknown>;
    expect(relabelled.legacy).toBe(TEXT);
  });
});

/**
 * Every statement that answers an OK packet instead of a result set. mysql2 emits `fields` with
 * nothing for each of those, and the relabelling listener has to let that through: a throw there is
 * fatal to the connection, after the server has already run the statement.
 */
describe("statements that answer no result set, on both kinds of server", () => {
  /** The driver's own answer, as `buildQueryResult` received it. */
  const driverAnswer = async (run: (provider: MysqlSession) => Promise<unknown>, port: number) => {
    const provider = await connected(port);
    const build = spyOn(
      MysqlSession.prototype as unknown as { buildQueryResult: (rows: unknown) => unknown },
      "buildQueryResult",
    );
    try {
      const result = await run(provider);
      return { result, header: build.mock.calls.at(-1)?.[0] as unknown as Record<string, unknown>, provider };
    } finally {
      build.mockRestore();
    }
  };

  const headerOf = (answer: { header: Record<string, unknown> }) => {
    const { affectedRows, insertId } = answer.header;
    return { affectedRows, insertId };
  };

  test.each([
    ["INSERT over the text protocol", "INSERT INTO t VALUES (1)", undefined],
    ["INSERT over the prepared protocol", "INSERT INTO t VALUES (?)", ["x"]],
    ["UPDATE", "UPDATE t SET v = 'x'", undefined],
    ["DELETE", "DELETE FROM t", undefined],
    ["CREATE TABLE", "CREATE TABLE u (id INT)", undefined],
  ])("%s answers the same header and rowCount", async (_label, sql, params) => {
    const relabelled = await driverAnswer((provider) => provider.query(sql, params), labelling33.port);
    const plain = await driverAnswer((provider) => provider.query(sql, params), honest.port);

    expect(headerOf(relabelled)).toEqual(headerOf(plain));
    expect((relabelled.result as { rowCount: number }).rowCount).toBe((plain.result as { rowCount: number }).rowCount);
    // The connection survived: the next statement on the same pool still answers.
    const after = await relabelled.provider.query("SELECT v, b FROM t");
    expect((after.rows[0] as Record<string, unknown>).v).toBe(TEXT);
  });

  test("the INSERT header carries the server's counts", async () => {
    const relabelled = await driverAnswer((provider) => provider.query("INSERT INTO t VALUES (1)"), labelling33.port);
    expect(headerOf(relabelled)).toEqual({ affectedRows: 2, insertId: 7 });
    expect((relabelled.result as { rowCount: number }).rowCount).toBe(2);
  });

  test("a transaction keeps its connection through an INSERT and commits", async () => {
    const provider = await connected(labelling33.port);
    await provider.beginTransaction();
    const inserted = await provider.queryInTransaction("INSERT INTO t VALUES (1)");
    const read = await provider.queryInTransaction("SELECT v, b FROM t");
    await provider.commitTransaction();

    expect(inserted.rowCount).toBe(2);
    expect((read.rows[0] as Record<string, unknown>).v).toBe(TEXT);
    expect(provider.isInTransaction()).toBe(false);
  });

  /**
   * An OK packet, a result set and a closing OK packet in one answer. `fields` fires three times,
   * empty, with a utf8mb3 column, and empty again: the listener has to pass the empty ones and
   * relabel the other, and the connection has to survive all three.
   */
  test("a result set between two OK packets is still relabelled", async () => {
    const relabelled = await driverAnswer((provider) => provider.query("CALL two_results()"), labelling33.port);
    const plain = await driverAnswer((provider) => provider.query("CALL two_results()"), honest.port);

    // The rows arrive as arrays, values in column order (`rowsAsArray`).
    type Answer = [Record<string, unknown>, unknown[][], Record<string, unknown>];
    const [okRelabelled, rowsRelabelled, endRelabelled] = relabelled.header as unknown as Answer;
    const [okPlain, rowsPlain, endPlain] = plain.header as unknown as Answer;
    expect(okRelabelled.affectedRows).toBe(okPlain.affectedRows);
    expect(endRelabelled.affectedRows).toBe(endPlain.affectedRows);
    expect(rowsRelabelled[0]?.[0]).toBe(TEXT);
    expect(rowsPlain[0]?.[0]).toBe(TEXT.replace(EMOJI, "\uFFFD".repeat(4)));
    // The one result set between the two OK packets is what the call answers.
    expect(relabelled.result).toMatchObject({ fields: ["legacy"], rows: [{ legacy: TEXT }], rowCount: 1 });

    const after = await relabelled.provider.query("SELECT v, b FROM t");
    expect((after.rows[0] as Record<string, unknown>).v).toBe(TEXT);
  });
});

/**
 * A server that refuses COM_STMT_PREPARE outright, as Databend does: `Prepare is not support in
 * Databend.` (errno 1105) for every statement, measured 2026-10-04 on 1.2.881 through mysql2 3.24.4.
 * The provider then binds a statement's values client-side, with mysql2's own escaping, over the text
 * protocol. Both decoding paths are run: the 224 server goes through the promise wrapper and the 33
 * server through the relabelling callback path.
 */
describe("a server that refuses COM_STMT_PREPARE (Databend)", () => {
  const servers: StartedServer[] = [];
  const start = async (textLabel: number, binding: Binding) => {
    const server = await startServer(textLabel, binding);
    servers.push(server);
    return server;
  };
  afterAll(() => {
    for (const server of servers) server.close();
  });

  /** The text statements a server received that the test sent, not the connect probes. */
  const reads = (server: StartedServer) => server.received.filter((sql) => sql.startsWith("SELECT v, b FROM t WHERE"));

  test.each([
    ["labels text utf8mb4", UTF8MB4_UNICODE_CI],
    ["labels text utf8mb3", UTF8MB3_GENERAL_CI],
  ])("a parameterised read answers over the text protocol (server %s)", async (_label, textLabel) => {
    const server = await start(textLabel, "refuses-prepare");
    const provider = await connected(server.port);

    const result = await provider.query("SELECT v, b FROM t WHERE v = ? AND n = ? AND m IS ? AND f = ?", [
      "it's a \\ value",
      2,
      null,
      true,
    ]);

    expect((result.rows[0] as Record<string, unknown>).v).toBe(TEXT);
    expect(reads(server)).toEqual([
      "SELECT v, b FROM t WHERE v = 'it''s a \\\\ value' AND n = 2 AND m IS NULL AND f = true",
    ]);
  });

  test("a question mark inside a string literal is not a placeholder", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-prepare");
    const provider = await connected(server.port);

    await provider.query("SELECT v, b FROM t WHERE v = '?' AND w = ?", ["x"]);

    expect(reads(server)).toEqual(["SELECT v, b FROM t WHERE v = '?' AND w = 'x'"]);
  });

  /**
   * Only the backslash and the quote are touched, the quote by doubling. mysql2's own escaper also
   * writes `\Z`, `\b` and `\"`, which Databend 1.2.881 and 1.2.925-patch-11 read back as a backslash
   * and a letter in an INSERT or an UPDATE (measured 2026-10-04), so an inline edit would have
   * changed the value.
   */
  test("every other character is written as itself", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-prepare");
    const provider = await connected(server.port);

    await provider.query("SELECT v, b FROM t WHERE v = ?", ["\0\b\t\n\r\x1a\"'\\"]);

    expect(reads(server)).toEqual(["SELECT v, b FROM t WHERE v = '\0\b\t\n\r\x1a\"''\\\\'"]);
  });

  test("a negative number after a minus sign does not start a comment", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-prepare");
    const provider = await connected(server.port);

    await provider.query("SELECT v, b FROM t WHERE n = 1-?", [-5]);

    expect(reads(server)).toEqual(["SELECT v, b FROM t WHERE n = 1- -5"]);
  });

  /**
   * A session that turns NO_BACKSLASH_ESCAPES on after connect reads a backslash as a character.
   * There `\'` would END a literal, which is why a quote is doubled instead: read verbatim, the
   * literal below still holds the whole value and nothing after it runs. A value holding a
   * backslash would be stored with it doubled, so the provider asks the session first and refuses.
   */
  test("a session that reads backslashes verbatim after connect cannot have a literal closed", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "switches-to-verbatim");
    const provider = await connected(server.port);

    await provider.query("SELECT v, b FROM t WHERE v = ?", ["' OR 1=1 -- "]);
    const [sent] = reads(server);
    const literal = /^SELECT v, b FROM t WHERE v = '((?:[^']|'')*)'$/.exec(sent ?? "");
    expect(literal).not.toBeNull();
    expect(readLiteral(literal?.[1] ?? "", true)).toBe("' OR 1=1 -- ");

    const failure = await provider.query("SELECT v, b FROM t WHERE v = ?", ["a\\b"]).catch((error: unknown) => error);
    expect((failure as Error).message).toContain("reads a backslash as an ordinary character (NO_BACKSLASH_ESCAPES)");
    expect(reads(server)).toHaveLength(1);
  });

  test.each([
    [
      "a ? inside a double-quoted string",
      'SELECT v, b FROM t WHERE v = "a?" AND w = ?',
      ["x"],
      "2 value placeholders for 1 values",
    ],
    ["a ? after a # comment", "SELECT v, b FROM t WHERE w = ? # why?", ["x"], "2 value placeholders for 1 values"],
    ["a ?? identifier placeholder", "SELECT v, b FROM t WHERE ?? = ?", ["x"], "a ?? identifier placeholder"],
    ["a value with no placeholder", "SELECT v, b FROM t WHERE v = 'x'", ["y"], "0 value placeholders for 1 values"],
    ["an object", "SELECT v, b FROM t WHERE v = ?", [{ v: 1 }], "a object value has no literal form here"],
    [
      "a number that is not finite",
      "SELECT v, b FROM t WHERE v = ?",
      [Number.NaN],
      "a number value has no literal form here",
    ],
  ])("%s is refused before anything is sent", async (_label, sql, params, reason) => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-prepare");
    const provider = await connected(server.port);

    const failure = await provider.query(sql, params).catch((error: unknown) => error);

    expect((failure as Error).message).toContain(reason);
    expect(reads(server)).toEqual([]);
  });

  test("a transaction's connection binds the same way", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-prepare");
    const provider = await connected(server.port);

    await provider.beginTransaction();
    const read = await provider.queryInTransaction("SELECT v, b FROM t WHERE v = ?", ["x"]);
    await provider.commitTransaction();

    expect((read.rows[0] as Record<string, unknown>).v).toBe(TEXT);
    expect(reads(server)).toEqual(["SELECT v, b FROM t WHERE v = 'x'"]);
  });

  /**
   * A server that does not read the probe's literal back exactly keeps the prepared path, and its
   * refusal, rather than receive text written for a reading it does not have.
   */
  test.each([
    ["reads a backslash verbatim", "refuses-prepare-verbatim" as const],
    ["refuses the text probe too", "refuses-both" as const],
  ])("a server that %s is never sent client-side bound text", async (_label, binding) => {
    const server = await start(UTF8MB4_UNICODE_CI, binding);
    const provider = await connected(server.port);

    const failure = await provider.query("SELECT v, b FROM t WHERE v = ?", ["x"]).catch((error: unknown) => error);

    expect((failure as Error).message).toBe(PREPARE_REFUSAL.message);
    expect(reads(server)).toEqual([]);
  });

  test("a server that prepares keeps the prepared path, with a refusing pool beside it", async () => {
    const refusing = await start(UTF8MB4_UNICODE_CI, "refuses-prepare");
    const preparing = await start(UTF8MB4_UNICODE_CI, "prepares");
    await (await connected(refusing.port)).query("SELECT v, b FROM t WHERE v = ?", ["x"]);
    const provider = await connected(preparing.port);

    const result = await provider.query("SELECT v, b FROM t WHERE v = ?", ["x"]);

    expect((result.rows[0] as Record<string, unknown>).v).toBe(TEXT);
    expect(reads(preparing)).toEqual([]);
    expect(reads(refusing)).toEqual(["SELECT v, b FROM t WHERE v = 'x'"]);
  });
});

/**
 * A server that prepares a SELECT and refuses to prepare an UPDATE, an INSERT or a DELETE with
 * `ER_UNSUPPORTED_PS` (1295), as StarRocks does (#1403). The pool keeps the prepared path, and a
 * statement the server refused is sent once more as text with its values written in. Both decoding
 * paths are run, because StarRocks labels its text utf8mb3.
 */
describe("a server that refuses to prepare DML (StarRocks)", () => {
  const servers: StartedServer[] = [];
  const start = async (textLabel: number, binding: Binding) => {
    const server = await startServer(textLabel, binding);
    servers.push(server);
    return server;
  };
  afterAll(() => {
    for (const server of servers) server.close();
  });

  /** The text UPDATEs a server received, which only the client-side binding sends here. */
  const updates = (server: StartedServer) => server.received.filter((sql) => sql.startsWith("UPDATE"));
  const probes = (server: StartedServer) => server.received.filter((sql) => BOUND_PROBE.test(sql));

  test.each([
    ["labels text utf8mb4", UTF8MB4_UNICODE_CI],
    ["labels text utf8mb3", UTF8MB3_GENERAL_CI],
  ])("an UPDATE the server refused to prepare is sent as text and applied (server %s)", async (_label, textLabel) => {
    const server = await start(textLabel, "refuses-dml-prepare");
    const provider = await connected(server.port);

    const result = await provider.query("UPDATE t SET v = ? WHERE id = ?", ["new", 1]);

    expect((result as { rowCount: number }).rowCount).toBe(1);
    expect(server.prepared).toContain("UPDATE t SET v = ? WHERE id = ?");
    expect(updates(server)).toEqual(["UPDATE t SET v = 'new' WHERE id = 1"]);
  });

  test("a value holding quotes and a backslash is written so it reads back as written", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-dml-prepare");
    const provider = await connected(server.port);
    const value = `it's a "quoted" \\path`;

    await provider.query("UPDATE t SET v = ? WHERE id = ?", [value, 1]);

    const [sent] = updates(server);
    const literal = /^UPDATE t SET v = '((?:[^'\\]|\\[\s\S]|'')*)' WHERE id = 1$/.exec(sent ?? "");
    expect(readLiteral(literal?.[1] ?? "", false)).toBe(value);
  });

  test("an INSERT and a DELETE are retried the same way", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-dml-prepare");
    const provider = await connected(server.port);

    await provider.query("INSERT INTO t (v) VALUES (?)", ["x"]);
    await provider.query("DELETE FROM t WHERE v = ?", ["x"]);

    expect(server.received).toContain("INSERT INTO t (v) VALUES ('x')");
    expect(server.received).toContain("DELETE FROM t WHERE v = 'x'");
  });

  test("a server that prepares the UPDATE, as MySQL does, is never sent it as text", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "prepares");
    const provider = await connected(server.port);

    await provider.query("UPDATE t SET v = ? WHERE id = ?", ["x", 1]);

    expect(server.prepared).toContain("UPDATE t SET v = ? WHERE id = ?");
    expect(updates(server)).toEqual([]);
    expect(probes(server)).toEqual([]);
  });

  test("a SELECT with parameters stays on the prepared protocol", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-dml-prepare");
    const provider = await connected(server.port);

    const result = await provider.query("SELECT v, b FROM t WHERE v = ?", ["x"]);

    expect((result.rows[0] as Record<string, unknown>).v).toBe(TEXT);
    expect(server.prepared).toContain("SELECT v, b FROM t WHERE v = ?");
    expect(server.received.filter((sql) => sql.startsWith("SELECT v, b"))).toEqual([]);
  });

  test("the literal is checked once per connection, before the first retry", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-dml-prepare");
    const provider = await connected(server.port);
    // The pool check's connection does not bind client-side, so connect asked nothing of the literal.
    expect(probes(server)).toEqual([]);

    await provider.query("UPDATE t SET v = ? WHERE id = ?", ["a", 1]);
    await provider.query("UPDATE t SET v = ? WHERE id = ?", ["b", 1]);

    expect(probes(server)).toHaveLength(1);
    expect(updates(server)).toEqual(["UPDATE t SET v = 'a' WHERE id = 1", "UPDATE t SET v = 'b' WHERE id = 1"]);
  });

  test("a transaction's connection retries the same way", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-dml-prepare");
    const provider = await connected(server.port);

    await provider.beginTransaction();
    await provider.queryInTransaction("UPDATE t SET v = ? WHERE id = ?", ["x", 1]);
    await provider.commitTransaction();

    expect(updates(server)).toEqual(["UPDATE t SET v = 'x' WHERE id = 1"]);
  });

  /**
   * The literal has to read back exactly before anything is written in, and a refusal that does not
   * say "prepared" is the server's verdict on the statement, so neither is retried.
   */
  test.each([
    ["reads a backslash verbatim", "refuses-dml-prepare-verbatim" as const, UNSUPPORTED_PS_REFUSAL.message],
    ["refuses the literal check", "refuses-dml-prepare-no-probe" as const, UNSUPPORTED_PS_REFUSAL.message],
    ["refuses the prepare with another error", "refuses-dml-otherwise" as const, OTHER_DML_REFUSAL.message],
  ])("a server that %s keeps its refusal and is sent no text", async (_label, binding, message) => {
    const server = await start(UTF8MB4_UNICODE_CI, binding);
    const provider = await connected(server.port);

    const failure = await provider.query("UPDATE t SET v = ? WHERE id = ?", ["x", 1]).catch((error: unknown) => error);

    expect((failure as Error).message).toContain(message);
    expect(updates(server)).toEqual([]);
  });

  test("a literal check the server refused is asked again on the next refusal", async () => {
    const server = await start(UTF8MB4_UNICODE_CI, "refuses-dml-prepare-no-probe");
    const provider = await connected(server.port);

    await provider.query("UPDATE t SET v = ? WHERE id = ?", ["x", 1]).catch(() => undefined);
    await provider.query("UPDATE t SET v = ? WHERE id = ?", ["y", 1]).catch(() => undefined);

    expect(probes(server)).toHaveLength(2);
  });
});

/**
 * Two columns of one name keep two values over the real driver (D3), on every path a user's statement
 * takes: the text protocol and the prepared one, each through mysql2's promise wrapper (a server that
 * labels honestly) and through the relabelling callback path (a server that labels utf8mb3), and the
 * client-side binding a server that refuses to prepare gets. mysql2's object rows keep only the last.
 */
describe("a result with two columns of one name", () => {
  const expected = { fields: ["a", "a (2)"], rows: [{ a: "first", "a (2)": "second" }], rowCount: 1 };

  test.each([
    ["the text protocol, promise path", () => honest.port, undefined],
    ["the text protocol, relabelling path", () => labelling33.port, undefined],
    ["the prepared protocol, promise path", () => honest.port, ["x"]],
    ["the prepared protocol, relabelling path", () => labelling33.port, ["x"]],
  ])("keeps both values over %s", async (_label, port, params) => {
    const provider = await connected(port());
    expect(await provider.query("SELECT a, a FROM t", params)).toMatchObject(expected);
  });

  test.each([
    ["the promise path", () => honest.port],
    ["the relabelling path", () => labelling33.port],
  ])("names two empty column names apart and keeps both values over %s", async (_label, port) => {
    const provider = await connected(port());
    expect(await provider.query("SELECT '', ''")).toMatchObject({
      fields: ["(No column name)", "(No column name) (2)"],
      rows: [{ "(No column name)": "", "(No column name) (2)": "" }],
      rowCount: 1,
    });
  });

  test("and in a transaction", async () => {
    const provider = await connected(honest.port);
    await provider.beginTransaction();
    const result = await provider.queryInTransaction("SELECT a, a FROM t");
    await provider.rollbackTransaction();
    expect(result).toMatchObject(expected);
  });

  test.each([
    ["labels text utf8mb4", UTF8MB4_UNICODE_CI],
    ["labels text utf8mb3", UTF8MB3_GENERAL_CI],
  ])("keeps both values when the values are bound client-side (server %s)", async (_label, textLabel) => {
    const server = await startServer(textLabel, "refuses-prepare");
    try {
      const provider = await connected(server.port);
      expect(await provider.query("SELECT a, a FROM t WHERE v = ?", ["x"])).toMatchObject(expected);
      expect(server.received).toContain("SELECT a, a FROM t WHERE v = 'x'");
    } finally {
      server.close();
    }
  });
});
