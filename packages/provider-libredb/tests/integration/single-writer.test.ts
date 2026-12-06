/**
 * One writer per LibreDB file in this process (src/handles.ts): the kernel takes an exclusive `<file>.lock` on open and
 * refuses a second open of a file it holds with `LOCKED`, while Studio's host opens a session per use (the editor, Test
 * Connection, the operations profile, an agent run), so the package shares the one handle it holds among them.
 *
 * Measured against the legacy provider at 1689df5c3, where Studio's factory lent an open handle to the second caller
 * (`findOpenSingleWriterProvider`): every case here is a case that lending answered, now answered by the package alone.
 * The agent statement session takes no lock (src/read-only-file.ts), so it opens its own handle beside the writer.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import {
  AGENT_STATEMENTS,
  callContext,
  OPERATIONS,
  opened,
  query,
  readOnly,
  refusalOf,
  rejection,
  served,
  openContext,
} from "../helpers/served";

const LOCKED =
  "LibreDB file is already open by another process (exclusive lock). Close the other writer, or wait for its lock to be released.";

const directories: string[] = [];
/** Every session a test opened, closed after it whatever it asserted. */
const sessions: { close: () => Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function storeFile(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "libredb-single-writer-"));
  directories.push(directory);
  return path.join(directory, "store.libredb");
}

/** A served session on `file`, closed after the test unless the test closes it first. */
async function session(file: string, policy = openContext(file).policy) {
  const { provider, handle } = await opened(file, { policy });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await provider.close(handle, callContext());
  };
  sessions.push({ close });
  return { provider, handle: handle as ServedHandle, close };
}

describe("one writer per file", () => {
  test("two editor sessions on one file share one handle, and the file's lock is gone once both closed", async () => {
    const file = storeFile();
    const first = await session(file);
    const second = await session(file);
    await query(first.provider, first.handle, "put users:1 Ada");
    expect((await query(second.provider, second.handle, "get users:1")).rows).toEqual([
      { key: "users:1", value: "Ada" },
    ]);
    expect(existsSync(`${file}.lock`)).toBe(true);
    await first.close();
    // The second session still holds the handle: closing the first released nothing.
    expect((await query(second.provider, second.handle, "get users:1")).rows).toEqual([
      { key: "users:1", value: "Ada" },
    ]);
    expect(existsSync(`${file}.lock`)).toBe(true);
    await second.close();
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  test("Test Connection beside an editor session answers connected", async () => {
    const file = storeFile();
    const editor = await session(file);
    await query(editor.provider, editor.handle, "put config:theme dark");
    const check = await session(file);
    expect(await check.provider.health(check.handle, callContext())).toMatchObject({ activeConnections: 1 });
    await check.close();
    expect((await query(editor.provider, editor.handle, "get config:theme")).rows).toEqual([
      { key: "config:theme", value: "dark" },
    ]);
  });

  test("an operations session beside an editor session reads the editor's writes", async () => {
    const file = storeFile();
    const editor = await session(file);
    await query(editor.provider, editor.handle, "put users:1 Ada");
    const operations = await session(file, OPERATIONS);
    expect(
      await operations.provider.objects?.tree?.(operations.handle, { action: "count", container: [] }, callContext()),
    ).toEqual({ counts: { table: { count: 0 }, collection: { count: 0 }, keyspace: { count: 1 } } });
    await query(editor.provider, editor.handle, "put users:2 Grace");
    expect(
      await operations.provider.monitoring?.panel?.(operations.handle, { panel: "tables" }, callContext()),
    ).toEqual({
      tables: [{ schemaName: "kv", tableName: "users:*", rowCount: 2, totalSize: "N/A", totalSizeBytes: 0 }],
    });
  });

  test("an operations session opened first holds the file read-only, so an editor open is refused with LOCKED until it closes", async () => {
    const file = storeFile();
    const editor = await session(file);
    await query(editor.provider, editor.handle, "put users:1 Ada");
    await editor.close();
    const operations = await session(file, OPERATIONS);
    const provider = served();
    expect(refusalOf(await rejection(provider.open(openContext(file))))).toEqual({
      kind: "connection",
      message: LOCKED,
    });
    await operations.close();
    const reopened = await session(file);
    expect((await query(reopened.provider, reopened.handle, "get users:1")).rows).toEqual([
      { key: "users:1", value: "Ada" },
    ]);
  });

  test("an operations session never creates the file or its lock", async () => {
    const file = storeFile();
    const provider = served();
    const refusal = refusalOf(await rejection(provider.open(openContext(file, { policy: OPERATIONS }))));
    expect(refusal).toEqual({
      kind: "connection",
      message: `The LibreDB file ${file} does not exist. The agent opens an existing file only and creates none.`,
    });
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  test("an agent statement session beside the writer reads the committed keys and sees a later commit", async () => {
    const file = storeFile();
    const editor = await session(file);
    await query(editor.provider, editor.handle, "put users:1 Ada");
    const agent = await session(file, AGENT_STATEMENTS);
    expect((await readOnly(agent.provider, agent.handle, "prefix users:")).rows).toEqual([
      { key: "users:1", value: "Ada" },
    ]);
    await query(editor.provider, editor.handle, "put users:2 Grace");
    expect((await readOnly(agent.provider, agent.handle, "prefix users:")).rows).toEqual([
      { key: "users:1", value: "Ada" },
      { key: "users:2", value: "Grace" },
    ]);
    // The agent's object reads see the later commit too: the held snapshot is reopened when the file changed.
    expect(
      await agent.provider.objects?.tree?.(agent.handle, { action: "count", container: [] }, callContext()),
    ).toEqual({
      counts: { table: { count: 0 }, collection: { count: 0 }, keyspace: { count: 1 } },
    });
    await agent.close();
    // The agent's session took no lock, so the writer's lock is the one that stays.
    expect(existsSync(`${file}.lock`)).toBe(true);
  });
});
