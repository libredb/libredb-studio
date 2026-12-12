/**
 * The workspace package listing every gate reads (packages/README.md, "Layout").
 *
 * A package is a directory `packages/<name>/` holding a `package.json`. Anything else
 * that is a directory under `packages/` is refused by name, because a gate that skipped
 * it would leave its tests unrun and its source unmeasured without a word.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  isPackageSourcePath,
  isPackageTestPath,
  providerPackageDirectories,
  workspacePackageDirectories,
  workspacePackageManifests,
  workspacePackageNames,
  workspacePackageSourcePaths,
} from "../../scripts/workspace-packages.mjs";

const repositoryRoot = path.resolve(import.meta.dir, "../..");
const scratchRoots: string[] = [];

/** A throwaway root holding the given files, each written empty unless content is given. */
function root(files: Record<string, string> = {}): string {
  const scratch = mkdtempSync(path.join(tmpdir(), "workspace-packages-"));
  scratchRoots.push(scratch);
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(scratch, file)), { recursive: true });
    writeFileSync(path.join(scratch, file), content);
  }
  return scratch;
}

afterEach(() => {
  for (const scratch of scratchRoots.splice(0)) rmSync(scratch, { recursive: true, force: true });
});

describe("workspacePackageDirectories", () => {
  test("returns no package when packages/ is absent", () => {
    expect(workspacePackageDirectories(root({ "package.json": "{}" }))).toEqual([]);
  });

  test("skips files such as packages/README.md", () => {
    expect(workspacePackageDirectories(root({ "packages/README.md": "# Packages\n" }))).toEqual([]);
  });

  test("lists each directory holding a package.json, sorted, as packages/<name>", () => {
    const scratch = root({
      "packages/zeta/package.json": "{}",
      "packages/alpha/package.json": "{}",
      "packages/README.md": "",
    });

    expect(workspacePackageDirectories(scratch)).toEqual(["packages/alpha", "packages/zeta"]);
  });

  test("refuses a directory under packages/ without a package.json by name", () => {
    const scratch = root({ "packages/planted/package.json": "{}", "packages/stray/tests/a.test.ts": "" });

    expect(() => workspacePackageDirectories(scratch)).toThrow(
      "packages/stray has no package.json, so it is not a workspace package",
    );
  });

  test("refuses a symbolic link under packages/ by name", () => {
    const scratch = root({ "elsewhere/package.json": "{}" });
    mkdirSync(path.join(scratch, "packages"));
    // A junction needs no privilege on Windows; on POSIX the type argument is ignored.
    symlinkSync(path.join(scratch, "elsewhere"), path.join(scratch, "packages/linked"), "junction");

    expect(() => workspacePackageDirectories(scratch)).toThrow("packages/linked is a symbolic link or junction");
  });

  test("the repository lists its workspace packages: the provider SDK, the grant register and its provider packages", () => {
    expect(workspacePackageDirectories(repositoryRoot)).toEqual(
      ["packages/grant-register", "packages/provider-sdk", ...providerPackageDirectories(repositoryRoot)].sort(),
    );
  });
});

describe("the bundled install", () => {
  test("the bundled install's directory is no workspace member, so the root install neither reads its list nor locks its packages", () => {
    const bundled = "distribution/bundled";
    const workspaces = JSON.parse(readFileSync(path.join(repositoryRoot, "package.json"), "utf8"))
      .workspaces as string[];
    expect(workspaces.filter((pattern) => new Bun.Glob(pattern).match(bundled))).toEqual([]);
    expect(
      workspacePackageDirectories(repositoryRoot).filter((directory) => directory.startsWith("distribution/")),
    ).toEqual([]);
    // The root lockfile names no member there and locks no bundled provider package.
    const rootLock = readFileSync(path.join(repositoryRoot, "bun.lock"), "utf8");
    expect([rootLock.includes(`"${bundled}"`), /"@libredb\/provider-[a-z0-9-]+@\d/.test(rootLock)]).toEqual([
      false,
      false,
    ]);
  });
});

describe("providerPackageDirectories", () => {
  test("lists every workspace package under packages/provider- but the SDK, sorted", () => {
    const scratch = root({
      "packages/provider-zeta/package.json": "{}",
      "packages/provider-alpha/package.json": "{}",
      "packages/provider-sdk/package.json": "{}",
      "packages/grant-register/package.json": "{}",
      "packages/providers/package.json": "{}",
    });

    expect(providerPackageDirectories(scratch)).toEqual(["packages/provider-alpha", "packages/provider-zeta"]);
  });

  test("the repository's provider packages are its packages/provider-* directories that state a provider manifest", () => {
    const stating = readdirSync(path.join(repositoryRoot, "packages"))
      .filter((name) => name.startsWith("provider-") && name !== "provider-sdk")
      .filter((name) => existsSync(path.join(repositoryRoot, "packages", name, "libredb-provider.json")))
      .map((name) => `packages/${name}`)
      .sort();
    expect(stating.length).toBeGreaterThan(0);
    expect(providerPackageDirectories(repositoryRoot)).toEqual(stating);
  });
});

