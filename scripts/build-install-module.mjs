#!/usr/bin/env node
/**
 * Builds the provider installer (scripts/providers-install.ts) as one Node.js ES module, `dist/providers-install.mjs`:
 * the module the npm launcher (bin/studio.js, `npx @libredb/studio providers install ...`) and each image's
 * `libredb-studio` wrapper (docker/libredb-studio.mjs) import and run through its exported `main`, as they run the lock
 * command's module (scripts/build-lock-module.mjs). Its child admission is `providers-admit.mjs` beside it
 * (scripts/build-admit-module.mjs), so every place that carries this module carries that one too.
 *
 * It makes one esbuild call: the entry is esbuild's `stdin` entry, which exports `USAGE`, a `main` that runs the
 * installer with the child admission beside the module and a `catalog` that runs its catalog command, so the script's
 * `#!/usr/bin/env bun` line stays out of the module. It bundles every module the installer reaches, `@/` imports
 * through tsconfig.json's `paths`, for `platform: "node"`, `format: "esm"` and `target: "node24"`, the package's
 * `engines.node` floor, with no minification and no source map, so the shipped text is the text read. The `@sigstore`
 * packages are CommonJS and call `require` for built-ins by their bare names, so a plugin resolves each bare built-in
 * name to its `node:` form, and an ES module has no `require` binding, so the module defines one with
 * `createRequire(import.meta.url)` after its leading comment.
 *
 * Each package it bundles must be one `INSTALL_BUNDLED_PACKAGES` names: acorn through the lock command, and the four
 * `@sigstore` packages the verifier runs (src/lib/provider-install/verify.ts). Each license asks that its notice travel
 * with every copy, so the module begins with a comment holding, for each, its name, version and the text of its
 * license file as installed, read at build time. A package that publishes no license file takes the text committed
 * under `VENDORED_LICENSES` as `<name>@<version>.txt` (a scope's `/` written `__`), whose first line names its source:
 * `@sigstore/verify` 4.1.5 states Apache-2.0 and publishes none, so its text is its repository's, which `@sigstore/core`
 * from the same repository publishes. A version bump finds no file and fails the build, so the text is reviewed again.
 * The build fails naming the package's directory and the vendored path when neither exists, and naming the file when
 * its text holds the end of a comment.
 *
 * The build is checked from esbuild's metafile before anything is written: it fails, naming each, on an input from a
 * package the allowlist does not name and on an import of the module that is not a `node:` built-in, so a new
 * dependency reaching the installer fails the build and never reaches an operator.
 *
 * Measured on 2026-12-14 (Node.js 24.24, real registry reads, a recorded catalog, a bundled directory holding none of
 * the set): the module is 0.6 MB, and a run's peak RSS, the installer's, with its child admission's below it, is
 * 152 MiB for 2 packages, 188 MiB for 10 and 248 MiB for the 38 of the 42 bundled pins no rule refuses (14 s); the 42
 * pins are refused before extraction, three for their native addons and one for its state directory, at 139 MiB.
 *
 * Run: node scripts/build-install-module.mjs (from the repository root; `bun run build:lib` runs it)
 */
import fs from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { inputPackage } from "./build-lock-module.mjs";

/**
 * The entry of the module: `USAGE`, a `main` whose child admission is `providers-admit.mjs` beside the module, and the
 * catalog command's `catalog`, which admits nothing. Run as a program, `node providers-install.mjs install|catalog
 * <arguments>`, it runs that command with the arguments after it and sets the exit code to its own, and any other
 * command prints the usage on stderr, exit 2: the server's boot install runs it so, as a child, never importing it
 * (src/lib/provider-install/installer-child.ts). Imported, it runs nothing.
 */
export const INSTALL_MODULE_ENTRY = [
  'import { realpathSync } from "node:fs";',
  'import { fileURLToPath } from "node:url";',
  'import { catalog as readCatalog, defaultChannel, main as install, USAGE } from "./scripts/providers-install.ts";',
  "export { USAGE };",
  "export function main(argv) {",
  '  return install(argv, fileURLToPath(new URL("./providers-admit.mjs", import.meta.url)));',
  "}",
  "export function catalog(argv) {",
  '  return readCatalog(argv, defaultChannel(fileURLToPath(new URL("./providers-admit.mjs", import.meta.url))));',
  "}",
  "const program = process.argv[1];",
  "if (program !== undefined && realpathSync(program) === realpathSync(fileURLToPath(import.meta.url))) {",
  "  const [command, ...rest] = process.argv.slice(2);",
  '  if (command === "install") process.exitCode = await main(rest);',
  '  else if (command === "catalog") process.exitCode = await catalog(rest);',
  "  else {",
  "    console.error(USAGE);",
  "    process.exitCode = 2;",
  "  }",
  "}",
  "",
].join("\n");

