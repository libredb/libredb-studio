/**
 * A migration through the real PostgreSQL provider package: the route, the factory, the host core and the package's own
 * console calls, against a TCP listener of this file that speaks the part of the PostgreSQL protocol they use, so no
 * database is needed. tests/api/db/schema-migration.test.ts answers in the package's place; what the package itself
 * says of a BEGIN, a COMMIT and a ROLLBACK is held here. Only the session is mocked, to answer as an admin.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { ASK_AS_RESULT } from "@/lib/api/run-confirmation-result";
import { transactionKey, transactionOwner } from "@/lib/api/transaction-ownership";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";
import { servingCommittedPackagesWithCode } from "../../helpers/committed-package-catalog";
import { createMockRequest } from "../../helpers/mock-next";

const realAuth = await import("@/lib/auth");
const session = { role: "admin", username: "admin", iat: 1_700_000_000 };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: mock(async () => session),
  readSession: mock(async () => ({ kind: "authenticated", session })),
}));

const { POST } = await import("@/app/api/db/schema-migration/route");
const { clearProviderCache } = await import("@/lib/db/factory");

/** The statements the listener was sent, in order. */
const sent: string[] = [];

const POSTGRES = "PostgreSQL 16.0 on x86_64-pc-linux-gnu, compiled by gcc (GCC) 13.2.0, 64-bit";
/** A server of PostgreSQL's protocol that does not undo its DDL. */
const COCKROACH = "CockroachDB CCL v26.4.1 (x86_64-pc-linux-gnu, built 2026/11/12 19:17:49, go1.26.10)";

/** What the listener answers to `version()`, by which the package knows the server it opened. */
let serverVersion = POSTGRES;

/** One message of the server: its type, its length, which counts itself, and its body. */
function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

/** Fields of a message, each ended by a zero byte. */
const fields = (...texts: string[]): Buffer => Buffer.from(texts.map((text) => `${text}\0`).join(""));

/** Serves one session: it accepts every statement but one that names "refused", as a server does inside a transaction. */
function serve(socket: Socket): void {
  let unread: Buffer = Buffer.alloc(0);
  let started = false;
  let status: "I" | "T" | "E" = "I";
  let parsed = "";
  // An error skips what follows it up to the Sync, as the protocol has it.
  let skipping = false;

  const run = (sql: string): Buffer => {
    sent.push(sql);
    if (sql.includes("refused")) {
      status = "E";
      return message("E", fields("SERROR", "C42P07", 'Mrelation "refused" already exists', ""));
    }
    const [word] = sql.toUpperCase().split(/\s/);
    if (sql.includes("version()")) {
      // One text column and one row.
      const column = Buffer.alloc(18);
      column.writeInt32BE(25, 6);
      column.writeInt16BE(-1, 10);
      column.writeInt32BE(-1, 12);
      const one = Buffer.from([0, 1]);
      const length = Buffer.alloc(4);
      length.writeInt32BE(Buffer.byteLength(serverVersion));
      return Buffer.concat([
        message("T", Buffer.concat([one, fields("version"), column])),
        message("D", Buffer.concat([one, length, Buffer.from(serverVersion)])),
        message("C", fields("SELECT 1")),
      ]);
    }
    if (word === "BEGIN") status = "T";
    if (word === "COMMIT" || word === "ROLLBACK") status = "I";
    return message("C", fields(word));
  };
  const ready = () => message("Z", Buffer.from(status));
  const answer = (type: string, body: Buffer): Buffer => {
    const text = body.toString("utf8");
    if (type === "Q") return Buffer.concat([run(text.slice(0, -1)), ready()]);
    if (type === "S") {
      skipping = false;
      return ready();
    }
    if (skipping) return Buffer.alloc(0);
    if (type === "P") {
      parsed = text.split("\0")[1];
      return message("1");
    }
    if (type === "B") return message("2");
    if (type === "D") return message("n");
    if (type === "E") {
      const outcome = run(parsed);
      skipping = status === "E";
      return outcome;
    }
    return Buffer.alloc(0);
  };

  socket.on("error", () => {});
  socket.on("data", (chunk: Buffer) => {
    unread = Buffer.concat([unread, chunk]);
    while (unread.length >= 8 || (started && unread.length >= 5)) {
      if (!started) {
        const encryption = unread.readInt32BE(4) !== 196_608;
        unread = unread.subarray(unread.readInt32BE(0));
        started = !encryption;
        const greeting = [
          message("R", Buffer.alloc(4)),
          message("S", fields("server_version", "16.0")),
          message("S", fields("client_encoding", "UTF8")),
          message("S", fields("standard_conforming_strings", "on")),
          ready(),
        ];
        socket.write(encryption ? "N" : Buffer.concat(greeting));
        continue;
      }
      const end = unread.readInt32BE(1) + 1;
      if (unread.length < end) return;
      socket.write(answer(String.fromCharCode(unread[0]), unread.subarray(5, end)));
      unread = unread.subarray(end);
    }
  });
}

