import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorld, type LocalWorld } from "@workflow/world-local";

/**
 * Local worlds over temporary data folders, and their release.
 *
 * A local world keeps the run ledger in one SQLite file, `world.db`, with its `-wal` and `-shm` companions, on a
 * connection kept per data folder until `world.close()`. Windows refuses to remove a file a handle still holds, so a
 * test that removes its folder with a world still open fails only there, with `EBUSY`. A test makes its folders with
 * `ledgerFolder`, its worlds with `localWorldAt`, and ends with `releaseLedgerFolders`, which closes every world this
 * module made, reads what is still open under each folder, removes the folders, and returns that list for the test to
 * assert empty; `releaseLedgerFolder` does the same for one folder and throws instead. Closing releases the files
 * under Bun only with the patch docs/TOOLCHAIN.md describes ("The local world patch").
 */

/** Every world `localWorldAt` made and nothing has closed yet, with its data directory. */
const worlds = new Map<LocalWorld, string>();
const folders: string[] = [];

/** A new, empty temporary folder named after `prefix`, removed by `releaseLedgerFolders`. */
export function ledgerFolder(prefix: string): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  folders.push(folder);
  return folder;
}

/** A local world over `dataDir` with no run recovery, closed by `releaseLedgerFolders`. */
export function localWorldAt(dataDir: string): LocalWorld {
  const world = createWorld({ dataDir, recoverActiveRuns: false });
  worlds.set(world, dataDir);
  return world;
}

/**
 * Whether this platform lets a process list the files it holds open: Linux, through /proc/self/fd. Elsewhere there
 * is no /proc, `openFilesUnder` answers an empty list, and removing a folder after its worlds close is the proof.
 */
export const OPEN_FILES_READABLE = process.platform === "linux";

/**
 * The files under `directory` this process still holds open, read from /proc/self/fd. Linux removes an open file and
 * says nothing, so this list is what tells on Linux. Where `OPEN_FILES_READABLE` is false, the list is empty.
 */
export function openFilesUnder(directory: string): string[] {
  if (!OPEN_FILES_READABLE) return [];
  const prefix = `${fs.realpathSync(directory)}/`;
  const open: string[] = [];
  for (const fd of fs.readdirSync("/proc/self/fd")) {
    let target: string;
    try {
      target = fs.readlinkSync(`/proc/self/fd/${fd}`);
    } catch (error) {
      // The descriptor readdir listed for itself is closed by the time it is read.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (target.startsWith(prefix)) open.push(target.slice(prefix.length));
  }
  return open.sort();
}

/**
 * Closes `world`, a local one or the one the workflow runtime built, the call a test's cleanup makes.
 *
 * @throws {Error} When the world has no `close()`, which a local world always has.
 */
export function closeWorld(world: { close?(): Promise<void> }): Promise<void> {
  if (world.close === undefined) throw new Error("this world has no close()");
  return world.close();
}

/** Closes and forgets every world `localWorldAt` made whose data directory `matches`. */
async function closeWorlds(matches: (dataDir: string) => boolean): Promise<void> {
  const closing = [...worlds].filter(([, dataDir]) => matches(dataDir)).map(([world]) => world);
  for (const world of closing) worlds.delete(world);
  await Promise.all(closing.map((world) => closeWorld(world)));
}

/**
 * Closes every world `localWorldAt` made over `folder` or a directory inside it, then removes `folder`, and returns
 * the files that were still open under it before the removal, each named as `<folder>/<file>`.
 */
async function release(folder: string): Promise<string[]> {
  await closeWorlds((dataDir) => dataDir === folder || dataDir.startsWith(`${folder}${path.sep}`));
  const open = fs.existsSync(folder) ? openFilesUnder(folder).map((file) => `${path.basename(folder)}/${file}`) : [];
  fs.rmSync(folder, { recursive: true, force: true });
  return open;
}

/**
 * Closes the worlds over `folder`, one `ledgerFolder` made, and removes it.
 *
 * @throws {Error} Naming the files still open under it after its worlds closed.
 */
export async function releaseLedgerFolder(folder: string): Promise<void> {
  const index = folders.indexOf(folder);
  if (index === -1) throw new Error(`${folder} is not a folder ledgerFolder made, or it was released already`);
  folders.splice(index, 1);
  const open = await release(folder);
  if (open.length > 0) throw new Error(`files still open after their worlds closed: ${open.join(", ")}`);
}

/**
 * Closes every world `localWorldAt` made, then removes every folder `ledgerFolder` made, and returns the files that
 * were still open under them before the removal, each named as `<folder>/<file>`, for the caller to assert empty.
 */
export async function releaseLedgerFolders(): Promise<string[]> {
  const released = await Promise.all(folders.splice(0).map((folder) => release(folder)));
  await closeWorlds(() => true);
  return released.flat();
}