describe("workspacePackageNames", () => {
  test("workspacePackageNames returns no name when packages/ is absent", () => {
    expect(workspacePackageNames(root({ "package.json": "{}" }))).toEqual([]);
  });

  test("workspacePackageNames lists each package's manifest name in directory order", () => {
    const scratch = root({
      "packages/zeta/package.json": JSON.stringify({ name: "@libredb/first" }),
      "packages/alpha/package.json": JSON.stringify({ name: "planted-second" }),
    });

    expect(workspacePackageNames(scratch)).toEqual(["planted-second", "@libredb/first"]);
  });

  test("workspacePackageNames refuses a package manifest without a string name, naming the file", () => {
    expect(() => workspacePackageNames(root({ "packages/planted/package.json": "{}" }))).toThrow(
      "packages/planted/package.json has no string name",
    );
    expect(() => workspacePackageNames(root({ "packages/planted/package.json": JSON.stringify({ name: 7 }) }))).toThrow(
      "packages/planted/package.json has no string name",
    );
  });

  test("workspacePackageManifests returns each package's directory and manifest", () => {
    const manifest = { name: "@libredb/planted", types: "./src/index.ts" };
    const scratch = root({ "packages/planted/package.json": JSON.stringify(manifest) });

    expect(workspacePackageManifests(scratch)).toEqual([{ directory: "packages/planted", manifest }]);
  });

  test("the repository names its workspace packages: the provider SDK, the grant register and its provider packages", () => {
    const providers = providerPackageDirectories(repositoryRoot).map(
      (directory: string) =>
        (JSON.parse(readFileSync(path.join(repositoryRoot, directory, "package.json"), "utf8")) as { name: string })
          .name,
    );
    expect(workspacePackageNames(repositoryRoot)).toEqual(
      ["@libredb/grant-register", "@libredb/provider-sdk", ...providers].sort(),
    );
  });
});

describe("workspacePackageSourcePaths", () => {
  test("workspacePackageSourcePaths maps each export of each package to its source path", () => {
    const scratch = root({
      "packages/p/package.json": JSON.stringify({
        name: "@x/p",
        exports: { ".": "./src/index.ts", "./a": "./src/a/index.ts", "./b.json": "./src/b.json" },
      }),
    });

    expect(workspacePackageSourcePaths(scratch)).toEqual({
      "@x/p": ["./packages/p/src/index.ts"],
      "@x/p/a": ["./packages/p/src/a/index.ts"],
      "@x/p/b.json": ["./packages/p/src/b.json"],
    });
  });

  test("workspacePackageSourcePaths refuses an export whose target is not a path string, naming the package and the entry", () => {
    const scratch = root({
      "packages/p/package.json": JSON.stringify({
        name: "@x/p",
        exports: { ".": "./src/index.ts", "./a": { import: "./src/a.mjs", require: "./src/a.cjs" } },
      }),
    });

    expect(() => workspacePackageSourcePaths(scratch)).toThrow(
      'packages/p/package.json exports "./a" as something other than a path string',
    );
  });

  test("workspacePackageSourcePaths refuses a package without an exports object, naming the manifest", () => {
    const scratch = root({ "packages/p/package.json": JSON.stringify({ name: "@x/p" }) });

    expect(() => workspacePackageSourcePaths(scratch)).toThrow("packages/p/package.json has no exports object");
  });

  test("the repository maps the provider SDK's root and every subpath it exports", () => {
    const paths = workspacePackageSourcePaths(repositoryRoot);

    expect(paths["@libredb/provider-sdk"]).toEqual(["./packages/provider-sdk/src/index.ts"]);
    expect(paths["@libredb/provider-sdk/manifest"]).toEqual(["./packages/provider-sdk/src/manifest/index.ts"]);
  });
});

describe("the package path rules", () => {
  test("a package's source is what sits under packages/<name>/src/", () => {
    expect(isPackageSourcePath("packages/planted/src/index.ts")).toBe(true);
    expect(isPackageSourcePath("packages/planted/src/deep/a.ts")).toBe(true);
    expect(isPackageSourcePath("packages/planted/tests/a.test.ts")).toBe(false);
    expect(isPackageSourcePath("packages/src/index.ts")).toBe(false);
    expect(isPackageSourcePath("src/lib/types.ts")).toBe(false);
  });

  test("a package's tests are what sits under packages/<name>/tests/", () => {
    expect(isPackageTestPath("packages/planted/tests/a.test.ts")).toBe(true);
    expect(isPackageTestPath("packages/planted/src/a.test.ts")).toBe(false);
    expect(isPackageTestPath("packages/tests/a.test.ts")).toBe(false);
    expect(isPackageTestPath("tests/unit/a.test.ts")).toBe(false);
  });
});
