/**
 * Every provider package of this repository builds its artifact with esbuild's `minify: true` and `keepNames: true`
 * (packages/README.md, "Provider packages").
 *
 * The artifact a package's build writes is the one every channel ships: the standalone payload's `providers/`, the
 * images' `/app/providers`, the library's `dist/providers` and the VS Code extension's `dist/providers`, whose VSIX
 * has a size budget (vscode-extension/scripts/check-vsix.mjs). Minified, the packages' artifacts are about 0.6 of
 * their size; `keepNames` keeps the `.name` of every class and function, so an error class and a stack frame read as
 * the source names them. This is this repository's choice for its own packages, not a rule of the provider contract:
 * a package built elsewhere is admitted minified or not.
 *
 * The rule reads each package's build modules as text, every `.mjs`, `.cjs` and `.js` module outside its `src/`,
 * `tests/` and `node_modules/`, parsed by the TypeScript compiler as JavaScript, and never imports one: core reaches a
 * package only by its name (tests/unit/package-imports.test.ts). It judges every call of esbuild's `build`,
 * `buildSync` or `context`, imported by name, renamed, or through a namespace import, and asks that the call's options
 * be an object literal stating `minify: true` and `keepNames: true`, each the `true` keyword. What the rule cannot
 * read is refused rather than passed: options that are not an object literal or that spread one, an import of esbuild
 * in any other form (a default import, a re-export, `import()` or `require()`), and a package none of whose build
 * modules calls esbuild's build. Planted packages live in a planted root under the system's temporary directory,
 * never under the repository's packages/, which the isolation ratchet reads.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  isPackageSourcePath,
  isPackageTestPath,
  providerPackageDirectories,
} from "../../scripts/workspace-packages.mjs";
import { plantedRoot, REPOSITORY_ROOT, removePlantedRoot } from "../helpers/planted-package";

/** The esbuild calls that take build options. */
const BUILD_CALLS: ReadonlySet<string> = new Set(["build", "buildSync", "context"]);

/** The options every call states, each as the `true` keyword. */
const REQUIRED_OPTIONS = ["minify", "keepNames"] as const;

const BUILD_MODULE = /\.(?:mjs|cjs|js)$/;

/** The build modules of package `directory` under `root`, as sorted repository-relative POSIX paths. */
function buildModules(root: string, directory: string): string[] {
  return readdirSync(path.join(root, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && BUILD_MODULE.test(entry.name))
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .filter((file) => !file.split("/").includes("node_modules"))
    .filter((file) => !isPackageSourcePath(file) && !isPackageTestPath(file))
    .sort();
}

/** The text of a property name the rule reads: an identifier or a string literal. */
function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
}

/** The findings of one build module, and how many esbuild build calls it makes. */
function moduleFindings(file: string, text: string): { findings: string[]; calls: number } {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const findings: string[] = [];
  /** Local name to esbuild export, for a named import; and the local names of a namespace import. */
  const named = new Map<string, string>();
  const namespaces = new Set<string>();
  const isEsbuild = (node: ts.Node | undefined): boolean =>
    node !== undefined && ts.isStringLiteralLike(node) && node.text === "esbuild";
  const unfollowable = (form: string): void => {
    findings.push(`${file} imports esbuild ${form}, which this rule cannot follow`);
  };

  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && isEsbuild(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (clause?.name !== undefined) unfollowable("by a default import");
      const bindings = clause?.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements)
          named.set(element.name.text, (element.propertyName ?? element.name).text);
      }
    } else if (ts.isExportDeclaration(statement) && isEsbuild(statement.moduleSpecifier)) {
      unfollowable("by a re-export");
    }
  }

  let calls = 0;
  const pending: ts.Node[] = [source];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    ts.forEachChild(node, (child) => {
      pending.push(child);
    });
    if (!ts.isCallExpression(node)) continue;
    const callee = node.expression;
    if (callee.kind === ts.SyntaxKind.ImportKeyword && isEsbuild(node.arguments[0])) {
      unfollowable("by import()");
      continue;
    }
    if (ts.isIdentifier(callee) && callee.text === "require" && isEsbuild(node.arguments[0])) {
      unfollowable("by require()");
      continue;
    }
    const called = ts.isIdentifier(callee)
      ? named.get(callee.text)
      : ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.expression) &&
          namespaces.has(callee.expression.text)
        ? callee.name.text
        : undefined;
    if (called === undefined || !BUILD_CALLS.has(called)) continue;
    calls += 1;
    const options = node.arguments[0];
    if (options === undefined || !ts.isObjectLiteralExpression(options)) {
      findings.push(
        `${file} calls esbuild's ${called} with options that are not an object literal, which this rule cannot read`,
      );
      continue;
    }
    if (options.properties.some(ts.isSpreadAssignment)) {
      findings.push(
        `${file} calls esbuild's ${called} with options that spread another object, which this rule cannot read`,
      );
      continue;
    }
    for (const option of REQUIRED_OPTIONS) {
      const stated = options.properties.find(
        (property): property is ts.PropertyAssignment =>
          ts.isPropertyAssignment(property) && propertyName(property.name) === option,
      );
      if (stated?.initializer.kind !== ts.SyntaxKind.TrueKeyword) {
        findings.push(`${file} calls esbuild's ${called} without ${option}: true`);
      }
    }
  }
  return { findings, calls };
}

