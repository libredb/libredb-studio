/**
 * The Db2 driver seam (#786): the driver is named by one file of the package's `src/`, driver.ts, and loaded there
 * only through a dynamic import of the copy the build places beside the bundle (`./db2-node/index.cjs`), inside a
 * function.
 *
 * The driver carries eight prebuilt native addons, and a module-scope import would load one into Studio's process at
 * admission. It is also the one place a build without the driver's addon is told so, and the one place the driver's
 * own types are kept out of the package:
 * `driver.ts` declares the narrow shape the rest of the provider reads, leaves out the two options
 * this provider does not use, and names `securityMechanism` with the one value it may pass.
 */

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const SRC = join(ROOT, "src");
const DRIVER_FILE = join(SRC, "driver.ts");

/** Every TypeScript source under `src/`. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

/** An import, a require or a dynamic import of the driver or of its copy beside the bundle, as code rather than prose. */
const IMPORTS_DRIVER = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](?:db2-node|\.\/db2-node\/index\.cjs)["']/;

describe("the db2-node seam", () => {
  test("only driver.ts imports the driver anywhere under the package's src/", () => {
    const importers = sources(SRC)
      .filter((file) => IMPORTS_DRIVER.test(readFileSync(file, "utf8")))
      .map((file) => relative(ROOT, file).split(sep).join("/"));

    expect(importers).toEqual(["src/driver.ts"]);
  });

  test("the import is the default of the loader, never at module scope", () => {
    const source = readFileSync(DRIVER_FILE, "utf8");

    expect(source).toContain('= async () => (await import("./db2-node/index.cjs")).default as Db2Driver');
    expect(source).not.toMatch(/^import[^;]*["'](?:db2-node|\.\/db2-node\/index\.cjs)["']/m);
  });

  test("the detector sees every spelling of an import and ignores the name in prose", () => {
    expect(IMPORTS_DRIVER.test('import db2 from "db2-node";')).toBe(true);
    expect(IMPORTS_DRIVER.test('const m = await import("./db2-node/index.cjs");')).toBe(true);
    expect(IMPORTS_DRIVER.test("const m = await import('db2-node');")).toBe(true);
    expect(IMPORTS_DRIVER.test('require("db2-node")')).toBe(true);
    expect(IMPORTS_DRIVER.test("the db2-node driver is not installed")).toBe(false);
  });

  test("the client options type leaves out queryTimeout and currentSchema, and allows only the plaintext mechanism (M4, M6)", () => {
    const source = readFileSync(DRIVER_FILE, "utf8");
    const options = source.slice(
      source.indexOf("export interface Db2ClientOptions"),
      source.indexOf("export interface Db2Client {"),
    );

    expect(options).not.toMatch(/^\s+queryTimeout\??:/m);
    expect(options).not.toMatch(/^\s+currentSchema\??:/m);
    expect(options).toMatch(/^\s+securityMechanism\?: "userPassword";$/m);
  });
});

describe("loadDb2Driver", () => {
  // The real driver's load is build.test.ts's, in a Node.js child over the built package: its addon is never loaded
  // into this test process.
  const absent = (platform: string) =>
    `Db2 is not available in this deployment: the Db2 driver's native addon for ${platform} is not in this build. ` +
    "Use an image or a payload built for this platform, which ships it, to open Db2 connections.";

  test("the loader's refusal of a platform it holds no addon for is reported as the driver's absence", async () => {
    const { loadDb2Driver } = await import("../../src/driver");
    // db2-node's loader throws this once it finds no addon file for the platform, since the build replaced its
    // fallback to a per-platform package with this refusal.
    const noBinding = new Error("Failed to load native binding");

    await expect(loadDb2Driver(async () => Promise.reject(noBinding))).rejects.toThrow(
      absent(`${process.platform}-${process.arch}`),
    );
  });

  test("a resolution failure naming the driver is reported as the driver's absence", async () => {
    const { loadDb2Driver } = await import("../../src/driver");
    const missing = Object.assign(new Error("Cannot find module './db2-node/index.cjs' from '/app/dist/index.mjs'"), {
      code: "MODULE_NOT_FOUND",
    });

    await expect(loadDb2Driver(async () => Promise.reject(missing))).rejects.toThrow(
      absent(`${process.platform}-${process.arch}`),
    );
  });

  test("any other failure is re-raised untouched", async () => {
    const { loadDb2Driver, describeDriverAbsence } = await import("../../src/driver");
    const corrupt = new Error("invalid ELF header");
    const otherModule = Object.assign(new Error("Cannot find module 'left-pad'"), { code: "MODULE_NOT_FOUND" });

    await expect(loadDb2Driver(async () => Promise.reject(corrupt))).rejects.toBe(corrupt);
    expect(describeDriverAbsence(otherModule)).toBeNull();
    expect(describeDriverAbsence("db2-node")).toBeNull();
    expect(describeDriverAbsence(new Error("Failed to load native binding: libgcc_s.so.1 not found"))).toBeNull();
    expect(
      describeDriverAbsence(Object.assign(new Error("db2-node"), { code: "ERR_MODULE_NOT_FOUND" })),
    ).not.toBeNull();
  });
});
