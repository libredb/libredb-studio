/**
 * The package's own copies of the three file checks Studio's embedded engines share (src/files.ts), on the real
 * filesystem.
 *
 * Ported from Studio's tests of the shared helpers (tests/unit/db/regular-file.test.ts and create-directory.test.ts at
 * the parent of the move, f4b581dfe). Studio's copies take an injected `stat` and directory operations; the package's
 * act on the filesystem alone, so a case Studio stated through a stand-in is stated here on a real file, or through a
 * spy on `node:fs` where the filesystem cannot be made to answer it. The two kinds no test can make on disk (a block
 * device, and a kind no predicate names) are not carried: they are the refusal's name table, which the cases below
 * read through the kinds a test can make. Every FIFO case runs in a child under a hard limit, so a regression to
 * opening one fails here instead of hanging the suite.
 */
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertRegularFilesOrMissing,
  createMissingDirectories,
  isUnwritableExistingFile,
  readRegularFileStart,
} from "../../src/files";
import {
  CHILD_TEST_TIMEOUT_MS,
  MISSING_POSIX_SPECIAL_FILES,
  MISSING_UNWRITABLE_FILE,
  makeFifo,
  runInChild,
} from "../helpers/special-files";

/** The refusal's message, or null when the check passed. */
function refusal(check: () => void): string | null {
  try {
    check();
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

let scratch: string;

beforeAll(() => {
  scratch = fs.mkdtempSync(join(tmpdir(), "sqlite-package-files-"));
});

afterAll(() => {
  // A case below took the write bit off a directory, and the removal needs it back.
  for (const entry of fs.readdirSync(scratch)) fs.chmodSync(join(scratch, entry), 0o755);
  fs.rmSync(scratch, { recursive: true, force: true });
});

/** A fresh directory under the suite's scratch directory. */
function freshDir(name: string): string {
  const dir = join(scratch, `${name}-${crypto.randomUUID()}`);
  fs.mkdirSync(dir);
  return dir;
}

describe("assertRegularFilesOrMissing, the database path alone", () => {
  test("a regular file passes", () => {
    const file = join(freshDir("regular"), "regular.db");
    fs.writeFileSync(file, "");
    expect(refusal(() => assertRegularFilesOrMissing(file, []))).toBeNull();
  });

  test("a missing path passes, and nothing is created", () => {
    const missing = join(freshDir("missing"), "missing.db");
    expect(refusal(() => assertRegularFilesOrMissing(missing, []))).toBeNull();
    expect(fs.existsSync(missing)).toBe(false);
  });

  // Node answers a path below a file as no entry and Bun raises ENOTDIR (measured, Node v24.14.0 and bun 1.4.2), so
  // the check names both as missing, and SQLite reports the path in its own words on both runtimes.
  test("a path below a regular file passes as missing on every runtime", () => {
    const file = join(freshDir("below"), "a-file");
    fs.writeFileSync(file, "");
    expect(refusal(() => assertRegularFilesOrMissing(join(file, "app.db"), []))).toBeNull();
  });

  test("a directory is refused", () => {
    const dir = freshDir("a-directory");
    expect(refusal(() => assertRegularFilesOrMissing(dir, []))).toBe(`${dir} is a directory, not a regular file`);
  });

  test.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)("a symlink to a regular file passes: stat follows it", () => {
    const dir = freshDir("symlink");
    const file = join(dir, "target.db");
    fs.writeFileSync(file, "");
    const link = join(dir, "link-to-target.db");
    fs.symlinkSync(file, link);
    expect(refusal(() => assertRegularFilesOrMissing(link, []))).toBeNull();
  });

  test.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)("a character device is refused", () => {
    expect(refusal(() => assertRegularFilesOrMissing("/dev/null", []))).toBe(
      "/dev/null is a character device, not a regular file",
    );
  });

  test.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)("a socket is refused", async () => {
    const socket = join(freshDir("socket"), "s.sock");
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    try {
      expect(refusal(() => assertRegularFilesOrMissing(socket, []))).toBe(`${socket} is a socket, not a regular file`);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)(
    "a stat failure other than a missing entry is raised as it came: a symlink loop answers ELOOP",
    () => {
      const loop = join(freshDir("loop"), "loop.db");
      fs.symlinkSync(loop, loop);
      expect(refusal(() => assertRegularFilesOrMissing(loop, []))).toStartWith("ELOOP");
    },
  );
});

// SQLite opens the files it keeps beside the database by name too, and a FIFO at one hung the server the way a FIFO at
// the path did. A directory stands in for the FIFO here: it is refused the same way and cannot block this process.
describe("assertRegularFilesOrMissing, the database path and the files beside it", () => {
  test("a missing database and missing sidecars pass, and nothing is created", () => {
    const dbPath = join(freshDir("sidecars-missing"), "missing.db");
    expect(refusal(() => assertRegularFilesOrMissing(dbPath, ["-journal", "-wal"]))).toBeNull();
    expect(fs.existsSync(dbPath)).toBe(false);
  });

  test("a regular database beside regular sidecars passes", () => {
    const dbPath = join(freshDir("sidecars-regular"), "regular.db");
    fs.writeFileSync(dbPath, "");
    fs.writeFileSync(`${dbPath}-journal`, "");
    expect(refusal(() => assertRegularFilesOrMissing(dbPath, ["-journal", "-wal"]))).toBeNull();
  });

  test("a sidecar that is not a regular file is refused, naming the sidecar", () => {
    const dbPath = join(freshDir("sidecars-directory"), "beside-a-directory.db");
    fs.writeFileSync(dbPath, "");
    fs.mkdirSync(`${dbPath}-wal`);
    expect(refusal(() => assertRegularFilesOrMissing(dbPath, ["-journal", "-wal"]))).toBe(
      `${dbPath}-wal is a directory, not a regular file`,
    );
  });

  test("the database path is asked first, so a refused path is the one named", () => {
    const dbPath = join(freshDir("sidecars-both"), "both.db");
    fs.mkdirSync(dbPath);
    fs.mkdirSync(`${dbPath}-journal`);
    expect(refusal(() => assertRegularFilesOrMissing(dbPath, ["-journal"]))).toBe(
      `${dbPath} is a directory, not a regular file`,
    );
  });
});

describe("readRegularFileStart, on the real filesystem", () => {
  test("a regular file answers its first bytes, and a shorter one what it has", () => {
    const dir = freshDir("start");
    const file = join(dir, "header.db");
    fs.writeFileSync(file, "SQLite format 3\0and more");
    expect(readRegularFileStart(file, 6)?.toString("latin1")).toBe("SQLite");
    const short = join(dir, "short.db");
    fs.writeFileSync(short, "abc");
    expect(readRegularFileStart(short, 16)?.toString("latin1")).toBe("abc");
  });

  test("a path that cannot be opened answers null, so the caller leaves it to the engine", () => {
    expect(readRegularFileStart(join(freshDir("start-missing"), "missing.db"), 16)).toBeNull();
  });

  // Linux and macOS open a directory for reading; Windows refuses that open (EISDIR), so there the read has no
  // descriptor to refuse and answers null, as for any path it cannot open.
  test.skipIf(process.platform === "win32")("a directory is refused from what opened, naming the path", () => {
    const dir = freshDir("start-directory");
    expect(refusal(() => readRegularFileStart(dir, 16))).toBe(`${dir} is a directory, not a regular file`);
  });
});

describe("isUnwritableExistingFile", () => {
  let access: { mockRestore(): void } | undefined;

  afterEach(() => {
    access?.mockRestore();
    access = undefined;
  });

  test(":memory: and a missing file answer false, so the caller creates the file", () => {
    expect(isUnwritableExistingFile(":memory:")).toBe(false);
    expect(isUnwritableExistingFile(join(freshDir("unwritable-missing"), "missing.db"))).toBe(false);
  });

  test("a writable file in a writable directory answers false", () => {
    const file = join(freshDir("unwritable-writable"), "shop.db");
    fs.writeFileSync(file, "");
    expect(isUnwritableExistingFile(file)).toBe(false);
  });

  test.skipIf(MISSING_UNWRITABLE_FILE !== null)("a file this process cannot write answers true", () => {
    const file = join(freshDir("unwritable-file"), "shop.db");
    fs.writeFileSync(file, "");
    fs.chmodSync(file, 0o444);
    expect(isUnwritableExistingFile(file)).toBe(true);
  });

  // SQLite keeps its journal beside the database, so a directory it cannot write leaves the file unwritable too.
  test.skipIf(MISSING_UNWRITABLE_FILE !== null)(
    "a writable file in a directory this process cannot write answers true",
    () => {
      const dir = freshDir("unwritable-directory");
      const file = join(dir, "shop.db");
      fs.writeFileSync(file, "");
      fs.chmodSync(dir, 0o555);
      expect(isUnwritableExistingFile(file)).toBe(true);
    },
  );

  test("a write check that fails for another reason is raised as it came, not read as unwritable", () => {
    const file = join(freshDir("unwritable-eio"), "shop.db");
    fs.writeFileSync(file, "");
    access = spyOn(fs, "accessSync").mockImplementation(() => {
      throw Object.assign(new Error("EIO: i/o error, access"), { code: "EIO" });
    });
    expect(refusal(() => isUnwritableExistingFile(file))).toBe("EIO: i/o error, access");
  });
});

describe("createMissingDirectories", () => {
  let mkdir: { mockRestore(): void } | undefined;

  afterEach(() => {
    mkdir?.mockRestore();
    mkdir = undefined;
  });

  /** A spy on `mkdirSync` that records each call's arguments and makes the folder, unless `instead` answers it. */
  function recordMkdir(instead?: (level: string) => void) {
    const real = fs.mkdirSync;
    const calls: unknown[][] = [];
    mkdir = spyOn(fs, "mkdirSync").mockImplementation(((level: string, ...rest: unknown[]) => {
      calls.push([level, ...rest]);
      if (instead !== undefined) return instead(level);
      return real(level);
    }) as typeof fs.mkdirSync);
    return calls;
  }

  test("creates each missing level in order, from the nearest existing ancestor down, never recursively", () => {
    const root = freshDir("levels");
    const calls = recordMkdir();
    createMissingDirectories(join(root, "a", "b", "c"));
    expect(calls).toEqual([[join(root, "a")], [join(root, "a", "b")], [join(root, "a", "b", "c")]]);
    expect(fs.statSync(join(root, "a", "b", "c")).isDirectory()).toBe(true);
  });

  test("an existing folder asks for nothing", () => {
    const root = freshDir("existing");
    const calls = recordMkdir();
    createMissingDirectories(root);
    expect(calls).toEqual([]);
  });

  test("a level another process made meanwhile is accepted when it is a directory", () => {
    const root = freshDir("raced");
    const target = join(root, "made-meanwhile", "below");
    const real = fs.mkdirSync;
    // The other process makes the first level between the walk and this mkdir, which then answers EEXIST.
    const calls = recordMkdir((level) => {
      if (level !== join(root, "made-meanwhile")) return real(level);
      real(level);
      throw Object.assign(new Error(`EEXIST: file already exists, mkdir '${level}'`), { code: "EEXIST" });
    });
    expect(refusal(() => createMissingDirectories(target))).toBeNull();
    expect(calls).toEqual([[join(root, "made-meanwhile")], [target]]);
    expect(fs.statSync(target).isDirectory()).toBe(true);
  });

  test("EEXIST for an entry that is not a directory is raised, and nothing below it is tried", () => {
    const root = freshDir("eexist-file");
    const level = join(root, "a");
    const calls = recordMkdir((asked) => {
      fs.writeFileSync(asked, "");
      throw Object.assign(new Error(`EEXIST: file already exists, mkdir '${asked}'`), { code: "EEXIST" });
    });
    expect(refusal(() => createMissingDirectories(join(level, "b")))).toBe(
      `EEXIST: file already exists, mkdir '${level}'`,
    );
    expect(calls).toEqual([[level]]);
  });

  test("a file where a folder should be is refused by the filesystem, and nothing is made below it", () => {
    const root = freshDir("file-in-the-way");
    const file = join(root, "a-file");
    fs.writeFileSync(file, "");
    const target = join(file, "below", "deeper");
    expect(refusal(() => createMissingDirectories(target))).toMatch(/^(ENOTDIR|EEXIST|ENOENT)/);
    expect(fs.statSync(file).isFile()).toBe(true);
  });
});

// Its own timeout, above the child's hard limit, so a regression is reported by the kill rather than by bun's 5 s
// default with the child still blocked.
describe.skipIf(MISSING_POSIX_SPECIAL_FILES !== null)("a FIFO, checked in a child under a hard limit", () => {
  const FILES_MODULE = JSON.stringify(join(import.meta.dir, "../../src/files.ts"));

  test(
    "a FIFO and a symlink to one are refused at once, without opening them",
    async () => {
      const dir = freshDir("fifo");
      const fifo = join(dir, "nobody-writes");
      makeFifo(fifo);
      const link = join(dir, "link-to-fifo");
      fs.symlinkSync(fifo, link);
      const outcome = await runInChild(
        [
          `const { assertRegularFilesOrMissing } = await import(${FILES_MODULE});`,
          "const refusals = [];",
          `for (const target of ${JSON.stringify([fifo, link])}) {`,
          "  try { assertRegularFilesOrMissing(target, []); refusals.push(null); }",
          "  catch (error) { refusals.push(error.message); }",
          "}",
          "report(refusals);",
        ].join("\n"),
      );
      expect(outcome).toEqual({
        report: [
          `${fifo} is a named pipe (FIFO), not a regular file`,
          `${link} is a named pipe (FIFO), not a regular file`,
        ],
        failure: null,
      });
      expect(fs.statSync(fifo).isFIFO()).toBe(true);
    },
    CHILD_TEST_TIMEOUT_MS,
  );

  // The read a caller makes after the check passed: a FIFO swapped in between the two is opened without waiting for a
  // writer and refused from the descriptor, so it never blocks.
  test(
    "readRegularFileStart refuses a FIFO and a symlink to one at once, from what it opened",
    async () => {
      const dir = freshDir("fifo-start");
      const fifo = join(dir, "swapped-in");
      makeFifo(fifo);
      const link = join(dir, "link-to-swapped-in");
      fs.symlinkSync(fifo, link);
      const outcome = await runInChild(
        [
          `const { readRegularFileStart } = await import(${FILES_MODULE});`,
          "const refusals = [];",
          `for (const target of ${JSON.stringify([fifo, link])}) {`,
          "  try { readRegularFileStart(target, 16); refusals.push(null); }",
          "  catch (error) { refusals.push(error.message); }",
          "}",
          "report(refusals);",
        ].join("\n"),
      );
      expect(outcome).toEqual({
        report: [
          `${fifo} is a named pipe (FIFO), not a regular file`,
          `${link} is a named pipe (FIFO), not a regular file`,
        ],
        failure: null,
      });
    },
    CHILD_TEST_TIMEOUT_MS,
  );
});
