/**
 * The staging writer of the provider installer (src/lib/provider-install/staging.ts): the packages are written into a
 * staging directory beside `--out`, the caller finishes it (the lock and the child admission, later), and only then is
 * it renamed to `--out`, so `--out` either does not exist or holds the whole result. Every failure removes the
 * staging directory before it is raised or refused, and the refusals are `install-output`.
 *
 * A kill between two steps runs no cleanup; it is simulated by the staging directory it leaves, which the next run
 * refuses by name. Other failures are planted by a spy on node:fs at each step.
 *
 * `clearOwnedOutput` is the installer's `--owned-out`: for an `--out` no one else writes, whatever is at `--out` and
 * every staging leftover of that `--out` is an earlier run's, so it is removed and named before the install.
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import {
  clearOwnedOutput,
  directorySyncs,
  stagingDirectory,
  type StagedPackage,
  writeProviderDirectory,
} from "@/lib/provider-install/staging";
import type { TarEntry } from "@/lib/provider-install/tarball";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

const scratch = scratchDirectory("libredb-provider-staging-");
let counter = 0;
const spies: { mockRestore(): void }[] = [];

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

afterAll(() => {
  removeScratch(scratch);
});

/** A new empty parent directory and the `--out` path in it. */
function freshOut(): { parent: string; out: string } {
  const parent = path.join(scratch, `case-${counter++}`);
  fs.mkdirSync(parent);
  return { parent, out: path.join(parent, "providers") };
}

const file = (relative: string, text: string): TarEntry => ({
  kind: "file",
  path: relative,
  bytes: new TextEncoder().encode(text),
});

const PACKAGES: readonly StagedPackage[] = [
  {
    name: "@libredb/provider-redis",
    version: "0.1.4",
    entries: [file("package.json", "{}\n"), { kind: "directory", path: "docs" }, file("dist/chunks/a.mjs", "a\n")],
  },
  { name: "@libredb/provider-opcua", version: "0.1.4", entries: [file("dist/index.mjs", "export default {};\n")] },
];

/** Every path under `directory`, relative, sorted. */
/** Every path below `directory`, `/`-separated on every platform, sorted. */
function tree(directory: string): string[] {
  return (fs.readdirSync(directory, { recursive: true }) as string[])
    .map((entry) => entry.split(path.sep).join("/"))
    .sort();
}

const commit = async () => "commit" as const;

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`planted ${code}`), { code });
}

