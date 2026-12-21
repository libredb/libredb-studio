#!/usr/bin/env node
/**
 * Builds the provider installer's child admission (scripts/providers-admit.ts) as one Node.js ES module,
 * `dist/providers-admit.mjs`, a program the installer runs as a throwaway child, `node providers-admit.mjs --bundled
 * <directory> --operator <directory> --result <file>`: the module runs the command's `main` when it loads and exits
 * with its exit code, since a package's top level may leave a timer or a socket that would keep the child alive.
 *
 * It makes one esbuild call: the entry is esbuild's `stdin` entry, which imports `main` from the script, so the
 * script's `#!/usr/bin/env bun` line stays out of the module. It bundles every module the command reaches, `@/` imports
 * through tsconfig.json's `paths`, for `platform: "node"`, `format: "esm"` and `target: "node24"`, the package's
 * `engines.node` floor, with no minification and no source map, so the shipped text is the text read. The provider
 * loader (`@libredb/provider-loader`) is CommonJS and calls `require` for `node:` built-ins, which an ES module has no
 * binding for, so the module defines `require` with `createRequire(import.meta.url)` after its leading comment.
 *
 * Measured on 2026-12-14 (Node 24, 42 bundled packages, operator directory empty): the module is 1.9 MB, 0.8 MB of it
 * zod through the module languages' MCP statement tools, and admits the set in 0.7 s at a peak RSS of 221 MB.
 *
 * Each package it bundles must be one `ADMIT_BUNDLED_PACKAGES` names. Each but Studio's own loader carries a license
 * whose notice travels with every copy, so the module begins with a comment holding, for each bundled package, its
 * name, version and the text of its license file as installed, read at build time; the build fails naming the package's
 * directory when it holds no license file, and naming the file when its text holds the end of a comment.
 *
 * The build is checked from esbuild's metafile before anything is written: it fails, naming each, on an input from a
 * package the allowlist does not name and on an import of the module that is not a `node:` built-in, so a new
 * dependency reaching the child fails the build and never reaches an operator.
 *
 * Run: node scripts/build-admit-module.mjs (from the repository root)
 */
import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { inputPackage } from "./build-lock-module.mjs";

/** The entry of the module: the command's `main`, run with the process's arguments, its exit code the process's. */
export const ADMIT_MODULE_ENTRY =
  'import { main } from "./scripts/providers-admit.ts";\nprocess.exit(await main(process.argv.slice(2)));\n';

/**
 * The module's file name in the dist, which scripts/check-lib-load.mjs names as the one file allowed its one computed
 * import, the provider loader's import of a staged package's entry.
 */
export const ADMIT_MODULE_FILE = "providers-admit.mjs";

/** The packages the module may bundle: what boot admission reaches, reviewed with each addition. */
export const ADMIT_BUNDLED_PACKAGES = Object.freeze([
  "@libredb/provider-loader",
  "@libredb/provider-sdk",
  "ajv",
  "fast-deep-equal",
  "fast-uri",
  "json-schema-traverse",
  "nearley",
  "sql-formatter",
  "zod",
]);

/** Studio's own package, under Studio's license, which carries no notice of its own. */
const OWN_PACKAGE = "@libredb/provider-loader";

/** The lines after the leading comment that give the module a `require` for the loader's CommonJS. */
const REQUIRE_SHIM =
  'import { createRequire as createAdmitRequire } from "node:module";\nconst require = createAdmitRequire(import.meta.url);';

const REPOSITORY_ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * The leading comment of the module: each package of `packages`, in that order, by name and version, with its license
 * file's text as installed under `root`'s node_modules.
 * @param {string} root
 * @param {readonly string[]} packages
 */
export function licenseNotices(root, packages) {
  const notices = packages.map((name) => {
    const directory = path.join(root, "node_modules", ...name.split("/"));
    const file = fs.readdirSync(directory).find((entry) => /^licen[cs]e(\.(md|txt))?$/i.test(entry));
    if (file === undefined) {
      throw new Error(`${directory} holds no license file, so the child admission's module cannot carry its notice.`);
    }
    const license = path.join(directory, file);
    const text = fs.readFileSync(license, "utf8");
    if (text.includes("*/")) throw new Error(`${license} holds "*/", so it cannot be written inside a comment.`);
    const { version } = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
    return `${name} ${version}:\n\n${text.trimEnd()}\n`;
  });
  return `/*\nThis module bundles these packages, each under its license:\n\n${notices.join("\n")}*/`;
}

/**
 * Builds the module from `entry` into `outfile` and checks what it bundles and imports; throws, naming each, on an
 * input from a package the allowlist does not name or an import that is not a `node:` built-in, writing nothing then.
 * @param {{ root?: string, outfile?: string, entry?: string }} [options]
 * @returns {Promise<{ outfile: string, inputs: string[], imports: string[], packages: string[] }>} the metafile's
 *   inputs, the module's imports and the packages it bundles
 */
export async function buildAdmitModule({
  root = REPOSITORY_ROOT,
  outfile = path.join(root, "dist", ADMIT_MODULE_FILE),
  entry = ADMIT_MODULE_ENTRY,
} = {}) {
  const result = await build({
    absWorkingDir: root,
    stdin: { contents: entry, resolveDir: root, sourcefile: "admit-module-entry.ts", loader: "ts" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile,
    write: false,
    metafile: true,
    logLevel: "warning",
  });
  const inputs = Object.keys(result.metafile.inputs).sort();
  const imports = [
    ...new Set(Object.values(result.metafile.outputs).flatMap((output) => output.imports.map((item) => item.path))),
  ].sort();
  const packages = [...new Set(inputs.map(inputPackage))].filter((name) => name !== null).sort();
  const failures = [
    ...packages
      .filter((name) => !ADMIT_BUNDLED_PACKAGES.includes(name))
      .map((name) => `it bundles the package ${name}, which the child admission's allowlist does not name`),
    ...imports
      .filter((specifier) => !(specifier.startsWith("node:") && isBuiltin(specifier)))
      .map((specifier) => `it imports ${specifier}, and the child admission's module may import node: built-ins alone`),
  ];
  if (failures.length > 0)
    throw new Error(`The child admission's module ${outfile} is refused: ${failures.join("; ")}.`);
  const notices = licenseNotices(
    root,
    packages.filter((name) => name !== OWN_PACKAGE),
  );
  const [output] = result.outputFiles;
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  fs.writeFileSync(outfile, `${notices}\n${REQUIRE_SHIM}\n${output.text}`);
  return { outfile, inputs, imports, packages };
}

/**
 * Whether this file runs as the program rather than as the unit test's import, compared by real path as
 * scripts/build-lock-module.mjs does.
 * @param {string | undefined} argv1
 */
function isDirectExecution(argv1) {
  return (
    argv1 !== undefined &&
    fs.existsSync(argv1) &&
    fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
  );
}

if (isDirectExecution(process.argv[1])) {
  const built = await buildAdmitModule();
  console.log(
    `build-admit-module: wrote ${path.relative(REPOSITORY_ROOT, built.outfile)} (${built.inputs.length} inputs, ${built.packages.length} packages)`,
  );
}
