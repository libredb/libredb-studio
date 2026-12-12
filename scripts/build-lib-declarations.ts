#!/usr/bin/env bun
/**
 * The library's declarations, which `build:lib` builds after tsup: tsup writes the JavaScript with its own declaration
 * step off, since that step calls the compiler API from the `typescript` package, which TypeScript 7 does not ship.
 * This step is rollup with rollup-plugin-dts, the plugin tsup's declaration step bundles, called with the options tsup
 * gave it:
 * - the entries and the externals of tsup.config.ts, and every dependency and peer dependency of package.json
 *   external with its subpaths;
 * - the compiler options of tsconfig.lib.json under the plugin's own defaults, with `preserveSymlinks` off as tsup set
 *   it;
 * - each entry written as `dist/<entry>.d.mts` and `dist/<entry>.d.ts`, the files the package.json exports map names
 *   for its import and require conditions, and a shared chunk as `<name>-<hash>` with the same extension.
 * The plugin loads the compiler API from `typescript` and, where that package has none, from `@typescript/typescript6`
 * by that name. A rollup error stops the build with its message.
 */
import path from "node:path";
import { type InputOptions, type OutputOptions, rollup } from "rollup";
import { dts } from "rollup-plugin-dts";
import type { Options } from "tsup";

/** The package.json members the declaration build reads. */
interface PackageDependencies {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/** The output directory of the library build, as tsup writes it. */
const OUT_DIR = "dist";

/** A pattern matching `name` and its subpaths, as tsup's declaration step kept a dependency external. */
const dependencyPattern = (name: string): RegExp =>
  new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|\\/|\\\\)`);

/** Rollup's input options and its two outputs, `import` for the ESM declarations and `require` for the CommonJS ones. */
export function declarationBuild(
  config: Options,
  pkg: PackageDependencies,
): {
  readonly input: InputOptions;
  readonly outputs: { readonly import: OutputOptions; readonly require: OutputOptions };
} {
  const dependencies = [
    ...new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]),
  ];
  const output = (extension: string): OutputOptions => ({
    dir: OUT_DIR,
    format: "esm",
    exports: "named",
    entryFileNames: `[name]${extension}`,
    chunkFileNames: `[name]-[hash]${extension}`,
  });
  return {
    input: {
      input: config.entry as Record<string, string>,
      external: [...dependencies.map(dependencyPattern), ...(config.external ?? [])],
      plugins: [dts({ tsconfig: "tsconfig.lib.json", compilerOptions: { preserveSymlinks: false } })],
    },
    outputs: { import: output(".d.mts"), require: output(".d.ts") },
  };
}

if (import.meta.main) {
  const root = path.join(import.meta.dir, "..");
  process.chdir(root);
  const { default: config } = await import("../tsup.config");
  if (typeof config === "function" || Array.isArray(config)) {
    throw new Error("tsup.config.ts exports no single options object");
  }
  const pkg = (await Bun.file(path.join(root, "package.json")).json()) as PackageDependencies;
  const { input, outputs } = declarationBuild(config, pkg);
  const bundle = await rollup(input);
  try {
    await Promise.all([bundle.write(outputs.import), bundle.write(outputs.require)]);
  } finally {
    await bundle.close();
  }
}
