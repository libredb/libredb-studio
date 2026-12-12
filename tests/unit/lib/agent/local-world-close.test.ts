import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import { createWorld } from "@workflow/world-local";
import {
  closeWorld,
  ledgerFolder,
  localWorldAt,
  OPEN_FILES_READABLE,
  openFilesUnder,
  releaseLedgerFolder,
  releaseLedgerFolders,
} from "../../../helpers/local-world";

// Closing a local world is what lets a test remove its data folder on Windows, where an open file cannot be removed.
// Under Bun both properties below hold only with the patch docs/TOOLCHAIN.md describes ("The local world patch").

afterEach(async () => {
  expect(await releaseLedgerFolders()).toEqual([]);
});

describe("a local world, closed", () => {
  test("close() resolves", async () => {
    const world = createWorld({ dataDir: ledgerFolder("local-world-close-"), recoverActiveRuns: false });
    await world.streams.write("run_a", "probe", "line\n");

    await expect(closeWorld(world)).resolves.toBeUndefined();
  });

  test("its data folder can be removed once it is closed", async () => {
    const dataDir = ledgerFolder("local-world-close-");
    await localWorldAt(dataDir).streams.write("run_a", "probe", "line\n");

    // On Windows the removal itself fails while a file is open; elsewhere the open-file list below is the proof.
    await releaseLedgerFolder(dataDir);

    expect(fs.existsSync(dataDir)).toBe(false);
  });

  // The open-file list is read from /proc/self/fd, which only Linux has.
  test.if(OPEN_FILES_READABLE)("leaves no file open under its data folder", async () => {
    const dataDir = ledgerFolder("local-world-close-");
    const world = localWorldAt(dataDir);
    await world.streams.write("run_a", "probe", "line\n");
    expect(openFilesUnder(dataDir)).toEqual(["world.db", "world.db-shm", "world.db-wal"]);

    await closeWorld(world);

    expect(openFilesUnder(dataDir)).toEqual([]);
  });
});
