import assert from "node:assert/strict";
import { join } from "node:path";
import { backendForkOptions, inheritedBundledDirectoryRefusal } from "../../src/host/fork-options";

describe("backendForkOptions", () => {
  it("forks the child as part 1 starts it, with no execPath of its own", () => {
    const options = backendForkOptions("/ext", "/data");
    assert.equal("execPath" in options, false);
    assert.deepEqual(options.execArgv, []);
    assert.equal(options.cwd, "/ext");
    assert.deepEqual(options.stdio, ["ignore", "pipe", "pipe", "ipc"]);
    assert.equal(options.serialization, "json");
    assert.equal(options.windowsHide, true);
  });

  it("hands the child this process's environment, Node mode and production, and no enabled provider list", () => {
    const { env } = backendForkOptions("/ext", "/data");
    assert.ok(env);
    assert.equal(env.PATH, process.env.PATH);
    assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(env.ELECTRON_NO_ASAR, "1");
    assert.equal(env.NODE_ENV, "production");
    assert.equal(Object.hasOwn(env, "LIBREDB_ENABLED_PROVIDERS"), false);
  });

  it("drops the enabled provider list whatever its key's case, as Windows' environment does not tell cases apart", () => {
    const planted = "Libredb_Enabled_Providers";
    process.env[planted] = "postgres";
    try {
      const { env } = backendForkOptions("/ext", "/data");
      assert.ok(env);
      assert.deepEqual(
        Object.keys(env).filter((key) => key.toUpperCase() === "LIBREDB_ENABLED_PROVIDERS"),
        [],
      );
    } finally {
      delete process.env[planted];
    }
  });

  it("uses the execPath it is given", () => {
    assert.equal(backendForkOptions("/ext", "/data", "/vscode/code").execPath, "/vscode/code");
  });

  it("forks the child with LIBREDB_BUNDLED_PROVIDERS_DIR at the extension's dist/providers", () => {
    const root = join("ext", "root");
    const { env } = backendForkOptions(root, "/data");
    assert.ok(env);
    // join, so the separator is the platform's: a backslash on Windows, a slash elsewhere.
    assert.equal(env.LIBREDB_BUNDLED_PROVIDERS_DIR, join(root, "dist", "providers"));
  });

  it("forks the child with STORAGE_SQLITE_PATH in the data directory it is given, outside the extension's folder", () => {
    const data = join("global-storage", "data");
    const options = backendForkOptions(join("ext", "root"), data);
    assert.ok(options.env);
    // Studio's data directory is the folder that holds this file (storageLocation in src/lib/data-dir.ts), so a
    // provider's state directory lands under `data`, which an update of the extension does not replace.
    assert.equal(options.env.STORAGE_SQLITE_PATH, join(data, "libredb-storage.db"));
    assert.equal(options.cwd, join("ext", "root"));
  });

  it("drops an inherited STORAGE_SQLITE_PATH in any letter case, so only the extension's own reaches the child", () => {
    for (const planted of ["STORAGE_SQLITE_PATH", "Storage_Sqlite_Path"]) {
      process.env[planted] = join("elsewhere", "libredb-storage.db");
      try {
        const { env } = backendForkOptions("/ext", "/data");
        assert.ok(env);
        assert.deepEqual(
          Object.entries(env).filter(([key]) => key.toUpperCase() === "STORAGE_SQLITE_PATH"),
          [["STORAGE_SQLITE_PATH", join("/data", "libredb-storage.db")]],
        );
      } finally {
        delete process.env[planted];
      }
    }
  });

  it("refuses an inherited LIBREDB_BUNDLED_PROVIDERS_DIR in any letter case, naming it, and forks nothing", () => {
    // Windows' environment does not tell cases apart, and a copy keeps the key as it was cased.
    for (const planted of ["LIBREDB_BUNDLED_PROVIDERS_DIR", "Libredb_Bundled_Providers_Dir"]) {
      process.env[planted] = join("elsewhere", "providers");
      try {
        assert.throws(() => backendForkOptions("/ext", "/data"), {
          message: inheritedBundledDirectoryRefusal(planted),
        });
      } finally {
        delete process.env[planted];
      }
    }
    assert.equal(
      inheritedBundledDirectoryRefusal("LIBREDB_BUNDLED_PROVIDERS_DIR"),
      "The LibreDB backend cannot start: LIBREDB_BUNDLED_PROVIDERS_DIR is set in VS Code's environment, and the extension sets it for its backend to the providers directory it ships; unset it and restart VS Code.",
    );
  });
});
