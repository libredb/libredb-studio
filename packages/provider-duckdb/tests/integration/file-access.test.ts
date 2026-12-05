/**
 * The file access posture, through the record Studio's host serves (non-admin DuckDB file access): the engine half of
 * Studio's route test (tests/api/db/duckdb-file-access.test.ts at 1689df5c3), titles kept, over the real DuckDB engine.
 *
 * Studio derives the posture from the signed-in role and the resolved connection and hands it to the open as
 * `policy.allowExternalFileAccess`, which it reads the manifest's grants for (`readsFileAccessPosture`); which role
 * gets which posture, a body that claims the other one, a seed every role can use and the routes' answers are Studio's
 * and stay in Studio's route test. What is the package's is what each posture's handle lets a statement reach: an
 * editor opened with file access denied (`DENIED_EDITOR`) has the engine refuse every read or write of a file other
 * than its database's own, and an admin's editor (`EDITOR`) keeps that reach.
 *
 * The connection is `:memory:`, so the file-read vector is shown to be independent of the target. The value every
 * scratch file holds is made at run time and is never a real credential.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { OpenPolicy, ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import { callContext, DENIED_EDITOR, EDITOR, opened, query, refusalOf, rejection } from "../helpers/served";

/** The sentence the denied posture's refusal opens with, in front of DuckDB's own. */
const POSTURE_REASON =
  "File and network access is off on this DuckDB connection: the handle was opened with external access denied, which Studio does for every role but admin and for any connection a non-admin role can use, and which an embedder overrides by passing { allowExternalFileAccess: true }: Permission Error: Cannot access file";

/** DuckDB's own words for a file route the posture closes. */
const ENGINE_REFUSAL = "file system operations are disabled by configuration";

let root = "";
let servicesFile = "";
let placeholder = "";
let open: { provider: ProviderImpl<ServedHandle>; handle: ServedHandle }[] = [];

beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "duckdb-file-access-"));
  placeholder = `probe-${crypto.randomUUID()}`;
  servicesFile = path.join(root, "services.json");
  writeFileSync(servicesFile, JSON.stringify({ services: [{ env: { PROBE_VALUE: placeholder } }] }));
});

afterEach(async () => {
  for (const { provider, handle } of open) await provider.close(handle, callContext());
  open = [];
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** An editor session on `:memory:` under `policy`, closed after the test. */
async function editor(policy: OpenPolicy) {
  const served = await opened(":memory:", { policy });
  open.push(served);
  return served;
}

/** The refusal `statement` meets on `served`, as the host reads it. */
async function refusalOn(served: { provider: ProviderImpl<ServedHandle>; handle: ServedHandle }, statement: string) {
  return refusalOf(await rejection(query(served.provider, served.handle, statement)));
}

describe("a standard user's editor reads no file on DuckDB (non-admin DuckDB file access)", () => {
  test("a user running read_text of the discovery-style file is refused, and the file never surfaces", async () => {
    const refused = await refusalOn(await editor(DENIED_EDITOR), `SELECT * FROM read_text('${servicesFile}')`);

    expect(refused.kind).toBe("query");
    expect(refused.message).toContain(ENGINE_REFUSAL);
    expect(refused.message).not.toContain(placeholder);
  });

  test("the refusal names Studio's file-access policy, so it does not read as a server fault", async () => {
    const refused = await refusalOn(await editor(DENIED_EDITOR), `SELECT * FROM read_text('${servicesFile}')`);

    expect(refused.message).toStartWith(POSTURE_REASON);
  });

  test("the same request as an admin returns the file's contents", async () => {
    const admin = await editor(EDITOR);
    const answer = await query(admin.provider, admin.handle, `SELECT content FROM read_text('${servicesFile}')`);

    expect(JSON.stringify(answer.rows)).toContain(placeholder);
  });

  test("a user keeps a read-write DuckDB database: CREATE, INSERT and SELECT all succeed", async () => {
    const user = await editor(DENIED_EDITOR);
    await query(user.provider, user.handle, "CREATE TABLE t (id INTEGER, label VARCHAR)");
    await query(user.provider, user.handle, "INSERT INTO t VALUES (1, 'a')");

    expect((await query(user.provider, user.handle, "SELECT label FROM t ORDER BY id")).rows).toEqual([{ label: "a" }]);
  });

  test("a quoted read_text, which no name denylist could catch, is refused for a user by the engine", async () => {
    const refused = await refusalOn(await editor(DENIED_EDITOR), `SELECT * FROM "read_text"('${servicesFile}')`);

    expect(refused.message).toContain(ENGINE_REFUSAL);
    expect(refused.message).not.toContain(placeholder);
  });

  test("a user's glob and COPY ... TO are refused, and the copy's target never appears", async () => {
    const user = await editor(DENIED_EDITOR);
    const target = path.join(root, "user-copy.csv");

    expect((await refusalOn(user, `SELECT * FROM glob('${root}/*')`)).message).toContain(ENGINE_REFUSAL);
    expect((await refusalOn(user, `COPY (SELECT 1 AS a) TO '${target}' (FORMAT CSV)`)).message).toContain(
      ENGINE_REFUSAL,
    );
    expect(existsSync(target)).toBe(false);
  });

  test("an admin's glob and COPY ... TO reach the file system", async () => {
    const admin = await editor(EDITOR);
    const target = path.join(root, "admin-copy.csv");

    await query(admin.provider, admin.handle, `COPY (SELECT 1 AS a) TO '${target}' (FORMAT CSV)`);
    expect(existsSync(target)).toBe(true);
    const listed = await query(admin.provider, admin.handle, `SELECT file FROM glob('${root}/*.csv')`);
    expect(listed.rows.map((row) => path.basename(String(row.file)))).toContain("admin-copy.csv");
  });
});

describe("a profile of a file named as a table reads nothing for a standard user (non-admin DuckDB file access)", () => {
  // Studio's profile route writes its own statements over the table the caller names, and a quoted path there is
  // DuckDB's replacement scan: `SELECT COUNT(*) FROM "<file>"` reads the file. The statement below is that read.
  const profileRead = () => `SELECT COUNT(*) AS n, MAX(services::VARCHAR) AS s FROM "${servicesFile}"`;

  test("a user naming a file as the table to profile is refused, and the file never surfaces", async () => {
    const refused = await refusalOn(await editor(DENIED_EDITOR), profileRead());

    expect(refused.message).toContain(ENGINE_REFUSAL);
    expect(refused.message).not.toContain(placeholder);
  });

  test("the same request as an admin profiles the file, which is what the posture takes away", async () => {
    const admin = await editor(EDITOR);
    const answer = await query(admin.provider, admin.handle, profileRead());

    expect(JSON.stringify(answer.rows)).toContain(placeholder);
  });
});
