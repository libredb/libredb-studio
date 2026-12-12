import { afterEach, describe, expect, test } from "bun:test";
import { createWorld } from "@workflow/world-local";
import {
  closeWorld,
  ledgerFolder,
  localWorldAt,
  openFilesUnder,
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

  test("leaves no file open under its data folder", async () => {
    const dataDir = ledgerFolder("local-world-close-");
    const world = localWorldAt(dataDir);
    await world.streams.write("run_a", "probe", "line\n");
    expect(openFilesUnder(dataDir)).toEqual(["world.db", "world.db-shm", "world.db-wal"]);

    await closeWorld(world);

    expect(openFilesUnder(dataDir)).toEqual([]);
  });
});
