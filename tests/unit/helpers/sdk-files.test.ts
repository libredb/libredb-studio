/**
 * The SDK's files a Studio test reads, from tests/helpers/sdk-files.ts: each one resolved from the installed package
 * `@libredb/provider-sdk`, read over a planted root that installs a package of that name at a layout of its own and holds
 * no workspace directory, so a read that reached a repository path instead of the installed package would miss.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  sdkFixtureFile,
  sdkPackageManifest,
  sdkSchemaFile,
  sdkSmallestManifestFile,
  sdkTestingModule,
} from "../../helpers/sdk-files";

/** The planted package's files, by their path inside it, each with bytes no other planted file has. */
const PLANTED: Readonly<Record<string, string>> = {
  "package.json": `${JSON.stringify({
    name: "@libredb/provider-sdk",
    version: "0.0.1",
    type: "module",
    exports: {
      "./manifest.schema.json": "./schema/planted.schema.json",
      "./smallest-manifest.json": "./schema/planted-smallest.json",
      "./testing": "./lib/planted-testing.js",
    },
  })}\n`,
  "schema/planted.schema.json": '{"planted":"schema"}\n',
  "schema/planted-smallest.json": '{"planted":"smallest"}\n',
  "lib/planted-testing.js": "export const planted = 'testing';\n",
  "tests/fixtures/minimal-manifest.json": '{"planted":"minimal"}\n',
  "tests/fixtures/tokenizer/command-words.json": '{"planted":"command words"}\n',
};

describe("the SDK's files a Studio test reads", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A temporary root holding a package.json and, unless `install` is false, the planted SDK in its node_modules. */
  function plantedRoot(install = true): string {
    const root = mkdtempSync(path.join(tmpdir(), "sdk-files-"));
    roots.push(root);
    writeFileSync(path.join(root, "package.json"), `${JSON.stringify({ name: "planted-studio", private: true })}\n`);
    if (install) {
      for (const [file, text] of Object.entries(PLANTED)) {
        const target = path.join(root, "node_modules", "@libredb", "provider-sdk", file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
    }
    return root;
  }

  test("the schema, the smallest manifest and the testing module are the installed package's exports", () => {
    const root = plantedRoot();
    expect(readdirSync(root).sort()).toEqual(["node_modules", "package.json"]);
    expect(readFileSync(sdkSchemaFile(root), "utf8")).toBe(PLANTED["schema/planted.schema.json"]);
    expect(readFileSync(sdkSmallestManifestFile(root), "utf8")).toBe(PLANTED["schema/planted-smallest.json"]);
    expect(readFileSync(sdkTestingModule(root), "utf8")).toBe(PLANTED["lib/planted-testing.js"]);
  });

  test("a fixture is read from the installed package's tests/fixtures, nested names included", () => {
    const root = plantedRoot();
    expect(readFileSync(sdkFixtureFile("minimal-manifest.json", root), "utf8")).toBe(
      PLANTED["tests/fixtures/minimal-manifest.json"],
    );
    expect(readFileSync(sdkFixtureFile("tokenizer/command-words.json", root), "utf8")).toBe(
      PLANTED["tests/fixtures/tokenizer/command-words.json"],
    );
  });

  test("a root that installs no SDK is refused, never read from another place", () => {
    const root = plantedRoot(false);
    expect(() => sdkSchemaFile(root)).toThrow();
    expect(() => sdkSmallestManifestFile(root)).toThrow();
    expect(() => sdkTestingModule(root)).toThrow();
    expect(() => sdkFixtureFile("minimal-manifest.json", root)).toThrow();
  });

  test("a fixture is refused when the package the SDK's name resolves to names another package", () => {
    const root = plantedRoot();
    const manifest = path.join(root, "node_modules", "@libredb", "provider-sdk", "package.json");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace('"@libredb/provider-sdk"', '"@acme/elsewhere"'));
    expect(() => sdkFixtureFile("minimal-manifest.json", root)).toThrow(
      /planted\.schema\.json lies in the package @acme\/elsewhere, not @libredb\/provider-sdk$/,
    );
  });

  test("the package manifest is the installed package's package.json, read from its root", () => {
    const root = plantedRoot();
    expect(sdkPackageManifest(root)).toEqual(JSON.parse(PLANTED["package.json"] as string));
    expect(() => sdkPackageManifest(plantedRoot(false))).toThrow();
  });

  test("sdkPackageManifest refuses a resolved package that names another", () => {
    const root = plantedRoot();
    const manifest = path.join(root, "node_modules", "@libredb", "provider-sdk", "package.json");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace('"@libredb/provider-sdk"', '"@acme/elsewhere"'));
    expect(() => sdkPackageManifest(root)).toThrow(
      /planted\.schema\.json lies in the package @acme\/elsewhere, not @libredb\/provider-sdk$/,
    );
  });

  test("the repository's own reads resolve the installed SDK", () => {
    const schema = JSON.parse(readFileSync(sdkSchemaFile(), "utf8")) as { $defs?: unknown };
    expect(typeof schema.$defs).toBe("object");
    const minimal = JSON.parse(readFileSync(sdkFixtureFile("minimal-manifest.json"), "utf8")) as { engines?: unknown };
    expect(Array.isArray(minimal.engines)).toBe(true);
    expect(sdkPackageManifest().name).toBe("@libredb/provider-sdk");
  });
});