/** Every finding of the rule over the provider packages under `root`, in package and file order. */
function providerBuildFindings(root: string): string[] {
  const findings: string[] = [];
  for (const directory of providerPackageDirectories(root)) {
    let calls = 0;
    for (const file of buildModules(root, directory)) {
      const judged = moduleFindings(file, readFileSync(path.join(root, file), "utf8"));
      findings.push(...judged.findings);
      calls += judged.calls;
    }
    if (calls === 0) {
      findings.push(`${directory} has no build module that calls esbuild's build, buildSync or context`);
    }
  }
  return findings;
}

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) removePlantedRoot(root);
});

/** A planted root holding one provider package per entry of `builds`, each a `build-steps.mjs` of that text. */
function planted(builds: Readonly<Record<string, string>>, extra: Readonly<Record<string, string>> = {}): string {
  const files: Record<string, string> = { ...extra };
  for (const [name, text] of Object.entries(builds)) {
    files[`packages/${name}/package.json`] = `${JSON.stringify({ name: `@libredb/${name}`, private: true })}\n`;
    files[`packages/${name}/build-steps.mjs`] = text;
  }
  const root = plantedRoot({ copy: [], workspaces: false, files, linkNodeModules: false });
  roots.push(root);
  return root;
}

/** A build module that calls `call` (an expression naming esbuild's build) with options `options`. */
function buildWith(options: string, imports = 'import { build } from "esbuild";', call = "build"): string {
  return `${imports}\nexport async function buildPackage() {\n  await ${call}(${options});\n}\n`;
}

const BOTH = '{ entryPoints: ["src/index.ts"], bundle: true, minify: true, keepNames: true }';

