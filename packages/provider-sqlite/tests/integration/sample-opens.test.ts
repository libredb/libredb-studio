/**
 * The package's built-in sample as Studio publishes it and the record opens it: a copy of the asset the manifest's
 * `sample` member names, as Studio's sample service copies it into the data directory (a plain copy of the bytes,
 * verified against the pin, opening nothing), then opened through the served record. The published file needs no
 * switch to WAL on its first opens, which the asset being committed in WAL mode guarantees.
 *
 * Ported by title from Studio's tests/integration/seed/sqlite-sample.test.ts at the parent of the move, which drove the
 * legacy provider on a copy of seed-assets/sqlite/employee.db; its enablement cases are a rule of Studio's sample
 * service, held for a package's declared sample by Studio's tests/unit/seed/package-samples.test.ts, and the move's
 * case table names each.
 *
 * Every open is the editor's on a file, so its statements run in the package's child; the reader case also opens with
 * LIBREDB_SQLITE_WORKER=0, whose statements run on the host's thread. The asset is copied, never opened in place, so an
 * open never writes a sidecar into the tree.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProviderImpl } from "@libredb/provider-sdk/calls";
import type { ServedHandle } from "@libredb/provider-sdk/testing";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { callContext, opened } from "../helpers/served";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const sample = (manifestJson as unknown as ProviderManifest).engines[0]?.sample;
if (sample === undefined) throw new Error("The manifest states no sample.");
const ASSET = path.join(PACKAGE, ...sample.asset.split("/"));

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** The sample as Studio publishes it: the asset copied to its file name in a data directory of its own. */
function seededSample(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "sqlite-sample-opens-"));
  temporaryDirectories.push(directory);
  const file = path.join(directory, sample?.fileName ?? "");
  copyFileSync(ASSET, file);
  return file;
}

/** The tables the record's tree lists at the root of the open session. */
async function tables(provider: ProviderImpl<ServedHandle>, handle: ServedHandle): Promise<string[]> {
  const tree = provider.objects?.tree;
  if (tree === undefined) throw new Error("the record serves no tree");
  const answer = await tree(handle, { action: "list", container: [], kind: "table" }, callContext());
  if (!("objects" in answer)) throw new Error("the tree's list answered no objects");
  return answer.objects.map(({ name }) => name);
}

describe("the SQLite sample", () => {
  test("the copy is a queryable SQLite file in WAL mode, with no sidecar beside it", () => {
    const file = seededSample();
    expect([...readFileSync(file).subarray(18, 20)]).toEqual([2, 2]);
    expect(readdirSync(path.dirname(file))).toEqual([sample.fileName]);
    // Writable: a WAL file cannot be opened read-only without its -shm file on every build of SQLite, and the sample is
    // published in WAL mode with no sidecar.
    const db = new DatabaseSync(file);
    try {
      expect({ ...db.prepare("SELECT COUNT(*) AS n FROM employee").get() }).toEqual({ n: 1000 });
    } finally {
      db.close();
    }
  });

  // A template in rollback-journal mode had every writable open switch the file to WAL, and two opens making that
  // switch at once fail with "database is locked" whatever the busy timeout, because SQLite refuses the read lock's
  // upgrade to the write lock the switch needs instead of waiting. The first page load opens the sample from several
  // routes at once. The committed asset is already in WAL mode, so no open of the published sample has a switch to
  // make.
  test("an open of the fresh sample succeeds while another connection is reading it", async () => {
    const file = seededSample();
    const reader = new DatabaseSync(file);
    reader.exec("BEGIN");
    try {
      expect(Number((reader.prepare("SELECT COUNT(*) AS n FROM employee").get() as { n: number }).n)).toBeGreaterThan(
        0,
      );
      for (const worker of ["1", "0"]) {
        const { provider, handle } = await opened(file, { env: { LIBREDB_SQLITE_WORKER: worker } });
        try {
          expect((await tables(provider, handle)).length).toBeGreaterThan(0);
        } finally {
          await provider.close(handle, callContext());
        }
      }
    } finally {
      reader.exec("COMMIT");
      reader.close();
    }
  });

  test("concurrent first opens of a freshly seeded sample all succeed", async () => {
    const file = seededSample();
    const opens = await Promise.allSettled(
      Array.from({ length: 4 }, async () => {
        const { provider, handle } = await opened(file);
        try {
          return (await tables(provider, handle)).length;
        } finally {
          await provider.close(handle, callContext());
        }
      }),
    );
    expect(opens.map((open) => (open.status === "fulfilled" ? "opened" : String(open.reason)))).toEqual([
      "opened",
      "opened",
      "opened",
      "opened",
    ]);
  });
});
