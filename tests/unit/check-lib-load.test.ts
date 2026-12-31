/**
 * The packed library check (`bun run lib:load`, scripts/check-lib-load.mjs) (docs/TOOLCHAIN.md, "The packed library
 * loads (`lib:load`)").
 *
 * Every case that spawns a process passes an explicit timeout, and the case that plants a module looping forever
 * runs that module only in the child `node`, which the check bounds by its heap and its timeout.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { transformSync } from "esbuild";
import { parse } from "yaml";
import {
  admissionFailures,
  ancestorNodeModules,
  bundledHostFailures,
  childEnvironment,
  composedSpecifierFailures,
  linkDeclaredDependencies,
  loadFailures,
  moduleSpecifiers,
  packageNameOf,
  publishedEntries,
  publishedLoad,
  undeclaredSpecifiers,
} from "../../scripts/check-lib-load.mjs";
import { platformTimeoutMs } from "../helpers/platform-timeout";
import { missingUnixTool, resolveUnixTool, testIf } from "../helpers/posix-tools";
import { assertOwnExit } from "../helpers/spawn-outcome";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "../..");
const CHECK_LIB_LOAD = path.join(REPOSITORY_ROOT, "scripts", "check-lib-load.mjs");
const LOAD_LIB_ADMISSION_SCRIPT = path.join(REPOSITORY_ROOT, "scripts", "load-lib-admission.mjs");
const LOAD_LIB_CLOSURE_SCRIPT = path.join(REPOSITORY_ROOT, "scripts", "load-lib-closure.mjs");

const scratchRoots: string[] = [];
/**
 * How long a `node` child may run. On windows-latest a test that waits for one such child took 35.5 s (CI run
 * 51096940355), so Windows gives each twice the time.
 */
const CHILD_TIMEOUT_MS = platformTimeoutMs(35_000);
/** Over a third of the tests of this file start such a child, directly or through the check: the bound is above it. */
setDefaultTimeout(platformTimeoutMs(60_000));

afterAll(() => {
  for (const root of scratchRoots) rmSync(root, { recursive: true, force: true });
});

/** A throwaway directory under the real temporary directory, removed after the file. */
function scratch(prefix: string): string {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), prefix));
  scratchRoots.push(root);
  return root;
}