/** The packages the module may bundle, reviewed with each addition. */
export const INSTALL_BUNDLED_PACKAGES = Object.freeze([
  "@sigstore/bundle",
  "@sigstore/core",
  "@sigstore/protobuf-specs",
  "@sigstore/verify",
  "acorn",
]);

/** The repository directory of the license texts of packages that publish none. */
export const VENDORED_LICENSES = "scripts/third-party-licenses";

/** The lines after the leading comment that give the module a `require` for the `@sigstore` packages' CommonJS. */
const REQUIRE_SHIM =
  'import { createRequire as createInstallRequire } from "node:module";\nconst require = createInstallRequire(import.meta.url);';

const REPOSITORY_ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * Resolves a bare built-in name (`crypto`, `util`), which the `@sigstore` packages' CommonJS requires, as its `node:`
 * form, kept external: the same module, named the one way the metafile check admits.
 */
const NODE_PREFIX_PLUGIN = {
  name: "node-prefix",
  /** @param {import("esbuild").PluginBuild} pluginBuild */
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^[a-z_]+(\/[a-z_]+)?$/ }, (args) =>
      isBuiltin(args.path) ? { path: `node:${args.path}`, external: true } : undefined,
    );
  },
};

/**
 * The vendored license file of `name` at `version` under `root`.
 * @param {string} root
 * @param {string} name
 * @param {string} version
 */
export function vendoredLicenseFile(root, name, version) {
  return path.join(root, ...VENDORED_LICENSES.split("/"), `${name.replace("/", "__")}@${version}.txt`);
}

/**
 * The leading comment of the module: each package of `packages`, in that order, by name and version, with its license
 * file's text as installed under `root`'s node_modules, or its vendored text.
 * @param {string} root
 * @param {readonly string[]} packages
 */
export function installLicenseNotices(root, packages) {
  const notices = packages.map((name) => {
    const directory = path.join(root, "node_modules", ...name.split("/"));
    const { version } = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
    const file = fs.readdirSync(directory).find((entry) => /^licen[cs]e(\.(md|txt))?$/i.test(entry));
    const license = file === undefined ? vendoredLicenseFile(root, name, version) : path.join(directory, file);
    if (!fs.existsSync(license)) {
      throw new Error(
        `${directory} holds no license file, and ${license} does not exist, so the installer's module cannot carry its notice.`,
      );
    }
    const text = fs.readFileSync(license, "utf8");
    if (text.includes("*/")) throw new Error(`${license} holds "*/", so it cannot be written inside a comment.`);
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
export async function buildInstallModule({
  root = REPOSITORY_ROOT,
  outfile = path.join(root, "dist", "providers-install.mjs"),
  entry = INSTALL_MODULE_ENTRY,
} = {}) {
  const result = await build({
    absWorkingDir: root,
    stdin: { contents: entry, resolveDir: root, sourcefile: "install-module-entry.ts", loader: "ts" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile,
    write: false,
    metafile: true,
    logLevel: "warning",
    plugins: [NODE_PREFIX_PLUGIN],
    // The scripts it bundles each run their own command under `if (import.meta.main)`, which Node.js 24 sets for the
    // program it runs, so run as a program the module would run the lock command first; only the entry's own check runs.
    define: { "import.meta.main": "false" },
  });
  const inputs = Object.keys(result.metafile.inputs).sort();
  const imports = [
    ...new Set(Object.values(result.metafile.outputs).flatMap((output) => output.imports.map((item) => item.path))),
  ].sort();
  const packages = [...new Set(inputs.map(inputPackage))].filter((name) => name !== null).sort();
  const failures = [
    ...packages
      .filter((name) => !INSTALL_BUNDLED_PACKAGES.includes(name))
      .map((name) => `it bundles the package ${name}, which the installer's allowlist does not name`),
    ...imports
      .filter((specifier) => !(specifier.startsWith("node:") && isBuiltin(specifier)))
      .map((specifier) => `it imports ${specifier}, and the installer's module may import node: built-ins alone`),
  ];
  if (failures.length > 0) throw new Error(`The installer's module ${outfile} is refused: ${failures.join("; ")}.`);
  const notices = installLicenseNotices(root, packages);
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
  const built = await buildInstallModule();
  console.log(
    `build-install-module: wrote ${path.relative(REPOSITORY_ROOT, built.outfile)} (${built.inputs.length} inputs, ${built.packages.length} packages)`,
  );
}
