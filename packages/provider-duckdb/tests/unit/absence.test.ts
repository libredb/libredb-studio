/**
 * The driver's absence (#840): a build that does not carry this platform's DuckDB addon says so, and names the tags
 * that do carry it.
 *
 * The package's driver is bundled beside its entry (dist/duckdb/api.cjs, build-steps.mjs), and its loader
 * (native/bindings.cjs) requires this platform's addon by a literal path. Two failures mean the addon is not in this
 * build: the resolution of that path failing, which is how the -alpine-slim image's build looks, since its bundled step
 * leaves the package's native files out (`--variant alpine-slim`), and the loader's own sentence for a platform the
 * manifest declares no target for. Every other failure of the load is re-raised untouched: "DuckDB is not in this
 * build" is a false statement about a corrupt addon, a library the addon cannot link or another missing module.
 *
 * No addon is loaded here: each load is a function the test hands the driver's loader.
 */
import { describe, expect, test } from "bun:test";
import { describeDriverAbsence, loadDuckDBDriver } from "../../src/driver";
import { ConnectionError } from "../../src/errors";
import { opened, refusalOf, rejection } from "../helpers/served";

/** Node.js's resolution failure of the loader's literal path, as the built driver raises it without its addon. */
function addonAbsence(): Error {
  const error = new Error(
    "Cannot find module './linux-x64-musl/duckdb.node'\nRequire stack:\n- /app/providers/@libredb/provider-duckdb/0.1.0/dist/duckdb/api.cjs",
  );
  (error as Error & { code: string }).code = "MODULE_NOT_FOUND";
  return error;
}

/** The loader's own refusal on a platform the manifest declares no target for. */
const NO_TARGET = new Error(
  "The DuckDB provider package carries no native addon for aix-ppc64: it ships addons for linux-x64-glibc.",
);

describe("describeDriverAbsence", () => {
  test("recognizes the resolution failure of this platform's addon file", () => {
    expect(describeDriverAbsence(addonAbsence())).toBeInstanceOf(ConnectionError);
  });

  test("recognizes the loader's refusal of a platform with no declared target", () => {
    expect(describeDriverAbsence(NO_TARGET)).toBeInstanceOf(ConnectionError);
  });

  test("names the tags that do ship the driver, so the operator can act on it", () => {
    const message = describeDriverAbsence(addonAbsence())?.message ?? "";

    expect(message).toContain("alpine-slim");
    expect(message).toContain("the default and -alpine tags ship it");
    expect(message).toContain(`${process.platform}-${process.arch}`);
  });

  test("prints no path from this deployment's own file layout", () => {
    const message = describeDriverAbsence(addonAbsence())?.message ?? "";

    // The control is the input: the error it was built from carries both.
    expect(addonAbsence().message).toContain("/app/providers/");
    expect(message).not.toContain("/app/");
    expect(message).not.toContain("Require stack");
  });

  test("declines a module-resolution failure for another module", () => {
    // "DuckDB is not in this build" would be a false statement here, and it would send the operator to change tags
    // over an unrelated fault.
    const other = new Error("Cannot find module 'detect-libc'");
    (other as Error & { code: string }).code = "MODULE_NOT_FOUND";

    expect(describeDriverAbsence(other)).toBeNull();
  });

  test("declines a failure of the addon itself, which is not about resolution", () => {
    expect(describeDriverAbsence(new Error("libduckdb.so: cannot open shared object file"))).toBeNull();
    expect(describeDriverAbsence(new Error("duckdb.node: invalid ELF header"))).toBeNull();
  });

  test("declines a thrown non-Error without assuming it has a message", () => {
    expect(describeDriverAbsence("duckdb.node exploded")).toBeNull();
  });
});

describe("loadDuckDBDriver", () => {
  test("hands back whatever the loader resolved", async () => {
    const stub = { DuckDBInstance: { create: () => {} } } as unknown as typeof import("@duckdb/node-api");

    expect(await loadDuckDBDriver(async () => stub)).toBe(stub);
  });

  test("raises the absence when the addon is not in this build", async () => {
    const attempt = loadDuckDBDriver(async () => {
      throw addonAbsence();
    });

    await expect(attempt).rejects.toBeInstanceOf(ConnectionError);
  });

  test("re-raises every other import failure unchanged", async () => {
    const corrupt = new Error("libduckdb.so: invalid ELF header");
    const attempt = loadDuckDBDriver(async () => {
      throw corrupt;
    });

    // Identity, not shape: a wrapped copy would lose the stack that says which file failed to load.
    await expect(attempt).rejects.toBe(corrupt);
  });
});

describe("an open in a build without the addon", () => {
  test("is refused as a connection failure in the absence's sentence", async () => {
    const refused = refusalOf(
      await rejection(
        opened(":memory:", {
          loadDriver: async () => {
            throw addonAbsence();
          },
        }),
      ),
    );

    expect(refused.kind).toBe("connection");
    expect(refused.message).toContain("DuckDB is not available in this deployment");
  });
});
