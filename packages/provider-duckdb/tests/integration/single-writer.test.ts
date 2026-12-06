/**
 * One writer per database file, kept by the package (D6 of the move): a read-write session opens its file through
 * DuckDB's own instance cache (`DuckDBInstance.fromCache`), so every read-write session of this process on one file
 * and under one file access posture shares one database, and a read-write open under the other posture is refused by
 * DuckDB instead of opening a second writer.
 *
 * Why it matters, measured on DuckDB v1.5.5: a second `DuckDBInstance.create` on a file this process holds read-write
 * opens, and the two handles each keep their own catalog and write their own checkpoint over the file, so one loses the
 * other's rows. Studio's host opens a session per caller (Test Connection beside an editor, for one), and the
 * single-writer borrow of Studio's factory lends nothing to a package's session, so the package holds the line itself.
 * Studio's factory records the file an editor session holds, so Test Connection beside it asks for the read-only open
 * and a reopen under another posture closes the stale session first (tests/isolated/factory-single-writer-package.test.ts).
 *
 * An in-memory database is its own database per session, and the agent's read-only session and Test Connection's
 * read-only open read the file beside a writer, as the legacy provider's read-only handle did.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import {
  AGENT_STATEMENTS,
  answered,
  callContext,
  DENIED_EDITOR,
  EDITOR,
  opened,
  query,
  refusalOf,
  rejection,
} from "../helpers/served";

let root = "";
let open: { provider: ProviderImpl<ServedHandle>; handle: ServedHandle }[] = [];

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "duckdb-single-writer-"));
});

afterEach(async () => {
  for (const { provider, handle } of open.reverse()) await provider.close(handle, callContext());
  open = [];
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A served session on `file` under `opening`, closed after the test unless the test closes it. */
async function session(file: string, opening: Parameters<typeof opened>[1] = {}) {
  const served = await opened(file, opening);
  open.push(served);
  return served;
}

/** Closes `served` now, and drops it from the sessions the test closes. */
async function close(served: { provider: ProviderImpl<ServedHandle>; handle: ServedHandle }) {
  open = open.filter((item) => item !== served);
  await served.provider.close(served.handle, callContext());
}

async function count(served: { provider: ProviderImpl<ServedHandle>; handle: ServedHandle }): Promise<unknown> {
  return (await query(served.provider, served.handle, "SELECT count(*)::INTEGER AS n FROM t")).rows[0]?.n;
}

describe.each([
  ["an admin's editor", EDITOR],
  ["the denied posture", DENIED_EDITOR],
])("two read-write sessions on one file under %s", (_label, policy) => {
  test("share one database: each sees the rows the other writes after both opened", async () => {
    const file = path.join(root, `shared-${policy.allowExternalFileAccess}.duckdb`);
    const first = await session(file, { policy });
    const second = await session(file, { policy });
    await query(first.provider, first.handle, "CREATE TABLE t (i INTEGER)");
    await query(first.provider, first.handle, "INSERT INTO t VALUES (1)");

    expect(await count(second)).toBe(1);
    await query(second.provider, second.handle, "INSERT INTO t VALUES (2)");
    expect(await count(first)).toBe(2);
  });

  test("closing one leaves the other working", async () => {
    const file = path.join(root, `closing-${policy.allowExternalFileAccess}.duckdb`);
    const first = await session(file, { policy });
    const second = await session(file, { policy });
    await query(first.provider, first.handle, "CREATE TABLE t (i INTEGER)");
    await close(first);

    await query(second.provider, second.handle, "INSERT INTO t VALUES (1)");
    expect(await count(second)).toBe(1);
  });
});

describe("the other posture beside a writer", () => {
  test("a read-write open under the other posture is refused by DuckDB while a writer holds the file", async () => {
    const file = path.join(root, "postures.duckdb");
    await session(file, { policy: EDITOR });
    const refused = refusalOf(await rejection(opened(file, { policy: DENIED_EDITOR })));

    expect(refused.kind).toBe("connection");
    expect(refused.message).toContain("Can't open a connection to same database file with a different configuration");
  });

  test("once every session on the file has closed, the other posture opens it", async () => {
    const file = path.join(root, "postures-after.duckdb");
    const first = await session(file, { policy: EDITOR });
    await query(first.provider, first.handle, "CREATE TABLE t (i INTEGER)");
    await query(first.provider, first.handle, "INSERT INTO t VALUES (1)");
    await close(first);

    const denied = await session(file, { policy: DENIED_EDITOR });
    expect(await count(denied)).toBe(1);
  });
});

describe("beside the shared writer", () => {
  test("the agent's read-only session opens the file read-only and reads it", async () => {
    const file = path.join(root, "agent-beside.duckdb");
    const writer = await session(file, { policy: EDITOR });
    await query(writer.provider, writer.handle, "CREATE TABLE t (i INTEGER)");
    await query(writer.provider, writer.handle, "INSERT INTO t VALUES (1)");
    await query(writer.provider, writer.handle, "CHECKPOINT");
    const agent = await session(file, { policy: AGENT_STATEMENTS });
    const answer = await agent.provider.console.execute(
      agent.handle,
      {
        statement: "SELECT count(*)::INTEGER AS n FROM t",
        page: { unlimited: true },
        readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } },
      },
      callContext(),
    );

    expect((await answered(answer)).rows).toEqual([{ n: 1 }]);
  });

  test("a read-only open under the other posture reads the file beside the writer", async () => {
    // Test Connection's open beside a session that holds the file (`testConnection` in src/lib/api/test-connection.ts):
    // the read-only policy with file access off, which Studio's factory asks for whatever posture the writer has.
    const file = path.join(root, "test-beside.duckdb");
    const writer = await session(file, { policy: EDITOR });
    await query(writer.provider, writer.handle, "CREATE TABLE t (i INTEGER)");
    await query(writer.provider, writer.handle, "INSERT INTO t VALUES (1)");
    await query(writer.provider, writer.handle, "CHECKPOINT");
    const beside = await session(file, {
      policy: { ...DENIED_EDITOR, readOnly: true, sendsStatements: false },
    });

    expect(await beside.provider.health(beside.handle, callContext())).toMatchObject({
      databaseSize: expect.any(String),
    });
    // Its close writes nothing over the file: the writer goes on writing and reads its own rows.
    await close(beside);
    await query(writer.provider, writer.handle, "INSERT INTO t VALUES (2)");
    expect(await count(writer)).toBe(2);
  });

  test("two in-memory sessions are two databases", async () => {
    const first = await session(":memory:");
    const second = await session(":memory:");
    await query(first.provider, first.handle, "CREATE TABLE t (i INTEGER)");

    const refused = refusalOf(await rejection(query(second.provider, second.handle, "SELECT * FROM t")));
    expect(refused.message).toStartWith("Catalog Error");
  });
});