describe("a directory written", () => {
  test("the packages are written under <name>/<version>, renamed to --out, and nothing else is left", async () => {
    const { parent, out } = freshOut();
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({ outcome: "written" });
    expect(fs.readdirSync(parent)).toEqual(["providers"]);
    expect(tree(out)).toEqual([
      "@libredb",
      "@libredb/provider-opcua",
      "@libredb/provider-opcua/0.1.4",
      "@libredb/provider-opcua/0.1.4/dist",
      "@libredb/provider-opcua/0.1.4/dist/index.mjs",
      "@libredb/provider-redis",
      "@libredb/provider-redis/0.1.4",
      "@libredb/provider-redis/0.1.4/dist",
      "@libredb/provider-redis/0.1.4/dist/chunks",
      "@libredb/provider-redis/0.1.4/dist/chunks/a.mjs",
      "@libredb/provider-redis/0.1.4/docs",
      "@libredb/provider-redis/0.1.4/package.json",
    ]);
    expect(fs.readFileSync(path.join(out, "@libredb/provider-redis/0.1.4/dist/chunks/a.mjs"), "utf8")).toBe("a\n");
  });

  // Windows keeps no POSIX mode: a file reads 0666 or 0444 by its read-only attribute alone.
  test.skipIf(process.platform === "win32")(
    "files are written 0644 and directories 0755 under the process umask",
    async () => {
      const { out } = freshOut();
      await writeProviderDirectory(out, PACKAGES, commit);
      const umask = process.umask();
      expect(fs.statSync(path.join(out, "@libredb/provider-redis/0.1.4/package.json")).mode & 0o777).toBe(
        0o644 & ~umask,
      );
      expect(fs.statSync(path.join(out, "@libredb/provider-redis/0.1.4/docs")).mode & 0o777).toBe(0o755 & ~umask);
    },
  );

  test("finish sees the whole staging directory beside --out while --out does not exist yet", async () => {
    const { parent, out } = freshOut();
    let seen: { staging: string; files: string[]; outExists: boolean } | undefined;
    await writeProviderDirectory(out, PACKAGES, async (staging) => {
      seen = { staging, files: tree(staging), outExists: fs.existsSync(out) };
      return "commit";
    });
    expect(seen?.staging).toBe(path.join(parent, `.providers-install.providers.${process.pid}.tmp`));
    expect(seen?.staging).toBe(stagingDirectory(out));
    expect(seen?.files).toContain("@libredb/provider-redis/0.1.4/package.json");
    expect(seen?.outExists).toBe(false);
  });

  test("what finish writes into the staging directory is part of --out", async () => {
    const { out } = freshOut();
    await writeProviderDirectory(out, PACKAGES, async (staging) => {
      fs.writeFileSync(path.join(staging, "providers.lock.json"), "{}\n");
      return "commit";
    });
    expect(fs.readFileSync(path.join(out, "providers.lock.json"), "utf8")).toBe("{}\n");
  });

  test("files, the staging directories and the parent are each synced before and after the rename", async () => {
    const { out } = freshOut();
    const order: string[] = [];
    const fsync = spyOn(fs, "fsyncSync");
    const rename = spyOn(fs, "renameSync");
    spies.push(fsync, rename);
    fsync.mockImplementation(() => void order.push("fsync"));
    rename.mockImplementation((from, to) => {
      order.push("rename");
      fs.cpSync(String(from), String(to), { recursive: true });
      fs.rmSync(String(from), { recursive: true });
    });
    await writeProviderDirectory(out, PACKAGES, commit);
    // Three files, then the ten directories of the staging tree with its root, the rename, then the parent; Windows
    // syncs the three files alone, since it opens no directory for a sync.
    expect(order).toEqual(
      directorySyncs(process.platform)
        ? [...Array(3 + 10).fill("fsync"), "rename", "fsync"]
        : [...Array(3).fill("fsync"), "rename"],
    );
  });

  test("without the sync nothing is flushed, and the directory is written and renamed alike", async () => {
    const { parent, out } = freshOut();
    const fsync = spyOn(fs, "fsyncSync");
    spies.push(fsync);
    expect(await writeProviderDirectory(out, PACKAGES, commit, false)).toEqual({ outcome: "written" });
    expect(fsync).not.toHaveBeenCalled();
    expect(fs.readdirSync(parent)).toEqual(["providers"]);
    const { out: synced } = freshOut();
    await writeProviderDirectory(synced, PACKAGES, commit, true);
    expect(fsync).toHaveBeenCalled();
    expect(tree(out)).toEqual(tree(synced));
  });

  test("a file is synced through a descriptor opened for writing, which Windows needs to flush it", async () => {
    const { out } = freshOut();
    const syncOpens: string[] = [];
    const real = fs.openSync;
    const open = spyOn(fs, "openSync");
    spies.push(open);
    open.mockImplementation(((target: fs.PathLike, flags: fs.OpenMode, mode?: fs.Mode) => {
      if (flags !== "wx") syncOpens.push(`${fs.statSync(target).isDirectory() ? "directory" : "file"} ${flags}`);
      return real(target, flags, mode);
    }) as typeof fs.openSync);
    await writeProviderDirectory(out, PACKAGES, commit);
    expect(syncOpens.filter((open) => open.startsWith("file"))).toEqual(["file r+", "file r+", "file r+"]);
    expect(new Set(syncOpens.filter((open) => open.startsWith("directory")))).toEqual(
      new Set(directorySyncs(process.platform) ? ["directory r"] : []),
    );
  });

  test("a directory is synced on every platform but Windows, which flushes no directory Node.js can open (EPERM)", () => {
    expect(
      ["linux", "darwin", "freebsd", "win32"].map((platform) => directorySyncs(platform as NodeJS.Platform)),
    ).toEqual([true, true, true, false]);
  });

  test("a set of no packages writes an empty --out", async () => {
    const { out } = freshOut();
    expect(await writeProviderDirectory(out, [], commit)).toEqual({ outcome: "written" });
    expect(fs.readdirSync(out)).toEqual([]);
  });
});