let listener: Server;

beforeAll(async () => {
  installHostCore(createHostCore(), "test");
  installServerCatalog(await servingCommittedPackagesWithCode("provider-postgres"));
  listener = createServer(serve);
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  await clearProviderCache();
  forgetServerCatalog();
  forgetHostCore();
  await new Promise<void>((resolve) => listener.close(() => resolve()));
});

beforeEach(() => {
  sent.length = 0;
  serverVersion = POSTGRES;
  clearRateLimitState();
});

describe("POST /api/db/schema-migration through the PostgreSQL package", () => {
  /** Confirms and applies `sql` on a session of its own, and answers the result with the statements the server got. */
  async function apply(id: string, sql: string, mode: "apply" | "dry-run" = "apply") {
    const { port } = listener.address() as { port: number };
    const connection = {
      id,
      name: "Real package",
      type: "postgres",
      host: "127.0.0.1",
      port,
      user: "studio",
      password: randomUUID(),
      database: "appdb",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    const post = async (confirmation: unknown) => {
      const body = { connection, mode, sql, confirmation };
      const response = await POST(createMockRequest("/api/db/schema-migration", { method: "POST", body }) as never);
      return response.json();
    };
    const offer = (await post(ASK_AS_RESULT)) as { confirmation: { token: string } } | { error: string };
    if ("error" in offer) throw new Error(offer.error);
    sent.length = 0;
    const result = (await post({ token: offer.confirmation.token })) as MigrationExecutionResult;
    // Before them the package reads what it needs of the server it opened.
    return { result, statements: sent.slice(sent.lastIndexOf("BEGIN")) };
  }

  test("runs BEGIN, the statements in order and COMMIT, and reports them applied", async () => {
    const { result, statements } = await apply(
      "real-package-applied",
      'BEGIN;\nCREATE TABLE "public"."t1" ("id" INTEGER);\nCREATE TABLE "public"."t2" ("id" INTEGER);\nCOMMIT;',
    );
    expect(result).toMatchObject({
      status: "applied",
      strategy: "transactional",
      appliedStatements: [0, 1],
      message: "Migration applied successfully.",
    });
    expect(statements).toEqual([
      "BEGIN",
      'CREATE TABLE "public"."t1" ("id" INTEGER)',
      'CREATE TABLE "public"."t2" ("id" INTEGER)',
      "COMMIT",
    ]);
    expect(transactionOwner(transactionKey("real-package-applied"))).toBeNull();
  });

  test("rolls back at the statement the server refuses, and reports the ones before it as rolled back", async () => {
    const { result, statements } = await apply(
      "real-package-refused",
      'BEGIN;\nCREATE TABLE "public"."t1" ("id" INTEGER);\nCREATE TABLE "public"."refused" ("id" INTEGER);\nCREATE TABLE "public"."t3" ("id" INTEGER);\nCOMMIT;',
    );
    expect(result).toMatchObject({
      status: "rolled_back",
      strategy: "transactional",
      appliedStatements: [],
      rolledBackStatements: [0],
      failedStatement: { index: 1, error: 'relation "refused" already exists' },
      notExecutedStatements: [2],
      rollback: { attempted: true, outcome: "confirmed" },
    });
    expect(statements).toEqual([
      "BEGIN",
      'CREATE TABLE "public"."t1" ("id" INTEGER)',
      'CREATE TABLE "public"."refused" ("id" INTEGER)',
      "ROLLBACK",
    ]);
    expect(transactionOwner(transactionKey("real-package-refused"))).toBeNull();
  });

  test("a dry run ends in the ROLLBACK the package answers, and not in a COMMIT", async () => {
    const { result, statements } = await apply(
      "real-package-dry-run",
      'BEGIN;\nCREATE TABLE "public"."t1" ("id" INTEGER);\nCOMMIT;',
      "dry-run",
    );
    expect(result).toMatchObject({ status: "dry_run_passed", rollback: { attempted: true, outcome: "confirmed" } });
    expect(statements).toEqual(["BEGIN", 'CREATE TABLE "public"."t1" ("id" INTEGER)', "ROLLBACK"]);
  });

  test("a server the package does not know to undo DDL gets its statements one by one, and no dry run", async () => {
    serverVersion = COCKROACH;
    const sql =
      'BEGIN;\nCREATE TABLE "public"."t1" ("id" INTEGER);\nCREATE TABLE "public"."t2" ("id" INTEGER);\nCOMMIT;';
    await expect(apply("real-package-other-dry-run", sql, "dry-run")).rejects.toThrow(
      "The connected server may keep DDL that a ROLLBACK was to undo.",
    );
    expect(sent.filter((statement) => statement.startsWith("CREATE"))).toEqual([]);
    const { result } = await apply("real-package-other", sql);
    expect(result).toMatchObject({ status: "applied", strategy: "sequential", appliedStatements: [0, 1] });
    expect(sent).not.toContain("BEGIN");
  });
});
