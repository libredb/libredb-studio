/**
 * The agent read-only execution profile's boundary, through the record Studio's host serves: an open that creates
 * nothing, an editor writing beside the profile, and ATTACH under the profile. Ported by title from the agent read-only
 * describe of Studio's legacy suite (tests/integration/db/sqlite-provider.test.ts at the parent of the move); the rest of
 * that describe is in sqlite-provider.test.ts.
 *
 * The boundary is the database's own read-only open and `query_only`, never a SQL classifier: each refusal drives the
 * statement straight through the profile and then reads the file back with an editor session.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import { AGENT_STATEMENTS, answered, callContext, opened, query, rejection } from "../helpers/served";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "sqlite-profile-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A file holding `t` with one seeded row, written and closed by an editor session. */
async function seeded(): Promise<string> {
  const file = join(dir, `agent-${crypto.randomUUID()}.db`);
  const { provider, handle } = await opened(file);
  await query(provider, handle, "CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
  await query(provider, handle, "INSERT INTO t (id, v) VALUES (1, 'seeded')");
  await provider.close(handle, callContext());
  return file;
}

/** The rows of `t` in `file`, read back through an editor session of its own. */
async function readBack(file: string): Promise<Record<string, unknown>[]> {
  const { provider, handle } = await opened(file);
  try {
    return (await query(provider, handle, "SELECT id, v FROM t ORDER BY id")).rows;
  } finally {
    await provider.close(handle, callContext());
  }
}

/** A read-only execute of `statement` on an agent session. */
async function readOnly(provider: ProviderImpl<ServedHandle>, handle: ServedHandle, statement: string) {
  return answered(
    await provider.console.execute(
      handle,
      { statement, page: { unlimited: true }, readOnly: { budget: { maxRows: 100, maxBytes: 64 * 1024 } } },
      callContext(),
    ),
  );
}

describe("the agent read-only execution profile (#328)", () => {
  test("a missing parent directory is not created either", async () => {
    const missingDir = join(dir, `not-created-${crypto.randomUUID()}`);
    await rejection(opened(join(missingDir, "absent.db"), { policy: AGENT_STATEMENTS }));
    expect(existsSync(missingDir)).toBe(false);
  });

  test("a writable provider on the same file still writes while the profile is open", async () => {
    const file = await seeded();
    const agent = await opened(file, { policy: AGENT_STATEMENTS });
    const editor = await opened(file);
    try {
      expect((await query(editor.provider, editor.handle, "INSERT INTO t (id, v) VALUES (2, 'editor')")).rowCount).toBe(
        1,
      );
      expect((await readOnly(agent.provider, agent.handle, "SELECT COUNT(*) AS c FROM t")).rows).toEqual([{ c: 2 }]);
    } finally {
      await editor.provider.close(editor.handle, callContext());
      await agent.provider.close(agent.handle, callContext());
    }
  });

  test("attaching a second database creates nothing and cannot be written through", async () => {
    const file = await seeded();
    const other = await seeded();
    const absent = join(dir, `attach-absent-${crypto.randomUUID()}.db`);
    const { provider, handle } = await opened(file, { policy: AGENT_STATEMENTS });
    try {
      // A missing file is not created by ATTACH either: the same no-create property as the profile's own open.
      await rejection(readOnly(provider, handle, `ATTACH DATABASE '${absent}' AS absent`));
      expect(existsSync(absent)).toBe(false);
      // An existing file attaches, read-only as the handle is, so a write through it is refused...
      await readOnly(provider, handle, `ATTACH DATABASE '${other}' AS other`);
      await rejection(readOnly(provider, handle, "INSERT INTO other.t (id, v) VALUES (2, 'x')"));
      expect(await readBack(other)).toEqual([{ id: 1, v: "seeded" }]);
      // ...but its rows become readable, and node:sqlite offers no authorizer that would stop that: the control for an
      // out-of-scope read through ATTACH is Studio's input-stage denial of the statement, which is why that denial exists.
      expect((await readOnly(provider, handle, "SELECT v FROM other.t")).rows).toEqual([{ v: "seeded" }]);
      await readOnly(provider, handle, "DETACH DATABASE other");
      await rejection(readOnly(provider, handle, "DETACH DATABASE main"));
    } finally {
      await provider.close(handle, callContext());
    }
  });
});
