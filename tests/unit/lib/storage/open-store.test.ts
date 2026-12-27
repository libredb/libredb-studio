import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type FileSystem, kv, nodeFileSystem, type Store, version } from "@libredb/libredb";
import { logger } from "@/lib/logger";
import { acquireStore, closeOpenStores, type StoreFile } from "@/lib/storage/open-store";

const HOLDER = join(import.meta.dir, "../../../helpers/store-holder.ts");
const MEBIBYTE = 1024 * 1024;

/**
 * LibreDB 0.3.0 cannot cut the end off its file on Windows, so there a store that a crash or a full disk left with half
 * a record does not open again (libredb/libredb-database#105). The next version can, and these tests run with it.
 */
const whereTheEndIsCut = test.skipIf(process.platform === "win32" && version === "0.3.0");

let dir = "";
let file = "";
let errors: ReturnType<typeof spyOn>;
let warnings: ReturnType<typeof spyOn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "libredb-open-store-"));
  file = join(dir, "store.libredb");
  errors = spyOn(logger, "error").mockImplementation(() => {});
  warnings = spyOn(logger, "warn").mockImplementation(() => {});
});

afterEach(() => {
  closeOpenStores();
  errors.mockRestore();
  warnings.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

function set(store: StoreFile, key: string, value: string): void {
  kv(store as Store).set(key, value);
}

function get(store: StoreFile, key: string): string | undefined {
  return kv(store as Store).get(key);
}

function refusalOf(work: () => unknown): Error {
  try {
    work();
  } catch (error) {
    return error as Error;
  }
  throw new Error("nothing was refused");
}

/** The real files, with the named call throwing `failing[call]` while it is set. */
function filesThatFail(failing: { append?: Error; rewrite?: Error; commit?: Error }): Required<FileSystem> {
  const files = nodeFileSystem() as Required<FileSystem>;
  return {
    lock: files.lock,
    open(path) {
      const log = files.open(path);
      return {
        ...log,
        append(bytes) {
          // Half of the record first, as a disk does that fills up while it is written.
          if (failing.append !== undefined) {
            log.append(bytes.subarray(0, bytes.length / 2));
            throw failing.append;
          }
          log.append(bytes);
        },
        rewrite() {
          if (failing.rewrite !== undefined) throw failing.rewrite;
          const fresh = log.rewrite!();
          return {
            ...fresh,
            commit() {
              if (failing.commit !== undefined) throw failing.commit;
              fresh.commit();
            },
          };
        },
      };
    },
  };
}

describe("a store file and the providers that use it", () => {
  test("the directory is made, and the file is open, and locked, until the last provider gives it up", () => {
    const nested = join(dir, "data", "studio", "store.libredb");
    const first = acquireStore(nested);
    const second = acquireStore(nested);
    expect(second).toBe(first);
    set(first, "k", "v");
    first.release();
    expect(existsSync(`${nested}.lock`)).toBe(true);
    expect(get(second, "k")).toBe("v");
    second.release();
    expect(existsSync(`${nested}.lock`)).toBe(false);

    const again = acquireStore(nested);
    expect(again).not.toBe(first);
    expect(get(again, "k")).toBe("v");
  });

  test("two copies of the module, as Next.js bundles the instrumentation apart from the route handlers, use one open file", async () => {
    // Each copy has module state of its own, and a second open of the file would be refused.
    const [boot, route] = (await Promise.all(
      ["boot", "route"].map((copy) => import(`@/lib/storage/open-store?copy=${copy}`)),
    )) as { acquireStore: typeof acquireStore }[];
    expect(boot.acquireStore).not.toBe(route.acquireStore);
    const atBoot = boot.acquireStore(file);
    const inRoute = route.acquireStore(file);
    set(atBoot, "k", "from the boot");
    expect(get(inRoute, "k")).toBe("from the boot");
  });

  test.skipIf(process.platform === "win32")(
    "a file reached through a link is the same open file, locked under its real name (POSIX only: a link needs a privilege on Windows)",
    () => {
      const link = join(dir, "link.libredb");
      acquireStore(file);
      symlinkSync(file, link);
      expect(acquireStore(link).file).toBe(acquireStore(file).file);
      expect(readdirSync(dir).filter((name) => name.endsWith(".lock"))).toEqual(["store.libredb.lock"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "the file has the rights SQLite gives its own, also where the umask lets a group write (POSIX only: Windows has no such rights)",
    () => {
      const umask = process.umask(0o002);
      try {
        acquireStore(file);
      } finally {
        process.umask(umask);
      }
      expect(statSync(file).mode & 0o777).toBe(0o644);
    },
  );

  test("a file that is no LibreDB database is refused, and its lock is given back", () => {
    appendFileSync(file, "SQLite format 3\0 and then some more bytes");
    expect(() => acquireStore(file)).toThrow("not a libredb database");
    expect(readdirSync(dir)).toEqual(["store.libredb"]);
  });

  whereTheEndIsCut.each([
    ["the first bytes of a record", Uint8Array.of(9, 0, 0)],
    ["zeros in the place of one", new Uint8Array(64)],
  ])("%s, which a crash can leave at the end, are dropped with a warning", (_, rest) => {
    const before = acquireStore(file);
    set(before, "k", "v");
    before.release();
    appendFileSync(file, rest);
    expect(get(acquireStore(file), "k")).toBe("v");
    expect(warnings.mock.calls).toEqual([
      [
        expect.stringContaining("incomplete record"),
        { path: expect.stringContaining("store.libredb"), truncatedBytes: rest.length },
      ],
    ]);
  });
});

describe("a store file the system does not give", () => {
  /**
   * Whoever tries to sign in is answered with the message, so where the store is stays in the log. The code is the
   * system's own, and the directory goes by its last name, since Windows spells the way to it in two forms.
   */
  function expectPathInLogOnly(work: () => unknown): void {
    const refusal = refusalOf(work);
    const cause = refusal.cause as NodeJS.ErrnoException;
    expect(refusal.message).toStartWith(`The LibreDB store cannot be used (${cause.code} from `);
    expect(refusal.message).not.toContain(basename(dir));
    expect(cause.message).toContain(basename(dir));
    expect(errors.mock.calls).toEqual([["The store file cannot be used", cause]]);
  }

  test("a directory that cannot be made is named in the log and not in the answer", () => {
    writeFileSync(join(dir, "taken"), "");
    expectPathInLogOnly(() => acquireStore(join(dir, "taken", "data", "store.libredb")));
  });

  test("a file that cannot be opened is named in the log and not in the answer, and leaves no lock", () => {
    // Root writes to a read-only file, and Windows opens a directory, so each gets what nobody can write to there.
    if (process.platform === "win32") {
      writeFileSync(file, "");
      chmodSync(file, 0o444);
    } else {
      mkdirSync(file);
    }
    expectPathInLogOnly(() => acquireStore(file));
    expect(readdirSync(dir)).toEqual(["store.libredb"]);
  });

  test.skipIf(process.platform === "win32")(
    "a file that is removed while it is open fails the next save, and is named in the log and not in the answer (POSIX only: Windows keeps an open file's name)",
    () => {
      const store = acquireStore(file);
      rmSync(file);
      expectPathInLogOnly(() => set(store, "k", "v"));
    },
  );
});

describe("a store file and other processes", () => {
  async function holder() {
    const child = Bun.spawn([process.execPath, HOLDER, file], {
      cwd: dirname(file),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "inherit",
    });
    const { value } = await child.stdout.getReader().read();
    expect(new TextDecoder().decode(value)).toBe("ready\n");
    return child;
  }

  test("a store another process has open is refused by a sentence that says the way out, and opens once that process has stopped", async () => {
    const child = await holder();
    try {
      const refusal = refusalOf(() => acquireStore(file));
      expect(refusal.message).toContain("is open in another process");
      expect(refusal.message).toContain("delete the lock file");
      // Whoever tries to sign in is answered with it, so where the store is stays in the log.
      expect(refusal.message).not.toContain(dir);
      expect(refusal.cause).toMatchObject({ code: "LOCKED" });
    } finally {
      child.stdin.end();
    }
    // It left the file open and called process.exit, and the exit closed it.
    expect(await child.exited).toBe(0);
    expect(existsSync(`${file}.lock`)).toBe(false);
    expect(() => acquireStore(file)).not.toThrow();
  });

  test("a store whose process was killed opens again on the same machine, though its lock file is still there", async () => {
    const child = await holder();
    child.kill("SIGKILL");
    await child.exited;
    expect(existsSync(`${file}.lock`)).toBe(true);
    expect(() => acquireStore(file)).not.toThrow();
  });
});

describe("a write that does not reach the disk", () => {
  whereTheEndIsCut("is reported to the caller, loses nothing written before it, and the next use works again", () => {
    const failing: { append?: Error } = {};
    const store = acquireStore(file, filesThatFail(failing));
    set(store, "k", "kept");
    failing.append = new Error("ENOSPC: no space left on device, write");
    // The package's own sentence asks for a close and a reopen, which the store sees to itself.
    expect(() => set(store, "k", "lost")).toThrow(
      new Error("The LibreDB store could not be written: ENOSPC: no space left on device, write"),
    );
    // What was written before can still be read while the disk stays full, and the next write fails as the first did.
    expect(get(store, "k")).toBe("kept");
    expect(() => set(store, "k", "lost")).toThrow("no space left on device");
    expect(existsSync(`${file}.lock`)).toBe(true);
    delete failing.append;
    set(store, "k", "new");
    expect(get(store, "k")).toBe("new");
    store.release();
    expect(get(acquireStore(file), "k")).toBe("new");
  });

  test("an error of the caller's own work is the caller's, and the database stays open", () => {
    const store = acquireStore(file);
    const own = new Error("the caller's own");
    expect(() =>
      store.transact(() => {
        throw own;
      }),
    ).toThrow(own);
    set(store, "k", "v");
    expect(get(store, "k")).toBe("v");
  });
});

describe("the size of a store file", () => {
  /** Writes one mebibyte over the last one, again and again. */
  function overwrite(store: StoreFile, times: number): number {
    let largest = 0;
    for (let i = 0; i < times; i++) {
      set(store, "k", String(i % 10).repeat(MEBIBYTE));
      largest = Math.max(largest, statSync(file).size);
    }
    return largest;
  }

  test("a file is rewritten without its old values once they outgrow what it holds and four mebibytes", () => {
    const store = acquireStore(file);
    // One live mebibyte: rewritten above 2 x 1 + 4, so at the seventh.
    const largest = overwrite(store, 40);
    expect(largest).toBeLessThan(8 * MEBIBYTE);
    expect(largest).toBeGreaterThan(4 * MEBIBYTE);
    expect(get(store, "k")).toBe("9".repeat(MEBIBYTE));
    expect(errors).not.toHaveBeenCalled();
  });

  test("what a file holds is measured when it is opened, so one that is all old values is rewritten at its next use", () => {
    const failing = { rewrite: new Error("not now") };
    const before = acquireStore(file, filesThatFail(failing));
    overwrite(before, 10);
    before.release();
    const size = statSync(file).size;
    expect(size).toBeGreaterThan(9 * MEBIBYTE);
    get(acquireStore(file), "k");
    expect(statSync(file).size).toBeLessThan(2 * MEBIBYTE);
  });

  for (const step of ["rewrite", "commit"] as const) {
    test(`a file that cannot be rewritten (${step}) fails no save, is logged, and is tried again only when it has doubled`, () => {
      const failing = { [step]: new Error("EBUSY: resource busy or locked, rename") };
      const store = acquireStore(file, filesThatFail(failing));
      // Tried above 4 MiB, and next above twice that and 4 more.
      overwrite(store, 11);
      expect(get(store, "k")).toBe("0".repeat(MEBIBYTE));
      expect(errors.mock.calls).toHaveLength(1);
      expect(errors.mock.calls[0][0]).toContain("could not be rewritten");
      expect(String((errors.mock.calls[0][1] as Error).message)).toContain("EBUSY");
      expect(readdirSync(dir).sort()).toEqual(["store.libredb", "store.libredb.lock"]);
      delete failing[step];
      overwrite(store, 10);
      expect(statSync(file).size).toBeLessThan(8 * MEBIBYTE);
      expect(errors.mock.calls).toHaveLength(1);
    });
  }
});
