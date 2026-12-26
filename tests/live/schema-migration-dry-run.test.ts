/** Requires PostgreSQL tools on PATH. Starts an isolated loopback cluster with a random login. */
import { expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { randomUUID, randomInt } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { ASK_AS_RESULT } from "@/lib/api/run-confirmation-result";
import { transactionKey, transactionOwner } from "@/lib/api/transaction-ownership";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { servingCommittedPackagesWithCode } from "../helpers/committed-package-catalog";
import { createMockRequest } from "../helpers/mock-next";
import type { MigrationExecutionResult } from "@/lib/schema-diff/migration-execution-types";

const auth = await import("@/lib/auth");
const session = { role: "admin", username: "admin", iat: 1700000000 };
mock.module("@/lib/auth", () => ({
  ...auth,
  getSession: async () => session,
  readSession: async () => ({ kind: "authenticated", session }),
}));
const { POST } = await import("@/app/api/db/schema-migration/route");
const { clearProviderCache } = await import("@/lib/db/factory");

test("the real migration route leaves the same schema after success and failure", async () => {
  const initdb = Bun.which("initdb");
  if (!initdb) throw new Error("Install PostgreSQL server tools and put initdb on PATH to run this test.");
  // Use one installation for the cluster and its clients, even with multiple versions on PATH.
  const pgCtl = join(dirname(initdb), "pg_ctl");
  const psql = join(dirname(initdb), "psql");
  const dir = mkdtempSync(join(tmpdir(), "studio-dry-"));
  const data = join(dir, "cluster");
  const password = randomUUID();
  const port = randomInt(49152, 65535);
  const host = "127.0.0.1";
  const user = "studio";
  const database = "postgres";
  const connection = {
    id: randomUUID(),
    name: "Disposable",
    type: "postgres",
    host,
    port,
    user,
    database,
    password,
    createdAt: new Date(0),
  };
  const read = (sql: string) =>
    execFileSync(
      psql,
      ["-XAt", "-v", "ON_ERROR_STOP=1", "-h", host, "-p", String(port), "-U", user, "-d", database, "-c", sql],
      { encoding: "utf8", env: { ...process.env, PGPASSWORD: password } },
    );
  const schema = () =>
    read(
      "SELECT table_name,column_name,data_type FROM information_schema.columns WHERE table_schema='public' ORDER BY 1,2",
    );
  let started = false;
  try {
    writeFileSync(join(dir, "login"), password + "\n", { mode: 0o600 });
    execFileSync(initdb, ["-D", data, "-U", user, "-A", "scram-sha-256", "--pwfile=" + join(dir, "login")]);
    execFileSync(pgCtl, ["-D", data, "-l", join(dir, "log"), "-o", `-h ${host} -p ${port} -k ''`, "-w", "start"]);
    started = true;
    installHostCore(createHostCore(), "test");
    installServerCatalog(await servingCommittedPackagesWithCode("provider-postgres"));
    read("CREATE TABLE original (id integer)");
    const before = schema();
    expect(before).toContain("original");
    for (const fail of [false, true]) {
      const sql = `CREATE TABLE trial(id integer); ALTER TABLE original ADD COLUMN ${fail ? "id" : "note"} text; CREATE TABLE later(id integer);`;
      const post = async (confirmation: unknown) => {
        const body = { mode: "dry-run", sourceConnectionId: connection.id, connection, sql, confirmation };
        const response = await POST(createMockRequest("/api/db/schema-migration", { method: "POST", body }) as never);
        return response.json();
      };
      const offer = await post(ASK_AS_RESULT);
      const result: MigrationExecutionResult = await post({ token: offer.confirmation.token });
      expect(result.status).toBe(fail ? "rolled_back" : "dry_run_passed");
      expect(result.rollback.outcome).toBe("confirmed");
      expect(result.dryRun?.map((unit) => unit.status)).toEqual(
        fail ? ["passed", "failed", "not-run"] : ["passed", "passed", "passed"],
      );
      expect(schema()).toBe(before);
      expect(transactionOwner(transactionKey(connection.id))).toBeNull();
      expect(
        read(
          "SELECT count(*) FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND datname=current_database() AND xact_start IS NOT NULL",
        ).trim(),
      ).toBe("0");
    }
  } finally {
    await clearProviderCache();
    forgetHostCore();
    forgetServerCatalog();
    if (started) execFileSync(pgCtl, ["-D", data, "-m", "fast", "-w", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
