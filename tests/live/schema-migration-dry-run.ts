/**
 * Live check that a dry run leaves a real PostgreSQL as it was, through the real migration route and the bundled
 * provider package.
 *
 * WHY THIS EXISTS, AND WHY IT CANNOT BE A UNIT TEST. That a ROLLBACK undoes DDL is the server's doing, and a mocked
 * provider only says what the test told it to. The script reads the schema, the running transactions and the relation
 * files before and after a dry run that passes and one that fails half way, and then applies the same migration, which
 * shows that it was one that changes the schema.
 *
 * As the user in the URL, it creates a throwaway database and drops it again either way, prints one line per case and
 * exits non-zero on the first failure. It is NOT in `bun run test`: the runner excludes `tests/live/` by name
 * (`EXCLUDED` in `tests/runner/discover.ts`). CI runs it in the "Functional Smoke (PostgreSQL)" job of
 * .github/workflows/ci.yml, against a throwaway postgres:17.
 *
 *   LIBREDB_LIVE_POSTGRES_URL='postgresql://postgres:pk@127.0.0.1:55432/postgres?sslmode=disable' \
 *     bun tests/live/schema-migration-dry-run.ts
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mock } from "bun:test";
import { Client } from "pg";
import * as realAuth from "@/lib/auth";
import { ASK_AS_RESULT } from "@/lib/api/run-confirmation-result";
import { transactionKey, transactionOwner } from "@/lib/api/transaction-ownership";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";
import { servingCommittedPackagesWithCode } from "../helpers/committed-package-catalog";
import { createMockRequest } from "../helpers/mock-next";

const raw = process.env.LIBREDB_LIVE_POSTGRES_URL;
if (!raw) throw new Error("Set LIBREDB_LIVE_POSTGRES_URL to the URL of a disposable PostgreSQL server.");
process.env.JWT_SECRET = randomBytes(32).toString("hex");

const session = { role: "admin" as const, username: "admin", iat: 1_700_000_000 };
mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: async () => session,
  readSession: async () => ({ kind: "authenticated", session }),
}));
const { POST } = await import("@/app/api/db/schema-migration/route");
const { clearProviderCache } = await import("@/lib/db/factory");

const server = new URL(raw);
const database = `dry_run_${randomBytes(6).toString("hex")}`;
const connection = {
  id: randomUUID(),
  name: "Disposable",
  type: "postgres",
  host: server.hostname,
  port: Number(server.port),
  user: decodeURIComponent(server.username),
  password: decodeURIComponent(server.password),
  database,
  createdAt: new Date(0),
};

const admin = new Client({ connectionString: raw });
await admin.connect();
await admin.query(`CREATE DATABASE ${database}`);
const url = new URL(raw);
url.pathname = `/${database}`;
const reader = new Client({ connectionString: url.toString() });

/** Every relation of `public` with its columns and its file, and the transactions others hold open on the database. */
async function state(): Promise<unknown> {
  const relations = await reader.query(
    `SELECT c.relname, c.relkind, c.relfilenode, array_agg(a.attname || ' ' || a.atttypid::regtype ORDER BY a.attnum)
       FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace GROUP BY 1, 2, 3 ORDER BY 1`,
  );
  const open = await reader.query(
    "SELECT count(*)::int AS open FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND datname = current_database() AND xact_start IS NOT NULL",
  );
  return { relations: relations.rows, open: open.rows[0].open };
}

async function migrate(sql: string, mode: "apply" | "dry-run"): Promise<MigrationExecutionResult> {
  const post = async (confirmation: unknown) => {
    const body = { mode, connection, sql, confirmation };
    return (await POST(createMockRequest("/api/db/schema-migration", { method: "POST", body }) as never)).json();
  };
  const offer = await post(ASK_AS_RESULT);
  assert.equal(offer.strategy, "transactional", JSON.stringify(offer));
  const result: MigrationExecutionResult = await post({ token: offer.confirmation.token });
  assert.equal(transactionOwner(transactionKey(connection.id)), null);
  return result;
}

const migration = (column: string) =>
  `CREATE TABLE trial (id integer PRIMARY KEY); ALTER TABLE original ADD COLUMN ${column} text; DROP TABLE legacy;`;

try {
  await reader.connect();
  installHostCore(createHostCore(), "test");
  installServerCatalog(await servingCommittedPackagesWithCode("provider-postgres"));
  await reader.query("CREATE TABLE original (id integer); CREATE TABLE legacy (id integer)");
  const before = await state();

  const passed = await migrate(migration("note"), "dry-run");
  assert.equal(passed.status, "dry_run_passed", JSON.stringify(passed));
  assert.equal(passed.rollback.outcome, "confirmed");
  assert.equal(passed.statementDurationsMs.length, 3);
  assert.deepEqual(await state(), before);
  console.log("ok   a dry run that passes leaves the schema as it was");

  const failed = await migrate(migration("id"), "dry-run");
  assert.equal(failed.status, "rolled_back", JSON.stringify(failed));
  assert.equal(failed.failedStatement?.index, 1);
  assert.deepEqual(failed.notExecutedStatements, [2]);
  assert.deepEqual(await state(), before);
  console.log("ok   a dry run that fails half way leaves the schema as it was");

  const applied = await migrate(migration("note"), "apply");
  assert.equal(applied.status, "applied", JSON.stringify(applied));
  assert.notDeepEqual(await state(), before);
  console.log("ok   the same migration applied changes it");
} finally {
  await clearProviderCache();
  forgetHostCore();
  forgetServerCatalog();
  await reader.end();
  await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  await admin.end();
}