describe("provider package builds", () => {
  test("every provider package's build calls esbuild with minify and keepNames", () => {
    expect(providerPackageDirectories(REPOSITORY_ROOT).length).toBeGreaterThan(0);
    expect(providerBuildFindings(REPOSITORY_ROOT)).toEqual([]);
  });

  test("a build without minify, or with minify other than true, is refused naming the package and the file", () => {
    const root = planted({
      "provider-absent": buildWith("{ bundle: true, keepNames: true }"),
      "provider-false": buildWith("{ bundle: true, minify: false, keepNames: true }"),
      "provider-string": buildWith('{ bundle: true, minify: "true", keepNames: true }'),
      "provider-variable": buildWith(
        "{ bundle: true, minify, keepNames: true }",
        'import { build } from "esbuild";\nconst minify = true;',
      ),
      "provider-valid": buildWith(BOTH),
    });
    expect(providerBuildFindings(root)).toEqual(
      ["absent", "false", "string", "variable"].map(
        (name) => `packages/provider-${name}/build-steps.mjs calls esbuild's build without minify: true`,
      ),
    );
  });

  test("a build without keepNames, or with keepNames other than true, is refused naming the package and the file", () => {
    const root = planted({
      "provider-absent": buildWith("{ bundle: true, minify: true }"),
      "provider-false": buildWith("{ bundle: true, minify: true, keepNames: false }"),
      "provider-neither": buildWith("{ bundle: true }"),
      "provider-quoted": buildWith('{ bundle: true, "minify": true, "keepNames": true }'),
    });
    expect(providerBuildFindings(root)).toEqual([
      "packages/provider-absent/build-steps.mjs calls esbuild's build without keepNames: true",
      "packages/provider-false/build-steps.mjs calls esbuild's build without keepNames: true",
      "packages/provider-neither/build-steps.mjs calls esbuild's build without minify: true",
      "packages/provider-neither/build-steps.mjs calls esbuild's build without keepNames: true",
    ]);
  });

  test("a build whose options are not an object literal, or spread one, is refused as one the rule cannot read", () => {
    const root = planted({
      "provider-none": buildWith(""),
      "provider-spread": buildWith(
        `{ ...shared, ${BOTH.slice(2)}`,
        'import { build } from "esbuild";\nconst shared = {};',
      ),
      "provider-variable": buildWith("options", `import { build } from "esbuild";\nconst options = ${BOTH};`),
    });
    expect(providerBuildFindings(root)).toEqual([
      "packages/provider-none/build-steps.mjs calls esbuild's build with options that are not an object literal, which this rule cannot read",
      "packages/provider-spread/build-steps.mjs calls esbuild's build with options that spread another object, which this rule cannot read",
      "packages/provider-variable/build-steps.mjs calls esbuild's build with options that are not an object literal, which this rule cannot read",
    ]);
  });

  test("a build that imports esbuild in a form the rule cannot follow is refused", () => {
    const valid = buildWith(BOTH);
    const root = planted(
      {
        "provider-default": buildWith(BOTH, 'import esbuild from "esbuild";', "esbuild.build"),
        "provider-dynamic": buildWith(BOTH, 'const { build } = await import("esbuild");'),
        "provider-reexport": valid,
        "provider-required": buildWith(
          BOTH,
          'import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);\nconst { build } = require("esbuild");',
        ),
      },
      { "packages/provider-reexport/esbuild.mjs": 'export { build } from "esbuild";\n' },
    );
    expect(providerBuildFindings(root)).toEqual([
      "packages/provider-default/build-steps.mjs imports esbuild by a default import, which this rule cannot follow",
      "packages/provider-default has no build module that calls esbuild's build, buildSync or context",
      "packages/provider-dynamic/build-steps.mjs imports esbuild by import(), which this rule cannot follow",
      "packages/provider-dynamic has no build module that calls esbuild's build, buildSync or context",
      "packages/provider-reexport/esbuild.mjs imports esbuild by a re-export, which this rule cannot follow",
      "packages/provider-required/build-steps.mjs imports esbuild by require(), which this rule cannot follow",
      "packages/provider-required has no build module that calls esbuild's build, buildSync or context",
    ]);
  });

  test("a package whose build modules call esbuild's build nowhere is refused", () => {
    const root = planted(
      {
        "provider-copying": 'import { cpSync } from "node:fs";\ncpSync("src", process.argv[3], { recursive: true });\n',
        "provider-transform": 'import { transform } from "esbuild";\nawait transform("", { minify: false });\n',
        "provider-valid": buildWith(BOTH),
      },
      {
        // A build call under src/ or tests/ is the package's code or its tests, never its build.
        "packages/provider-copying/src/build.mjs": buildWith(BOTH),
        "packages/provider-copying/tests/build.mjs": buildWith(BOTH),
        "packages/provider-copying/node_modules/tool/index.js": buildWith(BOTH),
      },
    );
    expect(providerBuildFindings(root)).toEqual([
      "packages/provider-copying has no build module that calls esbuild's build, buildSync or context",
      "packages/provider-transform has no build module that calls esbuild's build, buildSync or context",
    ]);
  });

  test("a namespace import's build call and a renamed build import are judged like the named one", () => {
    const root = planted({
      "provider-context": buildWith("{ bundle: true }", 'import { context } from "esbuild";', "context"),
      "provider-namespace": buildWith(
        "{ bundle: true, minify: true }",
        'import * as esbuild from "esbuild";',
        "esbuild.build",
      ),
      "provider-renamed": buildWith(
        "{ bundle: true, keepNames: true }",
        'import { buildSync as bundle } from "esbuild";',
        "bundle",
      ),
      "provider-valid": buildWith(BOTH, 'import * as esbuild from "esbuild";', "esbuild.context"),
    });
    expect(providerBuildFindings(root)).toEqual([
      "packages/provider-context/build-steps.mjs calls esbuild's context without minify: true",
      "packages/provider-context/build-steps.mjs calls esbuild's context without keepNames: true",
      "packages/provider-namespace/build-steps.mjs calls esbuild's build without keepNames: true",
      "packages/provider-renamed/build-steps.mjs calls esbuild's buildSync without minify: true",
    ]);
  });
});
