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
 * Studio's factory records the file an editor session holds and the posture it holds it under, so Test Connection
 * beside it asks for an open under the writer's posture, which the instance cache answers with the writer's database on
 * every platform, and a reopen under another posture closes the stale session first
 * (tests/isolated/factory-single-writer-package.test.ts). A read-only open there would be refused on Windows, and an
 * open under the other posture is refused by DuckDB everywhere.
 *
 * An in-memory database is its own database per session. The read-only sessions (the agent's statement session and the
 * read-only metadata session the grounding walk and the MCP tools read through) are never lent the writer: each opens
 * its own read-only handle, which Linux and macOS admit beside a writer and Windows refuses (CI run 47643337025), a
 * refusal the package answers in a plain sentence. Both platform answers are held below, and the sentence on every
 * platform through a driver that refuses as Windows does.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { OpenPolicy, ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import type { DuckDBDriver } from "../../src/driver";
import {
  AGENT_STATEMENTS,
  answered,
  callContext,
  DENIED_EDITOR,
  EDITOR,
  opened,
  query,
  READ_ONLY_METADATA,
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

/**
 * Windows refuses a read-only open of a file this process already holds read-write (`IO Error: Cannot open file
 * "<path>": The process cannot access the file because it is being used by another process.`, measured on
 * windows-latest in CI run 47643337025), while Linux and macOS admit it. Read once here, so each arm of the case below
 * asserting this platform's answer is the only place the platform decides anything.
 */
const PLATFORM_REFUSES_READ_ONLY_BESIDE_WRITER = process.platform === "win32";

/** The start of the package's sentence for a read-only open refused beside this process's writer on `file`. */
function besideWriterSentence(file: string): string {
  return `DuckDB database ${file} is open read-write in this Studio's editor session, and this platform refuses a second, read-only open of a file the Studio process already holds, so the read-only session the agent and MCP tools read through cannot open it.`;
}

/**
 * The driver of `@duckdb/node-api` with Windows' refusal of a read-only open built in, so the package's answer to it is
 * held on every platform: `fromCache` (every shared writer's open) is the real driver's, and `create` refuses a
 * configuration with `access_mode` `READ_ONLY` in the words measured on windows-latest. A plain subclass of a fresh
 * import, no module mocked.
 */
async function refusingReadOnlyOpen(): Promise<DuckDBDriver> {
  const { DuckDBInstance } = await import("@duckdb/node-api");
  class RefusingReadOnlyOpen extends DuckDBInstance {
    static override async create(
      file?: string,
      options?: Record<string, string>,
    ): Promise<InstanceType<typeof DuckDBInstance>> {
      if (options?.access_mode === "READ_ONLY") {
        throw new Error(
          `IO Error: Cannot open file "${file}": The process cannot access the file because it is being used by another process.`,
        );
      }
      return DuckDBInstance.create(file, options);
    }
  }
  return { DuckDBInstance: RefusingReadOnlyOpen };
}

/** `statement` read on a read-only session: a read-only execute on the statement session, a plain one on the metadata session. */
async function readOnlyRead(
  served: { provider: ProviderImpl<ServedHandle>; handle: ServedHandle },
  policy: OpenPolicy,
  statement: string,
) {
  return answered(
    await served.provider.console.execute(
      served.handle,
      {
        statement,
        page: { unlimited: true },
        ...(policy.sendsStatements ? { readOnly: { budget: { maxRows: 10, maxBytes: 10_000 } } } : {}),
      },
      callContext(),
    ),
  );
}

describe.each([
  ["the agent's read-only statement session", AGENT_STATEMENTS],
  ["the read-only metadata session", READ_ONLY_METADATA],
])("beside the shared writer, %s", (label, policy) => {
  const slug = policy.sendsStatements ? "statements" : "metadata";

  test(`${label}, refused by the platform beside this process's writer, answers the plain sentence`, async () => {
    const file = path.join(root, `refused-beside-${slug}.duckdb`);
    await session(file, { policy: EDITOR });
    const refused = refusalOf(await rejection(opened(file, { policy, loadDriver: refusingReadOnlyOpen })));

    expect(refused.kind).toBe("connection");
    expect(refused.message).toStartWith(besideWriterSentence(file));
    expect(refused.message).toContain("Engine message: IO Error");
  });

  test(`${label} with no writer held, refused the same way, answers the generic open failure`, async () => {
    const file = path.join(root, `refused-alone-${slug}.duckdb`);
    const writer = await session(file, { policy: EDITOR });
    await query(writer.provider, writer.handle, "CREATE TABLE t (i INTEGER)");
    await close(writer);
    const refused = refusalOf(await rejection(opened(file, { policy, loadDriver: refusingReadOnlyOpen })));

    expect(refused.kind).toBe("connection");
    expect(refused.message).toStartWith(`Failed to open DuckDB database ${file}: IO Error`);
  });

  test(`${label} beside the shared writer: its own read-only handle on Linux and macOS, the plain sentence on Windows`, async () => {
    const file = path.join(root, `beside-${slug}.duckdb`);
    const writer = await session(file, { policy: EDITOR });
    await query(writer.provider, writer.handle, "CREATE TABLE t (i INTEGER)");
    await query(writer.provider, writer.handle, "INSERT INTO t VALUES (1)");
    await query(writer.provider, writer.handle, "CHECKPOINT");

    if (PLATFORM_REFUSES_READ_ONLY_BESIDE_WRITER) {
      const refused = refusalOf(await rejection(opened(file, { policy })));
      expect(refused.kind).toBe("connection");
      expect(refused.message).toStartWith(besideWriterSentence(file));
      expect(refused.message).toContain("Engine message: IO Error");
    } else {
      // Never lent the writer: its own handle, read-only and with every file route closed.
      const reader = await session(file, { policy });
      const settings = await readOnlyRead(
        reader,
        policy,
        "SELECT name, value FROM duckdb_settings() WHERE name IN ('access_mode', 'enable_external_access') ORDER BY name",
      );
      expect(settings.rows).toEqual([
        { name: "access_mode", value: "read_only" },
        { name: "enable_external_access", value: "false" },
      ]);
      expect((await readOnlyRead(reader, policy, "SELECT count(*)::INTEGER AS n FROM t")).rows).toEqual([{ n: 1 }]);
    }
  });
});

describe.each([
  ["an admin's editor", EDITOR],
  ["the denied posture", DENIED_EDITOR],
])("Test Connection beside a writer of %s", (_label, posture) => {
  test("its open, under the writer's posture and sent no statement, is served the writer's database", async () => {
    // Test Connection's open beside a session that holds the file (`testConnection` in src/lib/api/test-connection.ts):
    // Studio's factory asks for the writer's posture, and the open is not read-only, as `packageOpenContext` hands a
    // non-read-only open, so the instance cache answers it with the writer's database on every platform.
    const catalog = `test-beside-${posture.allowExternalFileAccess}`;
    const file = path.join(root, `${catalog}.duckdb`);
    const writer = await session(file, { policy: posture });
    const beside = await session(file, { policy: { ...posture, sendsStatements: false } });
    // A table the writer creates after the test's open is in the test session's tree: one database, not a copy.
    await query(writer.provider, writer.handle, "CREATE TABLE u (i INTEGER)");
    const tree = beside.provider.objects?.tree;
    if (tree === undefined) throw new Error("tree is not served");
    expect(
      await tree(beside.handle, { action: "list", container: [catalog, "main"], kind: "table" }, callContext()),
    ).toMatchObject({ objects: [{ path: [catalog, "main", "u"], name: "u", kind: "table" }] });

    expect(await beside.provider.health(beside.handle, callContext())).toMatchObject({
      databaseSize: expect.any(String),
    });
    // Its close drops only its own reference: the writer goes on writing and reads its own rows.
    await close(beside);
    await query(writer.provider, writer.handle, "INSERT INTO u VALUES (1)");
    expect((await query(writer.provider, writer.handle, "SELECT count(*)::INTEGER AS n FROM u")).rows).toEqual([
      { n: 1 },
    ]);
  });
});

describe("beside the shared writer", () => {
  test("two in-memory sessions are two databases", async () => {
    const first = await session(":memory:");
    const second = await session(":memory:");
    await query(first.provider, first.handle, "CREATE TABLE t (i INTEGER)");

    const refused = refusalOf(await rejection(query(second.provider, second.handle, "SELECT * FROM t")));
    expect(refused.message).toStartWith("Catalog Error");
  });
});