/** Writes each file relative to `root`, creating its directories. */
function write(root: string, files: Record<string, string>): string {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

describe("moduleSpecifiers", () => {
  test("reports every static, dynamic and CommonJS form, in source order", async () => {
    const text = [
      'import a from "static-import";',
      'export { b } from "export-from";',
      'import "side-effect";',
      'const c = () => import("dynamic-import");',
      'const d = require("require-call");',
      'const e = require.resolve("require-resolve");',
    ].join("\n");

    expect(await moduleSpecifiers(text, "chunk.mjs")).toEqual({
      specifiers: ["static-import", "export-from", "side-effect", "dynamic-import", "require-call", "require-resolve"],
      computed: [],
    });
  });

  test("reports an import-equals require, an import type node and a triple-slash types reference in a declaration", async () => {
    const text = [
      '/// <reference types="triple-slash" />',
      'import x = require("import-equals");',
      'export declare const y: import("import-type").Shape;',
    ].join("\n");

    expect((await moduleSpecifiers(text, "index.d.ts")).specifiers.sort()).toEqual(
      ["import-equals", "import-type", "triple-slash"].sort(),
    );
  });

  test("reports nothing for specifier-like text inside a string or a template literal", async () => {
    const text = [
      "const sql = 'select * from \"AS\"';",
      'const note = `import "inside-template"; require("inside-template")`;',
      "const quoted = \"import x from 'inside-string'\";",
    ].join("\n");

    expect(await moduleSpecifiers(text, "chunk.js")).toEqual({ specifiers: [], computed: [] });
  });

  test("reports nothing for what a JSDoc comment writes in a JavaScript chunk, an @import tag included", async () => {
    const text = [
      '/** @import { Shape } from "jsdoc-import" */',
      '/** @typedef {import("jsdoc-typedef").T} T */',
      '/** @param {import("jsdoc-param").P} p */',
      "export function f(p) {",
      '  return /** @type {import("jsdoc-cast").C} */ (p);',
      "}",
    ].join("\n");

    expect(await moduleSpecifiers(text, "chunk.mjs")).toEqual({ specifiers: [], computed: [] });
  });

  test("reports the text of each import() and require() argument that is computed, in source order", async () => {
    const text = "const n = 'x';\nimport(n);\nrequire(n);\nrequire.resolve(`a${n}`);\nimport();\n";

    expect(await moduleSpecifiers(text, "chunk.mjs")).toEqual({ specifiers: [], computed: ["n", "n", "`a${n}`", ""] });
  });

  test("reports a bare specifier and counts a computed import() in a module minified with names kept", async () => {
    // A provider package's build minifies with names kept: specifiers are string literals, which minification keeps,
    // and the computed argument stays an expression, renamed or not.
    const text = [
      'import "static-bare";',
      'export const fixed = () => import("dynamic-bare");',
      "export function later(name) {",
      "  return import(name);",
      "}",
    ].join("\n");
    const minified = transformSync(text, { format: "esm", minify: true, keepNames: true }).code;

    expect(minified.split("\n").filter((line) => line !== "")).toHaveLength(1);
    const { specifiers, computed } = await moduleSpecifiers(minified, "chunk.mjs");
    expect(specifiers).toEqual(["static-bare", "dynamic-bare"]);
    expect(computed).toHaveLength(1);
  });
});

describe("packageNameOf", () => {
  test("drops a subpath and keeps a scope", () => {
    expect(packageNameOf("yaml")).toBe("yaml");
    expect(packageNameOf("yaml/util")).toBe("yaml");
    expect(packageNameOf("@libredb/planted")).toBe("@libredb/planted");
    expect(packageNameOf("@libredb/planted/dist/x.js")).toBe("@libredb/planted");
  });
});

describe("publishedEntries", () => {
  test("names every JavaScript target of the exports map inside dist/, ESM and CJS, in the map's order, and no declaration or stylesheet target", () => {
    const manifest = {
      exports: {
        ".": {
          import: { types: "./dist/index.d.mts", default: "./dist/index.mjs" },
          require: { types: "./dist/index.d.ts", default: "./dist/index.js" },
        },
        "./workspace": {
          import: { types: "./dist/workspace.d.mts", default: "./dist/workspace.mjs" },
          require: { types: "./dist/workspace.d.ts", default: "./dist/workspace.js" },
        },
        "./tool": ["./dist/tool.cjs"],
        "./styles.css": "./dist/styles.css",
      },
    };

    expect(publishedEntries(manifest)).toEqual({
      entries: ["index.mjs", "index.js", "workspace.mjs", "workspace.js", "tool.cjs"],
      refusals: [],
    });
  });

  test("names a target two subpaths share once", () => {
    const manifest = { exports: { ".": "./dist/index.mjs", "./main": "./dist/index.mjs" } };

    expect(publishedEntries(manifest)).toEqual({ entries: ["index.mjs"], refusals: [] });
  });

  test("refuses a manifest with no exports map, since nothing then says what a host imports", () => {
    expect(publishedEntries({ name: "planted-library" }).refusals).toEqual([
      "the packed package.json has no exports map, so no entry can be loaded.",
    ]);
  });

  test("refuses a JavaScript target outside dist/ by name", () => {
    expect(publishedEntries({ exports: { "./cli": { default: "./bin/cli.mjs" } } }).refusals).toEqual([
      'the exports map publishes "./bin/cli.mjs", which is not a file of dist/, so its load cannot be checked.',
    ]);
  });

  test("refuses a target with a .. segment by name, since it leaves dist/ although it starts inside it", () => {
    expect(publishedEntries({ exports: { ".": "./dist/index.mjs", "./cli": "./dist/../bin/cli.js" } })).toEqual({
      entries: ["index.mjs"],
      refusals: [
        'the exports map publishes "./dist/../bin/cli.js", which holds a .. segment, which Node refuses in a package target, so its load cannot be checked.',
      ],
    });
  });

  test("refuses a target with a . or node_modules segment after ./dist/ by name, since Node refuses both in a package target", () => {
    expect(
      publishedEntries({
        exports: {
          ".": "./dist/index.mjs",
          "./dot": "./dist/./index.mjs",
          "./nested": "./dist/node_modules/yaml/index.js",
        },
      }),
    ).toEqual({
      entries: ["index.mjs"],
      refusals: [
        'the exports map publishes "./dist/./index.mjs", which holds a . segment, which Node refuses in a package target, so its load cannot be checked.',
        'the exports map publishes "./dist/node_modules/yaml/index.js", which holds a node_modules segment, which Node refuses in a package target, so its load cannot be checked.',
      ],
    });
  });

  test("refuses a subpath pattern target by name, since it names no one file to load", () => {
    expect(publishedEntries({ exports: { "./*": { import: "./dist/*.mjs" } } }).refusals).toEqual([
      'the exports map publishes the pattern "./dist/*.mjs", which names no one file, so its load cannot be checked.',
    ]);
  });

  test("refuses a .js target in a package whose type is module, since the load requires a .js file as CommonJS", () => {
    expect(publishedEntries({ type: "module", exports: { ".": "./dist/index.js" } }).refusals).toEqual([
      'the exports map publishes "./dist/index.js" in a package whose type is "module", and the load requires a .js file as CommonJS, so its load cannot be checked.',
    ]);
    expect(publishedEntries({ type: "commonjs", exports: { ".": "./dist/index.js" } })).toEqual({
      entries: ["index.js"],
      refusals: [],
    });
  });

  test("refuses a manifest whose exports map names no JavaScript file", () => {
    expect(publishedEntries({ exports: { "./styles.css": "./dist/styles.css" } }).refusals).toEqual([
      "the packed package.json's exports map publishes no JavaScript file, so no entry can be loaded.",
    ]);
  });
});

describe("undeclaredSpecifiers", () => {
  const manifest = { dependencies: { yaml: "1.0.0", react: "19.0.0" }, peerDependencies: { react: "19.0.0" } };
  const peerOnly = { dependencies: {}, peerDependencies: { react: "19.0.0" } };

  function distWith(files: Record<string, string>): string {
    return write(scratch("lib-load-dist-"), files);
  }

  test("names the file and the specifier of an undeclared static import", async () => {
    const dist = distWith({ "chunk-p.mjs": 'import "@libredb/planted";\n' });

    expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual([
      expect.stringContaining('dist/chunk-p.mjs imports "@libredb/planted"'),
    ]);
  });

  test("names an undeclared require inside a function", async () => {
    const dist = distWith({ "chunk-p.js": 'function later() { return require("@libredb/planted"); }\n' });

    expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual([
      expect.stringContaining('dist/chunk-p.js imports "@libredb/planted"'),
    ]);
  });

  test("names an undeclared re-export in a declaration file", async () => {
    const dist = distWith({ "providers.d.ts": 'export { x } from "@libredb/planted";\n' });

    expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual([
      expect.stringContaining('dist/providers.d.ts imports "@libredb/planted"'),
    ]);
  });

  test("names a file with a computed import() as one it cannot check", async () => {
    const dist = distWith({ "chunk-q.mjs": "const name = 'x';\nawait import(name);\n" });

    expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual([
      expect.stringContaining("dist/chunk-q.mjs has 1 computed import() or require()"),
    ]);
  });

  test("passes a declared package's subpath, a peer, the Node builtins and a Bun runtime module", async () => {
    const dist = distWith({
      "a.mjs": 'import "yaml/util";\nimport "node:fs";\nimport "fs";\nconst s = () => import("node:sqlite");\n',
      "b.mjs": 'const b = () => import("bun:sqlite");\n',
      "c.d.ts": 'import type { FC } from "react";\n',
    });

    expect(await undeclaredSpecifiers(dist, manifest)).toEqual({ files: 3, failures: [] });
    expect(await undeclaredSpecifiers(distWith({ "c.d.mts": 'import type { FC } from "react";\n' }), peerOnly)).toEqual(
      {
        files: 1,
        failures: [],
      },
    );
  });

  test("fails the builtin sqlite without its node: prefix, which Node does not have", async () => {
    const dist = distWith({ "a.mjs": 'const s = () => import("sqlite");\n' });

    expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual([
      expect.stringContaining('dist/a.mjs imports "sqlite"'),
    ]);
  });

  test("a declaration's relative specifier that names no declaration file of the dist is refused, naming the file and the specifier", async () => {
    const dist = distWith({ "index.d.ts": "export * from './manifest';\n" });

    expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual([
      expect.stringContaining('dist/index.d.ts imports "./manifest", which names no declaration file of the dist'),
    ]);
  });

  test("a declaration's relative specifier in the forms the build writes passes", async () => {
    const dist = distWith({
      "index.d.ts": 'export * from "./types-abc.js";\n',
      "types-abc.d.ts": "export type A = 1;\n",
      "providers.d.mts": 'export * from "./index.mjs";\n',
      "index.d.mts": "export type B = 2;\n",
      "chunk.mjs": 'import "./not-checked-here.mjs";\n',
    });

    expect(await undeclaredSpecifiers(dist, manifest)).toEqual({ files: 5, failures: [] });
  });

  test("a declaration's .js specifier whose .d.ts is missing is refused", async () => {
    const dist = distWith({ "providers.d.ts": 'export * from "./index.js";\n', "index.d.mts": "export {};\n" });

    expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual([
      expect.stringContaining('dist/providers.d.ts imports "./index.js", which names no declaration file of the dist'),
    ]);
  });

  test("a computed import fails in every dist file, the bundled providers directory's included", async () => {
    const loader = "const load = (url) => import(url);\nmodule.exports = { load };\n";
    expect(await undeclaredSpecifiers(distWith({ "anchor.cjs": 'require("node:path");\n' }), manifest)).toEqual({
      files: 1,
      failures: [],
    });
    expect(
      (
        await undeclaredSpecifiers(
          distWith({
            "provider-loader.cjs": loader,
            "other.cjs": 'require("@libredb/planted");\nconst load = (url) => import(url);\n',
            "providers/@acme/provider-listed/1.0.0/dist/index.mjs": "export default await import(globalThis.name);\n",
          }),
          manifest,
        )
      ).failures,
    ).toEqual([
      'dist/other.cjs imports "@libredb/planted", which is not a dependencies or peerDependencies name of the packed package.json, a Node builtin or a Bun runtime module.',
      "dist/other.cjs has 1 computed import() or require() whose specifier is not a literal, so what it loads cannot be checked.",
      "dist/provider-loader.cjs has 1 computed import() or require() whose specifier is not a literal, so what it loads cannot be checked.",
      "dist/providers/@acme/provider-listed/1.0.0/dist/index.mjs has 1 computed import() or require() whose specifier is not a literal, so what it loads cannot be checked.",
    ]);
  });

  describe("the provider installer's admission program", () => {
    // dist/providers-admit.mjs (scripts/build-admit-module.mjs) imports each staged package's entry by its path, the
    // provider loader's import(pathToFileURL(entry).href), which esbuild may rename with a numeric suffix.
    const loaderImport = "export const load = (entry) => import(pathToFileURL2(entry).href);\n";

    test("passes with its one computed import, the provider loader's import of an entry's file URL", async () => {
      const dist = distWith({ "providers-admit.mjs": `import "node:url";\n${loaderImport}` });

      expect(await undeclaredSpecifiers(dist, manifest)).toEqual({ files: 1, failures: [] });
      expect(
        await undeclaredSpecifiers(
          distWith({ "providers-admit.mjs": loaderImport.replace("pathToFileURL2", "pathToFileURL") }),
          manifest,
        ),
      ).toEqual({ files: 1, failures: [] });
    });

    test("fails by name with any other count of computed imports", async () => {
      const two = distWith({
        "providers-admit.mjs": `${loaderImport}export const again = (entry) => import(entry);\n`,
      });
      const none = distWith({ "providers-admit.mjs": 'export const load = () => import("node:fs");\n' });

      expect((await undeclaredSpecifiers(two, manifest)).failures).toEqual([
        "dist/providers-admit.mjs has 2 computed import() or require(), and the provider installer's admission program (scripts/build-admit-module.mjs) holds exactly 1, the provider loader's import(pathToFileURL(entry).href) of a staged package's entry.",
      ]);
      expect((await undeclaredSpecifiers(none, manifest)).failures).toEqual([
        "dist/providers-admit.mjs has 0 computed import() or require(), and the provider installer's admission program (scripts/build-admit-module.mjs) holds exactly 1, the provider loader's import(pathToFileURL(entry).href) of a staged package's entry.",
      ]);
    });

    test("fails by name when its one computed import loads anything but an entry's file URL", async () => {
      const dist = distWith({ "providers-admit.mjs": "export const load = (name) => import(name);\n" });

      expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual([
        "dist/providers-admit.mjs's computed import() or require() loads name, and the provider installer's admission program (scripts/build-admit-module.mjs) loads only pathToFileURL(entry).href, the provider loader's import of a staged package's entry.",
      ]);
    });

    test("the same computed import fails in any other file, the installer's and a nested providers-admit.mjs included", async () => {
      const dist = distWith({
        "providers-install.mjs": loaderImport,
        "other.mjs": loaderImport,
        "bin/providers-admit.mjs": loaderImport,
        "providers/@acme/provider-listed/1.0.0/providers-admit.mjs": loaderImport,
      });

      expect((await undeclaredSpecifiers(dist, manifest)).failures).toEqual(
        [
          "bin/providers-admit.mjs",
          "other.mjs",
          "providers-install.mjs",
          "providers/@acme/provider-listed/1.0.0/providers-admit.mjs",
        ].map(
          (file) =>
            `dist/${file} has 1 computed import() or require() whose specifier is not a literal, so what it loads cannot be checked.`,
        ),
      );
    });
  });

  test("scans a file in a subdirectory and reads no source map or stylesheet", async () => {
    const dist = distWith({
      "deep/chunk.js": 'require("undeclared-deep");\n',
      "chunk.mjs.map": '{"sourcesContent":["import \\"undeclared-map\\";"]}',
      "styles.css": '@import "undeclared-css";\n',
    });

    expect(await undeclaredSpecifiers(dist, manifest)).toEqual({
      files: 1,
      failures: [expect.stringContaining('dist/deep/chunk.js imports "undeclared-deep"')],
    });
  });
});

describe("isolation of the temporary root", () => {
  test("ancestorNodeModules returns the nearest ancestor holding node_modules, asking once per ancestor", () => {
    const top = path.parse(process.cwd()).root;
    const dir = path.join(top, "a", "b", "c");
    const asked: string[] = [];

    const found = ancestorNodeModules(dir, (candidate: string) => {
      asked.push(candidate);
      return candidate === path.join(top, "a", "node_modules");
    });

    expect(found).toBe(path.join(top, "a"));
    expect(asked).toEqual([path.join(top, "a", "b", "node_modules"), path.join(top, "a", "node_modules")]);
  });

  test("ancestorNodeModules returns null after asking every ancestor up to the root", () => {
    const top = path.parse(process.cwd()).root;
    const dir = path.join(top, "a", "b");
    const asked: string[] = [];

    expect(
      ancestorNodeModules(dir, (candidate: string) => {
        asked.push(candidate);
        return false;
      }),
    ).toBeNull();
    expect(asked).toEqual([path.join(top, "a", "node_modules"), path.join(top, "node_modules")]);
  });

  test("linkDeclaredDependencies links a scoped name, and a name that is both a dependency and a peer once", () => {
    const repository = write(scratch("lib-load-repo-"), {
      "node_modules/@scope/driver/package.json": '{"name":"@scope/driver"}',
      "node_modules/react/package.json": '{"name":"react"}',
    });
    const target = path.join(scratch("lib-load-target-"), "node_modules");

    const linked = linkDeclaredDependencies(
      { dependencies: { "@scope/driver": "1.0.0", react: "19.0.0" }, peerDependencies: { react: "19.0.0" } },
      path.join(repository, "node_modules"),
      target,
    );

    expect(linked).toEqual(["@scope/driver", "react"]);
    expect(readFileSync(path.join(target, "@scope", "driver", "package.json"), "utf8")).toBe(
      '{"name":"@scope/driver"}',
    );
    expect(readFileSync(path.join(target, "react", "package.json"), "utf8")).toBe('{"name":"react"}');
  });

  test("linkDeclaredDependencies refuses a declared name the repository has not installed, by name", () => {
    const repository = write(scratch("lib-load-repo-"), { "node_modules/.keep": "" });
    const target = path.join(scratch("lib-load-target-"), "node_modules");

    expect(() =>
      linkDeclaredDependencies(
        { dependencies: { "missing-driver": "1.0.0" } },
        path.join(repository, "node_modules"),
        target,
      ),
    ).toThrow('"missing-driver" is declared by the packed package.json but is not installed');
  });

  test("childEnvironment drops NODE_PATH and NODE_OPTIONS and points HOME and USERPROFILE at the empty home", () => {
    const home = path.join(path.parse(process.cwd()).root, "empty-home");

    expect(
      childEnvironment(
        { PATH: "/bin", NODE_PATH: "/elsewhere", NODE_OPTIONS: "--require x", HOME: "/home/user" },
        home,
      ),
    ).toEqual({ PATH: "/bin", HOME: home, USERPROFILE: home });
  });
});

/** A consumer-shaped install: `<root>/node_modules/planted-lib/dist/...`, with `yaml` linked as declared. */
function plantedInstall(files: Record<string, string>): {
  packageDir: string;
  env: Record<string, string | undefined>;
} {
  const root = scratch("lib-load-install-");
  expect(ancestorNodeModules(root, existsSync)).toBeNull();
  const packageDir = path.join(root, "node_modules", "planted-lib");
  write(packageDir, { "package.json": '{"name":"planted-lib","version":"0.0.0"}', ...files });
  linkDeclaredDependencies(
    { dependencies: { yaml: "*" } },
    path.join(REPOSITORY_ROOT, "node_modules"),
    path.join(root, "node_modules"),
  );
  mkdirSync(path.join(root, "home"));
  return { packageDir, env: childEnvironment(process.env, path.join(root, "home")) };
}

describe("loadFailures", () => {
  test("loads a clean dist, ESM and CJS, a static chunk, a dynamic chunk and a declared dependency", () => {
    const { packageDir, env } = plantedInstall({
      "dist/index.mjs":
        'import "./chunk-a.mjs";\nimport { parse } from "yaml";\nexport const later = () => import("./chunk-d.mjs");\n',
      "dist/chunk-a.mjs": "export const a = 1;\n",
      "dist/chunk-d.mjs": "export const d = 1;\n",
      "dist/index.js": 'require("./chunk-a.js");\nrequire("yaml");\n',
      "dist/chunk-a.js": "exports.a = 1;\n",
    });

    expect(loadFailures(packageDir, ["index.mjs", "index.js"], { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      modules: 5,
      failures: [],
    });
  });

  test("names an ESM chunk importing a package the repository has installed but the package does not declare", () => {
    expect(existsSync(path.join(REPOSITORY_ROOT, "node_modules", "acorn"))).toBe(true);
    const { packageDir, env } = plantedInstall({
      "dist/index.mjs": 'import "./chunk-u.mjs";\n',
      "dist/chunk-u.mjs": 'import "acorn";\n',
    });

    const { failures } = loadFailures(packageDir, ["index.mjs"], { env, timeoutMs: CHILD_TIMEOUT_MS });

    expect(failures).toContainEqual(expect.stringMatching(/^dist\/chunk-u\.mjs \(esm\): ERR_MODULE_NOT_FOUND: /));
  });

  test("names a CJS chunk requiring an undeclared package", () => {
    const { packageDir, env } = plantedInstall({
      "dist/index.js": 'require("./chunk-u.js");\n',
      "dist/chunk-u.js": 'require("acorn");\n',
    });

    const { failures } = loadFailures(packageDir, ["index.js"], { env, timeoutMs: CHILD_TIMEOUT_MS });

    expect(failures).toContainEqual(expect.stringMatching(/^dist\/chunk-u\.js \(cjs\): MODULE_NOT_FOUND: /));
  });

  test("names a chunk reached only through a dynamic import that throws when it loads", () => {
    const { packageDir, env } = plantedInstall({
      "dist/index.mjs": 'export const later = () => import("./chunk-t.mjs");\n',
      "dist/chunk-t.mjs": 'throw new Error("planted top-level failure");\n',
    });

    expect(loadFailures(packageDir, ["index.mjs"], { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      modules: 2,
      failures: ["dist/chunk-t.mjs (esm): Error: planted top-level failure"],
    });
  });

  /** A chunk cycle that throws only when the entry is imported first: chunk-a reads chunk-b's `late` at top level. */
  const plantedCycle = {
    "dist/chunk-a.mjs": 'import { late } from "./chunk-b.mjs";\nexport const early = late + 1;\n',
    "dist/chunk-b.mjs":
      'import { early } from "./chunk-a.mjs";\nexport const late = 1;\nexport const both = () => early;\n',
    "dist/workspace.mjs": 'export { both } from "./chunk-b.mjs";\n',
  };
  const cycleError = "ReferenceError: Cannot access 'late' before initialization";

  test("names an entry whose chunk cycle throws when a host imports the entry, though each chunk loads first on its own", () => {
    const { packageDir, env } = plantedInstall(plantedCycle);

    expect(loadFailures(packageDir, ["workspace.mjs"], { env, timeoutMs: CHILD_TIMEOUT_MS }).failures).toContain(
      `dist/workspace.mjs (esm): ${cycleError}`,
    );
  });

  test("loads each entry in a child of its own, so an earlier entry that evaluates the cycle in its safe order hides nothing", () => {
    const { packageDir, env } = plantedInstall({
      ...plantedCycle,
      "dist/index.mjs": 'export { early } from "./chunk-a.mjs";\n',
    });

    const { failures } = loadFailures(packageDir, ["index.mjs", "workspace.mjs"], { env, timeoutMs: CHILD_TIMEOUT_MS });

    expect(failures).toContain(`dist/workspace.mjs (esm): ${cycleError}`);
    expect(failures.filter((line) => line.startsWith("dist/index.mjs "))).toEqual([]);
  });

  test("names a CommonJS entry whose chunk cycle throws when a host requires the entry, though each chunk loads first on its own", () => {
    const { packageDir, env } = plantedInstall({
      "dist/chunk-a.js": 'exports.early = require("./chunk-b.js").late.length;\n',
      "dist/chunk-b.js": 'require("./chunk-a.js");\nexports.late = "late";\n',
      "dist/workspace.js": 'module.exports = require("./chunk-b.js");\n',
    });

    expect(loadFailures(packageDir, ["workspace.js"], { env, timeoutMs: CHILD_TIMEOUT_MS }).failures).toContain(
      "dist/workspace.js (cjs): TypeError: Cannot read properties of undefined (reading 'length')",
    );
  });

  test("names a failing chunk once, though every entry reaches it", () => {
    const { packageDir, env } = plantedInstall({
      "dist/leaf.mjs": 'throw new Error("planted leaf");\n',
      "dist/index.mjs": 'import "./leaf.mjs";\n',
      "dist/workspace.mjs": 'import "./leaf.mjs";\n',
      "dist/providers.mjs": 'import "./leaf.mjs";\n',
    });

    const { failures } = loadFailures(packageDir, ["index.mjs", "workspace.mjs", "providers.mjs"], {
      env,
      timeoutMs: CHILD_TIMEOUT_MS,
    });

    expect(failures.filter((line) => line.startsWith("dist/leaf.mjs "))).toEqual([
      "dist/leaf.mjs (esm): Error: planted leaf",
    ]);
    expect(failures).toHaveLength(4);
  });

  test("counts module loads summed over the entries, so a chunk two entries share counts once for each", () => {
    const { packageDir, env } = plantedInstall({
      "dist/chunk-s.mjs": "export const shared = 1;\n",
      "dist/index.mjs": 'export { shared } from "./chunk-s.mjs";\n',
      "dist/workspace.mjs": 'export { shared } from "./chunk-s.mjs";\n',
    });

    expect(loadFailures(packageDir, ["index.mjs", "workspace.mjs"], { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      modules: 4,
      failures: [],
    });
  });

  test("names a load whose child exits 1 after its summary with no failing module, as a CJS top-level unhandled rejection does", () => {
    const { packageDir, env } = plantedInstall({
      "dist/index.js": 'Promise.reject(new Error("planted rejection at load"));\n',
    });

    expect(loadFailures(packageDir, ["index.js"], { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      modules: 0,
      failures: [
        expect.stringMatching(
          /^the load child of index\.js exited 1: checked 1 modules\n[\s\S]*planted rejection at load/,
        ),
      ],
    });
  });

  test(
    "names the entry whose load does not finish within its timeout",
    () => {
      const { packageDir, env } = plantedInstall({
        "dist/index.mjs": "export const ready = 1;\n",
        "dist/workspace.mjs": "while (true) {}\n",
      });

      expect(loadFailures(packageDir, ["index.mjs", "workspace.mjs"], { env, timeoutMs: 3_000 })).toEqual({
        modules: 1,
        failures: [
          "the load of workspace.mjs did not finish within 3 s: a module's top-level code hangs or keeps the process open.",
        ],
      });
    },
    platformTimeoutMs(40_000),
  );

  test(
    "stops at the first entry that times out, so a hanging chunk the entries share costs one timeout, not one per entry",
    () => {
      const { packageDir, env } = plantedInstall({
        "dist/chunk-h.mjs": "while (true) {}\n",
        "dist/index.mjs": 'import "./chunk-h.mjs";\n',
        "dist/workspace.mjs": 'import "./chunk-h.mjs";\n',
      });

      expect(loadFailures(packageDir, ["index.mjs", "workspace.mjs"], { env, timeoutMs: 3_000 })).toEqual({
        modules: 0,
        failures: [
          "the load of index.mjs did not finish within 3 s: a module's top-level code hangs or keeps the process open. The entries after it are not loaded: workspace.mjs.",
        ],
      });
    },
    platformTimeoutMs(40_000),
  );

  test("the load script refuses any argument count but two with its usage line", () => {
    const run = spawnSync("node", [LOAD_LIB_CLOSURE_SCRIPT, "dist", "index.mjs", "extra.mjs"], {
      encoding: "utf8",
      timeout: CHILD_TIMEOUT_MS,
    });

    assertOwnExit(run, "load-lib-closure.mjs");
    expect(run.status).toBe(2);
    expect(run.stderr).toBe("Usage: node scripts/load-lib-closure.mjs <distDir> <entry>\n");
  });
});

describe("publishedLoad", () => {
  const manifest = {
    name: "planted-lib",
    exports: {
      ".": { import: "./dist/index.mjs", require: "./dist/index.js" },
      "./providers": { import: "./dist/providers.mjs" },
      "./workspace": { import: "./dist/workspace.mjs", require: "./dist/workspace.js" },
    },
  };

  test("loads every entry the exports map publishes and names a failing module of a third entry, neither index nor providers", () => {
    const { packageDir, env } = plantedInstall({
      "dist/index.mjs": 'import { parse } from "yaml";\nexport const p = parse;\n',
      "dist/index.js": 'require("yaml");\n',
      "dist/providers.mjs": "export const providers = [];\n",
      "dist/workspace.mjs": 'import { useRouter } from "next/navigation";\nexport const r = useRouter;\n',
      "dist/workspace.js": "exports.w = 1;\n",
    });

    expect(publishedLoad(packageDir, manifest, { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      refused: false,
      entries: ["index.mjs", "index.js", "providers.mjs", "workspace.mjs", "workspace.js"],
      modules: 5,
      failures: [
        expect.stringMatching(
          /^dist\/workspace\.mjs \(esm\): ERR_MODULE_NOT_FOUND: Cannot find package 'next' imported from .*[\\/]planted-lib[\\/]dist[\\/]workspace\.mjs$/,
        ),
      ],
    });
  });

  test("names each published entry missing from the packed package and loads nothing", () => {
    const { packageDir, env } = plantedInstall({ "dist/index.mjs": "export {};\n" });

    expect(publishedLoad(packageDir, manifest, { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      refused: true,
      entries: [],
      modules: 0,
      failures: ["index.js", "providers.mjs", "workspace.mjs", "workspace.js"].map(
        (entry) => `dist/${entry} is not in the packed package, so its closure cannot load.`,
      ),
    });
  });

  test("returns the exports map's refusal as its failure and loads nothing, not even the entries the map publishes validly", () => {
    const { packageDir, env } = plantedInstall({ "dist/index.mjs": "export {};\n" });
    const mixed = { name: "planted-lib", exports: { ".": "./dist/index.mjs", "./cli": "./dist/../bin/cli.js" } };

    expect(publishedLoad(packageDir, mixed, { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      refused: true,
      entries: [],
      modules: 0,
      failures: [
        'the exports map publishes "./dist/../bin/cli.js", which holds a .. segment, which Node refuses in a package target, so its load cannot be checked.',
      ],
    });
  });
});

describe("the packed library's admission and opens", () => {
  /** A bundled package of a planted lock: its name, version, digest, engines and entry. */
  const LISTED = {
    name: "@acme/provider-listed",
    version: "1.0.0",
    digest: `sha256:${"a".repeat(64)}`,
    engines: ["acmelisted"],
  };
  const LISTED_ENTRY = "./providers/@acme/provider-listed/1.0.0/dist/index.mjs";

  /** A planted connection error, not-sent, as the library answers a package's own failed open. */
  const CONNECTION_ERROR =
    'Object.assign(new Error("planted refused connect"), { name: "ConnectionError", code: "CONNECTION_ERROR", outcome: "not-sent" })';

  /** A planted configuration error, not-sent, as the library answers the open check's refusal or a package's own. */
  const CONFIG_ERROR =
    'Object.assign(new Error("planted"), { name: "DatabaseConfigError", code: "CONFIG_ERROR", outcome: "not-sent" })';

  /** The planted open's answer: a connect rejecting not-sent with an error the planted library records as its own. */
  const REFUSED_CONNECT = `recorded(${CONNECTION_ERROR})`;

  /**
   * The text of a planted providers entry in `format`: `admitBundledProviders` imports the bundled entry by its literal
   * path and answers `summary`, `createDatabaseProvider` answers a provider whose `connect` runs `connect`, and, unless
   * `reader` is false, `isProviderPackageOpenFailure` answers whether an error is one `connect` passed through the
   * planted `recorded`, the stand-in of the library's record of a package's own failed open.
   */
  function providersEntry(
    format: "esm" | "cjs",
    summary: string,
    connect: string,
    extra = "",
    { reader = true }: { reader?: boolean } = {},
  ): string {
    const body = [
      `const load = () => import(${JSON.stringify(LISTED_ENTRY)});`,
      "const packageOpenFailures = new WeakSet();",
      "const recorded = (error) => { packageOpenFailures.add(error); return error; };",
      "const isProviderPackageOpenFailure = (error) => packageOpenFailures.has(error);",
      `const admitBundledProviders = async () => { await load(); return ${summary}; };`,
      `const createDatabaseProvider = async (connection) => ({ type: connection.type, connect: async () => { ${connect} } });`,
      extra,
    ].join("\n");
    const names = [
      "admitBundledProviders",
      "createDatabaseProvider",
      ...(reader ? ["isProviderPackageOpenFailure"] : []),
    ];
    return format === "esm"
      ? `${body}\nexport { ${names.join(", ")} };\n`
      : `${body}\n${names.map((name) => `exports.${name} = ${name};`).join("\n")}\n`;
  }

  /** The failure sentence of an open the library answered as Studio's, by the step that ran it. */
  function answeredAsStudios(label: string, name: string, code: string): string {
    return `${label} opened the engine acmelisted, and its open answered ${name} (${code}, not-sent) at connect, which the library answered as Studio's, not the package's own not-sent refusal of a refused connect.`;
  }

  /** The label of the admission of the planted library's `format`. */
  const admissionLabel = (format: string) =>
    `the ${format} admission of the packed library (dist/providers.${format === "esm" ? "mjs" : "js"})`;

  /**
   * A consumer-shaped install of a planted library whose lock names `entries` and whose providers entries are `files`;
   * the listed package's manifest grants its engine a local file exactly when `opensLocalFile` is true, states
   * `fieldRules` as its engine's connection field rules and `hostEndpoint` as its host endpoint, each where given and
   * left out where not, as a manifest leaves out an engine's field rules where it checks no field (#3252), and `fields`
   * as the fields its connection takes, which hold no port where the host is an endpoint.
   */
  function plantedLibrary(
    entries: readonly (typeof LISTED)[],
    files: { esm: string; cjs: string },
    opensLocalFile = false,
    fieldRules?: readonly { field: string; required?: string }[],
    hostEndpoint?: { schemes: readonly { scheme: string; defaultPort?: number }[] },
    fields: readonly string[] = hostEndpoint === undefined ? ["host", "port", "user"] : ["host", "user"],
  ): { root: string; packageDir: string; env: Record<string, string | undefined> } {
    const root = scratch("lib-load-admission-");
    expect(ancestorNodeModules(root, existsSync)).toBeNull();
    const packageDir = path.join(root, "node_modules", "planted-lib");
    write(packageDir, {
      "package.json": '{"name":"planted-lib","version":"0.0.0"}',
      "dist/providers/providers.lock.json": `${JSON.stringify({ lockVersion: 1, entries })}\n`,
      "dist/providers/@acme/provider-listed/1.0.0/libredb-provider.json": `${JSON.stringify({
        runtime: { entry: "dist/index.mjs" },
        engines: [
          {
            id: "acmelisted",
            connection: {
              fields,
              ...(fieldRules === undefined ? {} : { fieldRules }),
              ...(hostEndpoint === undefined ? {} : { hostEndpoint }),
            },
            grants: { grants: { opensLocalFile } },
          },
        ],
      })}\n`,
      "dist/providers/@acme/provider-listed/1.0.0/dist/index.mjs": "export default {};\n",
      "dist/providers.mjs": files.esm,
      "dist/providers.js": files.cjs,
    });
    mkdirSync(path.join(root, "home"));
    return { root, packageDir, env: childEnvironment(process.env, path.join(root, "home")) };
  }

  const MATCHING = JSON.stringify({ admitted: [LISTED], refused: [] });

  test("the admission step fails by name when the packed library admits other than its lock's packages, by name, version, digest or engines", () => {
    const clean = plantedLibrary([LISTED], {
      esm: `console.log("a log line the admission prints");\n${providersEntry("esm", MATCHING, `throw ${REFUSED_CONNECT};`)}`,
      cjs: providersEntry("cjs", MATCHING, `throw ${REFUSED_CONNECT};`),
    });
    expect(admissionFailures(clean.packageDir, { env: clean.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });

    const otherDigest = JSON.stringify({ admitted: [{ ...LISTED, digest: `sha256:${"b".repeat(64)}` }], refused: [] });
    const refused = JSON.stringify({
      admitted: [],
      refused: [{ name: LISTED.name, version: LISTED.version, code: "PROVIDER_RECORD_INVALID" }],
    });
    const { packageDir, env } = plantedLibrary([LISTED], {
      esm: providersEntry("esm", refused, `throw ${REFUSED_CONNECT};`),
      cjs: providersEntry("cjs", otherDigest, `throw ${REFUSED_CONNECT};`),
    });
    const expected = JSON.stringify([LISTED]);
    expect(admissionFailures(packageDir, { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: [
        `the esm admission of the packed library (dist/providers.mjs) admitted [], and the packed lock names ${expected}.`,
        `the esm admission of the packed library (dist/providers.mjs) refused ${JSON.stringify([{ name: LISTED.name, version: LISTED.version, code: "PROVIDER_RECORD_INVALID" }])}.`,
        `the cjs admission of the packed library (dist/providers.js) admitted ${JSON.stringify([{ ...LISTED, digest: `sha256:${"b".repeat(64)}` }])}, and the packed lock names ${expected}.`,
      ],
    });
  });

  test("a bundled host's admission and opens are compared with the packed lock", () => {
    const clean = plantedLibrary([LISTED], {
      esm: providersEntry("esm", MATCHING, `throw ${REFUSED_CONNECT};`),
      cjs: providersEntry("cjs", MATCHING, `throw ${REFUSED_CONNECT};`),
    });
    expect(bundledHostFailures(clean.packageDir, clean.root, { env: clean.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    // The bundled host's directory held the one file: nothing was left beside it.
    for (const [format, file] of [
      ["esm", "host.mjs"],
      ["cjs", "host.cjs"],
    ]) {
      expect(readdirSync(path.join(clean.root, "bundled-host", format as string))).toEqual([file as string]);
    }

    // A connect that resolves, an open the library refuses as unserved, and a host that needs a file beside it.
    const failing = plantedLibrary([LISTED], {
      esm: providersEntry("esm", MATCHING, "return undefined;"),
      cjs: providersEntry(
        "cjs",
        MATCHING,
        `throw Object.assign(new Error("planted"), { name: "ProviderUnavailableError", code: "PROVIDER_UNAVAILABLE", outcome: "not-sent" });`,
      ),
    });
    expect(
      bundledHostFailures(failing.packageDir, failing.root, { env: failing.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 0,
      failures: [
        "the esm bundled host of the packed library (bundled-host/esm/host.mjs) opened the engine acmelisted, and its connect() resolved on a refused port.",
        answeredAsStudios(
          "the cjs bundled host of the packed library (bundled-host/cjs/host.cjs)",
          "ProviderUnavailableError",
          "PROVIDER_UNAVAILABLE",
        ),
      ],
    });

    const besideIt =
      'const { readFileSync } = require("node:fs");\nreadFileSync(require("node:path").join(__dirname, "providers", "providers.lock.json"));\n';
    const needy = plantedLibrary([LISTED], {
      esm: providersEntry("esm", MATCHING, `throw ${REFUSED_CONNECT};`),
      cjs: `${besideIt}${providersEntry("cjs", MATCHING, `throw ${REFUSED_CONNECT};`)}`,
    });
    const { failures } = bundledHostFailures(needy.packageDir, needy.root, {
      env: needy.env,
      timeoutMs: CHILD_TIMEOUT_MS,
    });
    expect(failures).toEqual([
      expect.stringMatching(
        /^the cjs bundled host of the packed library \(bundled-host\/cjs\/host\.cjs\) exited 1: [\s\S]*ENOENT/,
      ),
    ]);
  });

  test("a bundled host leaves a package's native addon external rather than refusing to bundle it", () => {
    const planted = plantedLibrary([LISTED], {
      esm: providersEntry("esm", MATCHING, `throw ${REFUSED_CONNECT};`),
      cjs: providersEntry("cjs", MATCHING, `throw ${REFUSED_CONNECT};`),
    });
    // The package's loader requires its addon only when its driver is first used, as a napi-rs loader does.
    write(planted.packageDir, {
      "dist/providers/@acme/provider-listed/1.0.0/dist/index.mjs":
        'export const loadDriver = () => import("./binding.cjs");\nexport default {};\n',
      "dist/providers/@acme/provider-listed/1.0.0/dist/binding.cjs":
        'module.exports = require("./addon.linux-x64-gnu.node");\n',
      "dist/providers/@acme/provider-listed/1.0.0/dist/addon.linux-x64-gnu.node": "\u0000ELF",
    });
    expect(
      bundledHostFailures(planted.packageDir, planted.root, { env: planted.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 1,
      failures: [],
    });
  });

  /**
   * An engine that states a state directory writes beneath Studio's data directory on its first open, which is the
   * directory of `STORAGE_SQLITE_PATH` or of `./data/libredb-storage.db` under the working directory (src/lib/data-dir.ts).
   * The planted open writes there before it refuses its connect, so a child that kept the caller's variable, or the
   * default under the bundled host's directory, would leave the file in one of them.
   */
  test("the admission child keeps Studio's data directory in a directory of its own, so an open that writes beneath it leaves nothing beside the host and nothing in the caller's data directory", () => {
    const writesState = [
      'const fs = process.getBuiltinModule("node:fs");',
      'const path = process.getBuiltinModule("node:path");',
      'const state = path.join(path.dirname(process.env.STORAGE_SQLITE_PATH || "./data/libredb-storage.db"), "acme-state");',
      "fs.mkdirSync(state, { recursive: true });",
      'fs.writeFileSync(path.join(state, "written"), "state");',
      `throw ${REFUSED_CONNECT};`,
    ].join("\n");
    const planted = plantedLibrary([LISTED], {
      esm: providersEntry("esm", MATCHING, writesState),
      cjs: providersEntry("cjs", MATCHING, writesState),
    });
    const callerData = scratch("lib-load-caller-data-");
    const env = { ...planted.env, STORAGE_SQLITE_PATH: path.join(callerData, "libredb-storage.db") };
    expect(admissionFailures(planted.packageDir, { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    expect(bundledHostFailures(planted.packageDir, planted.root, { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    expect(readdirSync(callerData)).toEqual([]);
    // Without the caller's variable, the default under the bundled host's directory is not written either.
    const { STORAGE_SQLITE_PATH: _unset, ...unsetEnv } = env;
    expect(
      bundledHostFailures(planted.packageDir, planted.root, { env: unsetEnv, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 1,
      failures: [],
    });
  });

  test("an engine whose packed manifest grants a local file is opened on a directory, so its connect reaches the package's own refusal", () => {
    // The planted open answers the open check's refusal unless its connection names an existing directory as its
    // database, which only a package's open can refuse: no database file opens on a directory.
    const onADirectory = [
      'const fs = process.getBuiltinModule("node:fs");',
      "const database = connection.database;",
      'if (typeof database === "string" && fs.statSync(database, { throwIfNoEntry: false })?.isDirectory()) {',
      `  throw ${REFUSED_CONNECT};`,
      "}",
      `throw ${CONFIG_ERROR};`,
    ].join("\n");
    const files = {
      esm: providersEntry("esm", MATCHING, onADirectory),
      cjs: providersEntry("cjs", MATCHING, onADirectory),
    };
    const granted = plantedLibrary([LISTED], files, true);
    expect(admissionFailures(granted.packageDir, { env: granted.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    expect(
      bundledHostFailures(granted.packageDir, granted.root, { env: granted.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 1,
      failures: [],
    });

    // Without the grant the engine is opened on the refused port alone, names no database, and the open check's
    // refusal is not the package's answer.
    const ungranted = plantedLibrary([LISTED], files);
    expect(admissionFailures(ungranted.packageDir, { env: ungranted.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: ["esm", "cjs"].map((format) =>
        answeredAsStudios(admissionLabel(format), "DatabaseConfigError", "CONFIG_ERROR"),
      ),
    });
  });

  test("an engine whose packed manifest requires a field is opened with a generated value in it, so its connect reaches the package's own refusal", () => {
    // The planted open answers the open check's refusal unless its connection names a user that is not blank, and
    // names no password, which the manifest below does not require: only a package's open can then refuse it.
    const withAUser = [
      "const { user } = connection;",
      'if (typeof user === "string" && user.trim() !== "" && !("password" in connection)) {',
      `  throw ${REFUSED_CONNECT};`,
      "}",
      `throw ${CONFIG_ERROR};`,
    ].join("\n");
    const files = {
      esm: providersEntry("esm", MATCHING, withAUser),
      cjs: providersEntry("cjs", MATCHING, withAUser),
    };
    // The password's rule leaves its required sentence out, so a blank password passes it (#3252).
    const rules = [{ field: "user", required: "Username is required. Nothing was sent." }, { field: "password" }];
    const required = plantedLibrary([LISTED], files, false, rules);
    expect(admissionFailures(required.packageDir, { env: required.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    expect(
      bundledHostFailures(required.packageDir, required.root, { env: required.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 1,
      failures: [],
    });

    // Without the requirement the engine is opened with no user, and the open check's refusal is not the package's:
    // a rule that leaves its required sentence out, and an engine that leaves its field rules out, require nothing.
    for (const unrequired of [
      plantedLibrary([LISTED], files, false, [{ field: "user" }]),
      plantedLibrary([LISTED], files, false),
    ]) {
      expect(admissionFailures(unrequired.packageDir, { env: unrequired.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
        packages: 0,
        failures: ["esm", "cjs"].map((format) =>
          answeredAsStudios(admissionLabel(format), "DatabaseConfigError", "CONFIG_ERROR"),
        ),
      });
    }
  });

  test("an engine whose packed manifest states a host endpoint is opened on an endpoint URL of its first scheme, so its connect reaches the package's own refusal", () => {
    // The planted open answers the open check's refusal unless its host is an endpoint URL of the first listed scheme
    // at 127.0.0.1 with a port and the path "/", and it names no port of its own: only a package's open can refuse it.
    const onAnEndpoint = [
      "const { host } = connection;",
      'if (typeof host === "string" && /^acme\\.tcp:\\/\\/127\\.0\\.0\\.1:[0-9]+\\/$/.test(host) && !("port" in connection)) {',
      `  throw ${REFUSED_CONNECT};`,
      "}",
      'throw Object.assign(new Error("planted"), { name: "DatabaseConfigError", code: "CONFIG_ERROR", outcome: "not-sent" });',
    ].join("\n");
    const files = {
      esm: providersEntry("esm", MATCHING, onAnEndpoint),
      cjs: providersEntry("cjs", MATCHING, onAnEndpoint),
    };
    const schemes = [{ scheme: "acme.tcp", defaultPort: 4840 }, { scheme: "acme.ssl" }];
    const stated = plantedLibrary([LISTED], files, false, undefined, { schemes });
    expect(admissionFailures(stated.packageDir, { env: stated.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    expect(
      bundledHostFailures(stated.packageDir, stated.root, { env: stated.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 1,
      failures: [],
    });

    // Without the member the engine is opened on a bare host and a port, and the open check's refusal is not the
    // package's.
    const bare = plantedLibrary([LISTED], files);
    expect(admissionFailures(bare.packageDir, { env: bare.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: ["esm", "cjs"].map((format) =>
        answeredAsStudios(admissionLabel(format), "DatabaseConfigError", "CONFIG_ERROR"),
      ),
    });

    // A malformed value prints the usage and exits 2 before the entry is loaded.
    for (const value of ["acmelisted", "acmelisted:ACME", "acmelisted:acme.tcp:x", ":acme.tcp"]) {
      const run = spawnSync("node", [LOAD_LIB_ADMISSION_SCRIPT, "missing.mjs", "--host-endpoint", value], {
        encoding: "utf8",
        timeout: CHILD_TIMEOUT_MS,
      });
      assertOwnExit(run, "load-lib-admission.mjs");
      expect({ value, status: run.status, stderr: run.stderr.trim().startsWith("Usage:") }).toEqual({
        value,
        status: 2,
        stderr: true,
      });
    }
  });

  test("an engine whose packed manifest lists no port field is opened with no port, so its connect reaches the package's own refusal", () => {
    // The planted open answers the open check's refusal of a stored port, as an engine reached on one fixed port states
    // it, unless its connection names the bare host and no port.
    const withoutAPort = [
      'if (connection.host === "127.0.0.1" && !("port" in connection)) {',
      `  throw ${REFUSED_CONNECT};`,
      "}",
      `throw ${CONFIG_ERROR};`,
    ].join("\n");
    const files = {
      esm: providersEntry("esm", MATCHING, withoutAPort),
      cjs: providersEntry("cjs", MATCHING, withoutAPort),
    };
    const portless = plantedLibrary([LISTED], files, false, undefined, undefined, ["host", "user"]);
    expect(admissionFailures(portless.packageDir, { env: portless.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    expect(
      bundledHostFailures(portless.packageDir, portless.root, { env: portless.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 1,
      failures: [],
    });

    // An engine whose form has a port is still opened with one, and the open check's refusal is not the package's.
    const ported = plantedLibrary([LISTED], files);
    expect(admissionFailures(ported.packageDir, { env: ported.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: ["esm", "cjs"].map((format) =>
        answeredAsStudios(admissionLabel(format), "DatabaseConfigError", "CONFIG_ERROR"),
      ),
    });
  });

  test("an engine whose packed manifest lists no port field, and whose open the library answers as Studio's, fails the open step naming the engine, unbundled and by a bundled host", () => {
    // The planted open answers the open check's refusal, as of a blank required field, where its connection names no
    // port, and the package's own refusal where it names one.
    const refusedWithoutAPort = [
      'if (connection.host === "127.0.0.1" && !("port" in connection)) {',
      `  throw ${CONFIG_ERROR};`,
      "}",
      `throw ${REFUSED_CONNECT};`,
    ].join("\n");
    const files = {
      esm: providersEntry("esm", MATCHING, refusedWithoutAPort),
      cjs: providersEntry("cjs", MATCHING, refusedWithoutAPort),
    };
    const refused = plantedLibrary([LISTED], files, false, undefined, undefined, ["host", "user"]);
    expect(admissionFailures(refused.packageDir, { env: refused.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: ["esm", "cjs"].map((format) =>
        answeredAsStudios(admissionLabel(format), "DatabaseConfigError", "CONFIG_ERROR"),
      ),
    });
    expect(
      bundledHostFailures(refused.packageDir, refused.root, { env: refused.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 0,
      failures: ["esm/host.mjs", "cjs/host.cjs"].map((file) =>
        answeredAsStudios(
          `the ${file.slice(0, 3)} bundled host of the packed library (bundled-host/${file})`,
          "DatabaseConfigError",
          "CONFIG_ERROR",
        ),
      ),
    });
  });

  test("an engine whose packed manifest lists no host field is opened with no host, so its connect reaches the package's own refusal", () => {
    // The planted open answers the open check's refusal of a stored host, as an engine reached at one fixed address
    // states it, unless its connection names neither a host nor a port.
    const withoutAHost = [
      'if (!("host" in connection) && !("port" in connection)) {',
      `  throw ${REFUSED_CONNECT};`,
      "}",
      `throw ${CONFIG_ERROR};`,
    ].join("\n");
    const files = {
      esm: providersEntry("esm", MATCHING, withoutAHost),
      cjs: providersEntry("cjs", MATCHING, withoutAHost),
    };
    const hostless = plantedLibrary([LISTED], files, false, undefined, undefined, ["database", "password"]);
    expect(admissionFailures(hostless.packageDir, { env: hostless.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    expect(
      bundledHostFailures(hostless.packageDir, hostless.root, { env: hostless.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 1,
      failures: [],
    });

    // An engine whose form has a host is still opened with one, and the open check's refusal is not the package's.
    const hosted = plantedLibrary([LISTED], files, false, undefined, undefined, ["host"]);
    expect(admissionFailures(hosted.packageDir, { env: hosted.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: ["esm", "cjs"].map((format) =>
        answeredAsStudios(admissionLabel(format), "DatabaseConfigError", "CONFIG_ERROR"),
      ),
    });
  });

  test("an engine whose packed manifest lists no host field, and whose open the library answers as Studio's, fails the open step naming the engine, unbundled and by a bundled host", () => {
    // The planted open answers the open check's refusal, as of a blank required field, where its connection names no
    // host, and the package's own refusal where it names one.
    const refusedWithoutAHost = [
      'if (!("host" in connection) && !("port" in connection)) {',
      `  throw ${CONFIG_ERROR};`,
      "}",
      `throw ${REFUSED_CONNECT};`,
    ].join("\n");
    const files = {
      esm: providersEntry("esm", MATCHING, refusedWithoutAHost),
      cjs: providersEntry("cjs", MATCHING, refusedWithoutAHost),
    };
    const refused = plantedLibrary([LISTED], files, false, undefined, undefined, ["database", "password"]);
    expect(admissionFailures(refused.packageDir, { env: refused.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: ["esm", "cjs"].map((format) =>
        answeredAsStudios(admissionLabel(format), "DatabaseConfigError", "CONFIG_ERROR"),
      ),
    });
    expect(
      bundledHostFailures(refused.packageDir, refused.root, { env: refused.env, timeoutMs: CHILD_TIMEOUT_MS }),
    ).toEqual({
      packages: 0,
      failures: ["esm/host.mjs", "cjs/host.cjs"].map((file) =>
        answeredAsStudios(
          `the ${file.slice(0, 3)} bundled host of the packed library (bundled-host/${file})`,
          "DatabaseConfigError",
          "CONFIG_ERROR",
        ),
      ),
    });
  });

  test("an engine whose open the library records as its package's own refusal of its configuration before any dial passes the open step, unbundled and by a bundled host", () => {
    // A package that refuses a connection with no account and no pin before it dials: the library answers its
    // configuration error in the open check's class, and records it as the package's own.
    const files = {
      esm: providersEntry("esm", MATCHING, `throw recorded(${CONFIG_ERROR});`),
      cjs: providersEntry("cjs", MATCHING, `throw recorded(${CONFIG_ERROR});`),
    };
    const own = plantedLibrary([LISTED], files);
    expect(admissionFailures(own.packageDir, { env: own.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
    expect(bundledHostFailures(own.packageDir, own.root, { env: own.env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 1,
      failures: [],
    });
  });

  test("an open the library answers as Studio's fails the open step naming the engine, whatever its class: an unrecorded configuration error and an unrecorded connection error", () => {
    const { packageDir, root, env } = plantedLibrary([LISTED], {
      esm: providersEntry("esm", MATCHING, `throw ${CONFIG_ERROR};`),
      cjs: providersEntry("cjs", MATCHING, `throw ${CONNECTION_ERROR};`),
    });
    expect(admissionFailures(packageDir, { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: [
        answeredAsStudios(admissionLabel("esm"), "DatabaseConfigError", "CONFIG_ERROR"),
        answeredAsStudios(admissionLabel("cjs"), "ConnectionError", "CONNECTION_ERROR"),
      ],
    });
    expect(bundledHostFailures(packageDir, root, { env, timeoutMs: CHILD_TIMEOUT_MS })).toEqual({
      packages: 0,
      failures: [
        answeredAsStudios(
          "the esm bundled host of the packed library (bundled-host/esm/host.mjs)",
          "DatabaseConfigError",
          "CONFIG_ERROR",
        ),
        answeredAsStudios(
          "the cjs bundled host of the packed library (bundled-host/cjs/host.cjs)",
          "ConnectionError",
          "CONNECTION_ERROR",
        ),
      ],
    });
  });

  test("an entry that exports no reader of the package's own open failures fails the open step by name", () => {
    const { packageDir, env } = plantedLibrary([LISTED], {
      esm: providersEntry("esm", MATCHING, `throw ${REFUSED_CONNECT};`, "", { reader: false }),
      cjs: providersEntry("cjs", MATCHING, `throw ${REFUSED_CONNECT};`, "", { reader: false }),
    });
    const { failures } = admissionFailures(packageDir, { env, timeoutMs: CHILD_TIMEOUT_MS });
    expect(failures).toEqual(
      ["esm", "cjs"].map((format) =>
        expect.stringMatching(
          new RegExp(
            `^${admissionLabel(format).replace(/[().]/g, "\\$&")} exited 1: [\\s\\S]*exports no isProviderPackageOpenFailure function`,
          ),
        ),
      ),
    );
  });

  test("a composed providers specifier that names no lock entry's entry file, or a lock entry no specifier names, fails by name", async () => {
    const entries = [LISTED];
    const clean = plantedLibrary(entries, {
      esm: providersEntry("esm", MATCHING, ""),
      cjs: providersEntry("cjs", MATCHING, ""),
    });
    expect(await composedSpecifierFailures(path.join(clean.packageDir, "dist"))).toEqual([]);

    const misnamed = plantedLibrary(entries, {
      esm: providersEntry("esm", MATCHING, "").replace(
        LISTED_ENTRY,
        "./providers/@acme/provider-other/1.0.0/dist/index.mjs",
      ),
      cjs: "exports.admitBundledProviders = async () => ({ admitted: [], refused: [] });\n",
    });
    expect(await composedSpecifierFailures(path.join(misnamed.packageDir, "dist"))).toEqual([
      'dist/providers.mjs imports "./providers/@acme/provider-other/1.0.0/dist/index.mjs", which is the entry file of no package of the packed lock dist/providers/providers.lock.json.',
      `no .mjs file of the packed dist imports "${LISTED_ENTRY}", the entry file of @acme/provider-listed 1.0.0 of the packed lock, so the ESM library does not carry it.`,
      `no .js file of the packed dist imports "${LISTED_ENTRY}", the entry file of @acme/provider-listed 1.0.0 of the packed lock, so the CommonJS library does not carry it.`,
    ]);
  });
});

describe("the repository's lib:load wiring", () => {
  test("package.json runs the check as lib:load", () => {
    const manifest = JSON.parse(readFileSync(path.join(REPOSITORY_ROOT, "package.json"), "utf8"));

    expect(manifest.scripts["lib:load"]).toBe("node scripts/check-lib-load.mjs");
  });

  test("ci.yml runs lib:load in the build job, in the step right after lib:closure", () => {
    const workflow = parse(readFileSync(path.join(REPOSITORY_ROOT, ".github/workflows/ci.yml"), "utf8")) as {
      jobs: Record<string, { steps: { run?: string }[] }>;
    };
    const runs = workflow.jobs["lint-and-build"].steps.map((step) => step.run ?? "");
    const closure = runs.indexOf("bun run lib:closure");

    expect(closure).toBeGreaterThanOrEqual(0);
    expect(runs[closure + 1]).toBe("bun run lib:load");
  });

  test("the check refuses by name when dist/ is missing", () => {
    const root = scratch("lib-load-nodist-");

    const run = spawnSync("node", [CHECK_LIB_LOAD], { cwd: root, encoding: "utf8", timeout: CHILD_TIMEOUT_MS });

    assertOwnExit(run, "check-lib-load.mjs");
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("dist/ is missing");
  });

  testIf(
    missingUnixTool("tar"),
    "the check names each entry missing from the packed package and removes its temporary root",
    () => {
      const root = write(scratch("lib-load-noentry-"), {
        "package.json": JSON.stringify({
          name: "planted-library",
          version: "1.0.0",
          files: ["dist"],
          exports: {
            ".": { import: "./dist/index.mjs", require: "./dist/index.js" },
            "./providers": { import: "./dist/providers.mjs", require: "./dist/providers.js" },
            "./workspace": { import: "./dist/workspace.mjs", require: "./dist/workspace.js" },
          },
        }),
        "dist/index.mjs": "export {};\n",
      });
      const temporary = scratch("lib-load-tmpdir-");
      const env = { ...process.env, TMPDIR: temporary, TEMP: temporary, TMP: temporary };

      const run = spawnSync("node", [CHECK_LIB_LOAD], { cwd: root, encoding: "utf8", timeout: CHILD_TIMEOUT_MS, env });

      assertOwnExit(run, "check-lib-load.mjs");
      expect(run.status).toBe(1);
      for (const entry of ["index.js", "providers.mjs", "providers.js", "workspace.mjs", "workspace.js"]) {
        expect(run.stderr).toContain(`dist/${entry} is not in the packed package`);
      }
      expect(run.stderr).not.toContain("dist/index.mjs is not in the packed package");
      expect(readdirSync(temporary)).toEqual([]);
    },
  );

  testIf(
    missingUnixTool("tar"),
    "the check prints the exports map's refusal as a failure line and a summary, with no stack, and removes its temporary root",
    () => {
      const root = write(scratch("lib-load-noexports-"), {
        "package.json": JSON.stringify({ name: "planted-library", version: "1.0.0", files: ["dist"] }),
        "dist/index.mjs": "export {};\n",
      });
      const temporary = scratch("lib-load-tmpdir-");
      const env = { ...process.env, TMPDIR: temporary, TEMP: temporary, TMP: temporary };

      const run = spawnSync("node", [CHECK_LIB_LOAD], { cwd: root, encoding: "utf8", timeout: CHILD_TIMEOUT_MS, env });

      assertOwnExit(run, "check-lib-load.mjs");
      expect(run.status).toBe(1);
      expect(run.stderr).toBe("lib:load: the packed package.json has no exports map, so no entry can be loaded.\n");
      expect(run.stdout).toMatch(/^lib:load: 1 failures in \d+\.\d s\n$/);
      expect(readdirSync(temporary)).toEqual([]);
    },
  );

  test("tsup.config.ts bundles every .css import and nothing else by name", async () => {
    const config = (await import("../../tsup.config")).default as { noExternal?: (string | RegExp)[] };

    expect(config.noExternal?.map((entry) => (entry instanceof RegExp ? entry.source : entry))).toEqual(["\\.css$"]);
  });
});

describe("the library build's inputs", () => {
  /** One `onResolve` registration of a plugin, as esbuild's plugin interface takes it. */
  interface Registration {
    readonly filter: RegExp;
    readonly callback: (args: { path: string; importer: string; resolveDir: string; kind: string }) => unknown;
  }

  /** The answer of the first registration of `registrations` that answers `args`, or undefined when none does. */
  function resolve(registrations: readonly Registration[], args: { path: string; importer: string }): unknown {
    for (const { filter, callback } of registrations) {
      if (!filter.test(args.path)) continue;
      const answer = callback({ ...args, resolveDir: path.dirname(args.importer), kind: "dynamic-import" });
      if (answer !== undefined) return answer;
    }
    return undefined;
  }

  test("tsup.config.ts resolves the composed module to the staged file, refuses a missing one by name, and leaves only that module's providers specifiers external", async () => {
    const config = (await import("../../tsup.config")) as {
      default: { esbuildPlugins?: { name: string }[] };
      libraryBuildInputs: (staging: string) => { name: string; setup: (build: unknown) => void };
    };
    expect(config.default.esbuildPlugins?.[0]?.name).toBe("library-build-inputs");
    const registered = (staging: string): Registration[] => {
      const registrations: Registration[] = [];
      config.libraryBuildInputs(staging).setup({
        onResolve: (options: { filter: RegExp }, callback: Registration["callback"]) => {
          registrations.push({ filter: options.filter, callback });
        },
      });
      return registrations;
    };
    const staging = scratch("lib-build-inputs-");
    const composedModule = path.join(staging, "library-bundled-packages.mjs");
    const elsewhere = path.join(REPOSITORY_ROOT, "src", "lib", "provider-host", "library-admission.ts");

    // A missing staged module fails the build by name.
    const missing = resolve(registered(staging), {
      path: "@/lib/provider-host/library-bundled-packages",
      importer: elsewhere,
    }) as { errors: { text: string }[] };
    expect(missing.errors.map(({ text }) => text)).toEqual([
      `${composedModule} is missing: run \`bun scripts/library-providers.ts stage\` before tsup, as \`bun run build:lib\` does`,
    ]);

    write(staging, { "library-bundled-packages.mjs": "export const LIBRARY_BUNDLED_PACKAGES = [];\n" });
    const registrations = registered(staging);
    expect(
      resolve(registrations, { path: "@/lib/provider-host/library-bundled-packages", importer: elsewhere }),
    ).toEqual({ path: composedModule });
    // A providers specifier stays external from the composed module alone.
    const entry = "./providers/@acme/provider-listed/1.0.0/dist/index.mjs";
    expect(resolve(registrations, { path: entry, importer: composedModule })).toEqual({ path: entry, external: true });
    expect(resolve(registrations, { path: entry, importer: elsewhere })).toBeUndefined();
    // The loader and the anchor are no inputs of the library's build.
    expect(resolve(registrations, { path: "@libredb/provider-loader", importer: elsewhere })).toBeUndefined();
    expect(resolve(registrations, { path: "./library-providers-directory.cjs", importer: elsewhere })).toBeUndefined();
  });
});