describe("finish discards", () => {
  test("a discard removes the staging directory and writes nothing", async () => {
    const { parent, out } = freshOut();
    expect(await writeProviderDirectory(out, PACKAGES, async () => "discard")).toEqual({ outcome: "discarded" });
    expect(fs.readdirSync(parent)).toEqual([]);
  });
});

describe("install-output refusals, nothing written", () => {
  test.each([
    ["a file", (out: string) => fs.writeFileSync(out, "")],
    ["a directory", (out: string) => fs.mkdirSync(out)],
    ["a dangling link", (out: string) => fs.symlinkSync(path.join(path.dirname(out), "nowhere"), out)],
  ])("an --out that exists as %s is refused", async (_, make) => {
    const { parent, out } = freshOut();
    make(out);
    const before = fs.readdirSync(parent);
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({
      outcome: "refused",
      refusal: { rule: "install-output", problem: "out-exists", path: out },
    });
    expect(fs.readdirSync(parent)).toEqual(before);
  });

  test("a missing parent is refused", async () => {
    const out = path.join(scratch, `missing-${counter++}`, "providers");
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({
      outcome: "refused",
      refusal: { rule: "install-output", problem: "parent-missing", path: path.dirname(out) },
    });
  });

  test("a parent that is not a directory is refused", async () => {
    const parent = path.join(scratch, `file-${counter++}`);
    fs.writeFileSync(parent, "");
    expect(await writeProviderDirectory(path.join(parent, "providers"), PACKAGES, commit)).toEqual({
      outcome: "refused",
      refusal: { rule: "install-output", problem: "parent-not-a-directory", path: parent },
    });
  });

  test("a staging directory a killed run left is refused by name and kept", async () => {
    const { parent, out } = freshOut();
    const leftover = path.join(parent, ".providers-install.providers.4242.tmp");
    fs.mkdirSync(leftover);
    fs.writeFileSync(path.join(leftover, "half-written"), "");
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({
      outcome: "refused",
      refusal: { rule: "install-output", problem: "leftover-staging", path: leftover },
    });
    expect(fs.readdirSync(parent)).toEqual([".providers-install.providers.4242.tmp"]);
    expect(fs.readdirSync(leftover)).toEqual(["half-written"]);
  });

  test("a leftover of another --out in the same parent is not this run's", async () => {
    const { parent, out } = freshOut();
    fs.mkdirSync(path.join(parent, ".providers-install.other.4242.tmp"));
    fs.mkdirSync(path.join(parent, ".providers-install.providers.x.tmp"));
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({ outcome: "written" });
  });

  test("a staging directory that appears between the check and the open is refused by name and kept", async () => {
    const { parent, out } = freshOut();
    const real = fs.mkdirSync;
    const mkdir = spyOn(fs, "mkdirSync");
    spies.push(mkdir);
    mkdir.mockImplementationOnce((target, options) => {
      real(target, options);
      return real(target, options);
    });
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({
      outcome: "refused",
      refusal: { rule: "install-output", problem: "leftover-staging", path: stagingDirectory(out) },
    });
    expect(fs.readdirSync(parent)).toEqual([path.basename(stagingDirectory(out))]);
  });

  test.each([["EACCES"], ["EPERM"], ["EROFS"]])("a parent this user may not write (%s) is refused", async (code) => {
    const { parent, out } = freshOut();
    const mkdir = spyOn(fs, "mkdirSync");
    spies.push(mkdir);
    mkdir.mockImplementationOnce(() => {
      throw errnoError(code);
    });
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({
      outcome: "refused",
      refusal: { rule: "install-output", problem: "parent-unwritable", path: parent },
    });
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("a parent whose mode forbids writing is refused, where the mode binds this user", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const { parent, out } = freshOut();
    fs.chmodSync(parent, 0o555);
    try {
      expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({
        outcome: "refused",
        refusal: { rule: "install-output", problem: "parent-unwritable", path: parent },
      });
    } finally {
      fs.chmodSync(parent, 0o755);
    }
  });

  test("an --out that appears while finish runs is refused before the rename, and kept", async () => {
    const { parent, out } = freshOut();
    const result = await writeProviderDirectory(out, PACKAGES, async () => {
      fs.mkdirSync(out);
      fs.writeFileSync(path.join(out, "theirs"), "");
      return "commit";
    });
    expect(result).toEqual({
      outcome: "refused",
      refusal: { rule: "install-output", problem: "out-exists", path: out },
    });
    expect(fs.readdirSync(parent)).toEqual(["providers"]);
    expect(fs.readdirSync(out)).toEqual(["theirs"]);
  });

  // Windows answers a rename onto a directory that is not empty with EPERM.
  test.each([["ENOTEMPTY"], ["EEXIST"], ["EPERM"]])(
    "an --out that appears after the check fails the rename with %s: refused, never overwritten",
    async (code) => {
      const { parent, out } = freshOut();
      const rename = spyOn(fs, "renameSync");
      spies.push(rename);
      rename.mockImplementationOnce(() => {
        fs.mkdirSync(out);
        fs.writeFileSync(path.join(out, "theirs"), "");
        throw errnoError(code);
      });
      expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({
        outcome: "refused",
        refusal: { rule: "install-output", problem: "out-exists", path: out },
      });
      expect(fs.readdirSync(parent)).toEqual(["providers"]);
      expect(fs.readdirSync(out)).toEqual(["theirs"]);
    },
  );

  test("a real rename onto a directory that is not empty is refused", async () => {
    const { out } = freshOut();
    const real = fs.renameSync;
    const rename = spyOn(fs, "renameSync");
    spies.push(rename);
    rename.mockImplementationOnce((from, to) => {
      fs.mkdirSync(out);
      fs.writeFileSync(path.join(out, "theirs"), "");
      real(from, to);
    });
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toMatchObject({
      outcome: "refused",
      refusal: { problem: "out-exists" },
    });
    expect(fs.readdirSync(out)).toEqual(["theirs"]);
  });
});

describe("a failure at any step removes the staging directory and is raised", () => {
  const steps: [string, () => void][] = [
    ["the open of a file", () => spies.push(spyOn(fs, "openSync").mockImplementationOnce(() => failure("EMFILE")))],
    [
      "the write of the second file",
      () => {
        const real = fs.writeSync;
        let calls = 0;
        spies.push(
          spyOn(fs, "writeSync").mockImplementation(((...args: Parameters<typeof fs.writeSync>) =>
            ++calls === 2 ? failure("ENOSPC") : real(...args)) as typeof fs.writeSync),
        );
      },
    ],
    ["the sync of a file", () => spies.push(spyOn(fs, "fsyncSync").mockImplementationOnce(() => failure("EIO")))],
    [
      "the sync of a directory",
      () => {
        const real = fs.fsyncSync;
        let calls = 0;
        spies.push(spyOn(fs, "fsyncSync").mockImplementation((fd) => (++calls === 5 ? failure("EIO") : real(fd))));
      },
    ],
    [
      "the creation of a package's directory",
      () => {
        const real = fs.mkdirSync;
        let calls = 0;
        spies.push(
          spyOn(fs, "mkdirSync").mockImplementation(((target: fs.PathLike, options?: fs.MakeDirectoryOptions) =>
            ++calls === 2 ? failure("ENOSPC") : real(target, options)) as typeof fs.mkdirSync),
        );
      },
    ],
    ["the rename", () => spies.push(spyOn(fs, "renameSync").mockImplementationOnce(() => failure("EXDEV")))],
  ];

  function failure(code: string): never {
    throw errnoError(code);
  }

  // Windows syncs no directory, so it has no directory sync to fail.
  const platformSteps = steps.filter(
    ([name]) => directorySyncs(process.platform) || name !== "the sync of a directory",
  );

  test.each(platformSteps)("%s", async (_, plant) => {
    const { parent, out } = freshOut();
    plant();
    await expect(writeProviderDirectory(out, PACKAGES, commit)).rejects.toThrow(/^planted /);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("an error finish raises", async () => {
    const { parent, out } = freshOut();
    const error = new Error("the child admission could not start");
    await expect(
      writeProviderDirectory(out, PACKAGES, async () => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("an error of the check of --out other than its absence is raised, and nothing is created", async () => {
    const { parent, out } = freshOut();
    const real = fs.lstatSync;
    spies.push(
      spyOn(fs, "lstatSync").mockImplementation(((target: fs.PathLike) =>
        String(target) === out ? failure("EIO") : real(target)) as typeof fs.lstatSync),
    );
    await expect(writeProviderDirectory(out, PACKAGES, commit)).rejects.toThrow("planted EIO");
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("an error of the parent's check other than its absence is raised", async () => {
    const { out } = freshOut();
    spies.push(spyOn(fs, "statSync").mockImplementationOnce(() => failure("EIO")));
    await expect(writeProviderDirectory(out, PACKAGES, commit)).rejects.toThrow("planted EIO");
  });

  test("an error of the staging directory's creation that is not the operator's is raised", async () => {
    const { parent, out } = freshOut();
    spies.push(spyOn(fs, "mkdirSync").mockImplementationOnce(() => failure("ENOSPC")));
    await expect(writeProviderDirectory(out, PACKAGES, commit)).rejects.toThrow("planted ENOSPC");
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("an error of the rename that is not a taken --out is raised after the removal", async () => {
    const { parent, out } = freshOut();
    spies.push(spyOn(fs, "renameSync").mockImplementationOnce(() => failure("EACCES")));
    await expect(writeProviderDirectory(out, PACKAGES, commit)).rejects.toThrow("planted EACCES");
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("an EPERM of the rename while --out is absent is raised, not read as a taken --out", async () => {
    const { parent, out } = freshOut();
    spies.push(spyOn(fs, "renameSync").mockImplementationOnce(() => failure("EPERM")));
    await expect(writeProviderDirectory(out, PACKAGES, commit)).rejects.toThrow("planted EPERM");
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("a removal that fails is raised, not swallowed", async () => {
    const { out } = freshOut();
    spies.push(spyOn(fs, "renameSync").mockImplementationOnce(() => failure("EXDEV")));
    spies.push(spyOn(fs, "rmSync").mockImplementationOnce(() => failure("EBUSY")));
    await expect(writeProviderDirectory(out, PACKAGES, commit)).rejects.toThrow("planted EBUSY");
  });
});

describe("the packages it is given", () => {
  test.each([[{ name: "../escape", version: "1.0.0" }], [{ name: "@libredb/provider-redis", version: "../../x" }]])(
    "a name or version outside the npm forms is raised before anything is created: %p",
    async (identity) => {
      const { parent, out } = freshOut();
      await expect(writeProviderDirectory(out, [{ ...identity, entries: [] }], commit)).rejects.toThrow(
        "not a package name and an exact version",
      );
      expect(fs.readdirSync(parent)).toEqual([]);
    },
  );
});

describe("an owned --out cleared before the install", () => {
  const LEFTOVER = ".providers-install.providers.4242.tmp";

  test("a directory at --out and a leftover of this --out are removed, each named, and the install then writes", async () => {
    const { parent, out } = freshOut();
    fs.mkdirSync(path.join(out, "old"), { recursive: true });
    fs.writeFileSync(path.join(out, "old", "file"), "");
    fs.mkdirSync(path.join(parent, LEFTOVER));
    fs.writeFileSync(path.join(parent, LEFTOVER, "half-written"), "");
    expect(clearOwnedOutput(out)).toEqual([
      { path: out, was: "out", kind: "directory" },
      { path: path.join(parent, LEFTOVER), was: "leftover-staging", kind: "directory" },
    ]);
    expect(fs.readdirSync(parent)).toEqual([]);
    expect(await writeProviderDirectory(out, PACKAGES, commit)).toEqual({ outcome: "written" });
    expect(fs.readdirSync(parent)).toEqual(["providers"]);
  });

  test("a file at --out is removed and named as neither a link nor a directory", () => {
    const { parent, out } = freshOut();
    fs.writeFileSync(out, "");
    expect(clearOwnedOutput(out)).toEqual([{ path: out, was: "out", kind: "other" }]);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("a link at --out is removed as a link, and what it points at is kept", () => {
    const { parent, out } = freshOut();
    const target = path.join(scratch, `link-target-${counter++}`);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "kept"), "");
    fs.symlinkSync(target, out);
    expect(clearOwnedOutput(out)).toEqual([{ path: out, was: "out", kind: "link" }]);
    expect(fs.readdirSync(parent)).toEqual([]);
    expect(fs.readdirSync(target)).toEqual(["kept"]);
  });

  test("leftovers of every process are removed in name order", () => {
    const { parent, out } = freshOut();
    fs.mkdirSync(path.join(parent, ".providers-install.providers.7.tmp"));
    fs.mkdirSync(path.join(parent, ".providers-install.providers.12.tmp"));
    expect(clearOwnedOutput(out).map((removal) => path.basename(removal.path))).toEqual([
      ".providers-install.providers.12.tmp",
      ".providers-install.providers.7.tmp",
    ]);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("every other entry of the parent is left alone, another --out's leftover included", () => {
    const { parent, out } = freshOut();
    const others = [
      ".providers-install.other.4242.tmp",
      ".providers-install.providers.x.tmp",
      "providers-old",
      "set-other",
    ];
    for (const name of others) fs.mkdirSync(path.join(parent, name));
    fs.mkdirSync(out);
    expect(clearOwnedOutput(out)).toEqual([{ path: out, was: "out", kind: "directory" }]);
    expect(fs.readdirSync(parent).sort()).toEqual([...others].sort());
  });

  test("nothing to clear answers no removal and changes nothing", () => {
    const { parent, out } = freshOut();
    expect(clearOwnedOutput(out)).toEqual([]);
    expect(fs.readdirSync(parent)).toEqual([]);
  });

  test("a missing parent, or one that is not a directory, is left to the output check, which refuses it", () => {
    expect(clearOwnedOutput(path.join(scratch, `missing-${counter++}`, "providers"))).toEqual([]);
    const parent = path.join(scratch, `file-${counter++}`);
    fs.writeFileSync(parent, "");
    expect(clearOwnedOutput(path.join(parent, "providers"))).toEqual([]);
  });

  test("an error of the parent's check other than its absence is raised", () => {
    const { out } = freshOut();
    spies.push(
      spyOn(fs, "statSync").mockImplementationOnce(() => {
        throw errnoError("EIO");
      }),
    );
    expect(() => clearOwnedOutput(out)).toThrow("planted EIO");
  });

  test("a removal that fails is raised, not swallowed", () => {
    const { out } = freshOut();
    fs.mkdirSync(out);
    spies.push(
      spyOn(fs, "rmSync").mockImplementationOnce(() => {
        throw errnoError("EBUSY");
      }),
    );
    expect(() => clearOwnedOutput(out)).toThrow("planted EBUSY");
  });

  test("a removal the parent's mode forbids is raised, where the mode binds this user", () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const { parent, out } = freshOut();
    fs.mkdirSync(out);
    fs.chmodSync(parent, 0o555);
    try {
      expect(() => clearOwnedOutput(out)).toThrow();
      expect(fs.readdirSync(parent)).toEqual(["providers"]);
    } finally {
      fs.chmodSync(parent, 0o755);
    }
  });
});
