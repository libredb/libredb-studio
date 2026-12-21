#!/usr/bin/env bun
/**
 * The library's declarations, which `build:lib` builds after tsup: tsup writes the JavaScript with its own declaration
 * step off, since that step calls TypeScript 6's compiler API from `typescript`, which is TypeScript 7 here.
 * This step is rolldown with rolldown-plugin-dts, building declarations only, with:
 * - the entries and the externals of tsup.config.ts, and every dependency and peer dependency of package.json
 *   external with its subpaths;
 * - the plugin's `tsgo` generator, which emits each module's declaration through the asynchronous API of TypeScript 7
 *   (`typescript/async`) over the compiler options of tsconfig.lib.json as that file states them, and runs none of the
 *   content mappers a tsconfig can name;
 * - each entry written as `dist/<entry>.d.mts` and `dist/<entry>.d.ts`, the files the package.json exports map names
 *   for its import and require conditions, and a shared chunk as `<name>-<hash>` with the same extension, `<name>`
 *   being the name rolldown gives the chunk.
 * A rolldown error stops the build with its message.
 */
import path from "node:path";
import { type InputOptions, type OutputOptions, rolldown } from "rolldown";
import { dts, type Options as DtsOptions } from "rolldown-plugin-dts";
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

/**
 * The plugin's options, rolldown's input options and its two outputs, `import` for the ESM declarations and `require`
 * for the CommonJS ones.
 */
export function declarationBuild(
  config: Options,
  pkg: PackageDependencies,
): {
  readonly dts: DtsOptions;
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
  // The plugin fills defaults into the options object it is given, so it gets its own copy.
  const dtsOptions = (): DtsOptions => ({
    tsconfig: "tsconfig.lib.json",
    dtsOnly: true,
    generator: "tsgo",
    tsgo: { runExternalCode: false },
  });
  return {
    dts: dtsOptions(),
    input: {
      input: config.entry as Record<string, string>,
      external: [...dependencies.map(dependencyPattern), ...(config.external ?? [])],
      plugins: [dts(dtsOptions())],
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
  const bundle = await rolldown(input);
  try {
    // Each write builds the module graph again, and the plugin holds one TypeScript session from a build's start to its
    // end, so the two writes run one after the other.
    await bundle.write(outputs.import);
    await bundle.write(outputs.require);
  } finally {
    await bundle.close();
  }
}
