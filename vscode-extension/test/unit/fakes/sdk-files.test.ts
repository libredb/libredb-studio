// The SDK's files the extension's Node tests read, from test/fakes/sdk-files.ts: each one resolved from the installed
// package `@libredb/provider-sdk`, read over a planted root that installs a package of that name at a layout of its own
// and holds no workspace directory, so a read that reached a repository path instead of the installed package would
// miss.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sdkFixtureFile, sdkSchemaFile } from "../../fakes/sdk-files";

/** The planted package's files, by their path inside it, each with bytes no other planted file has. */
const PLANTED: Readonly<Record<string, string>> = {
  "package.json": `${JSON.stringify({
    name: "@libredb/provider-sdk",
    version: "0.0.1",
    exports: { "./manifest.schema.json": "./schema/planted.schema.json" },
  })}\n`,
  "schema/planted.schema.json": '{"planted":"schema"}\n',
  "tests/fixtures/minimal-manifest.json": '{"planted":"minimal"}\n',
};

describe("the SDK's files the extension's tests read", () => {
  const roots: string[] = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A temporary root holding a package.json and, unless `install` is false, the planted SDK in its node_modules. */
  function plantedRoot(install = true): string {
    const root = mkdtempSync(join(tmpdir(), "sdk-files-"));
    roots.push(root);
    writeFileSync(join(root, "package.json"), `${JSON.stringify({ name: "planted-studio", private: true })}\n`);
    if (install) {
      for (const [file, text] of Object.entries(PLANTED)) {
        const target = join(root, "node_modules", "@libredb", "provider-sdk", file);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
    }
    return root;
  }

  it("reads the schema from the installed package's export and a fixture beside its root", () => {
    const root = plantedRoot();
    assert.deepEqual(readdirSync(root).sort(), ["node_modules", "package.json"]);
    assert.equal(readFileSync(sdkSchemaFile(root), "utf8"), PLANTED["schema/planted.schema.json"]);
    assert.equal(
      readFileSync(sdkFixtureFile("minimal-manifest.json", root), "utf8"),
      PLANTED["tests/fixtures/minimal-manifest.json"],
    );
  });

  it("refuses a root that installs no SDK", () => {
    const root = plantedRoot(false);
    assert.throws(() => sdkSchemaFile(root));
    assert.throws(() => sdkFixtureFile("minimal-manifest.json", root));
  });

  it("refuses a fixture when the package the SDK's name resolves to names another package", () => {
    const root = plantedRoot();
    const manifest = join(root, "node_modules", "@libredb", "provider-sdk", "package.json");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace('"@libredb/provider-sdk"', '"@acme/elsewhere"'));
    assert.throws(
      () => sdkFixtureFile("minimal-manifest.json", root),
      /planted\.schema\.json lies in the package @acme\/elsewhere, not @libredb\/provider-sdk$/,
    );
  });

  it("resolves the repository's installed SDK by default", () => {
    const schema = JSON.parse(readFileSync(sdkSchemaFile(), "utf8")) as { $defs?: unknown };
    assert.equal(typeof schema.$defs, "object");
    const minimal = JSON.parse(readFileSync(sdkFixtureFile("minimal-manifest.json"), "utf8")) as { engines?: unknown };
    assert.ok(Array.isArray(minimal.engines));
  });
});
