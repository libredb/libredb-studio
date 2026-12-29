/**
 * A second copy of one of the SDK's published exports, made the way a published provider package makes its own: a
 * published package inlines the SDK code it imports, so the classes it throws are its copy's, never Studio's. The copy
 * is `Bun.build` of the export's resolved entry into one file in `outdir`, a scratch directory the caller owns,
 * imported by its file URL, so the module is loaded a second time and none of its classes is the one Studio imports.
 */
import { pathToFileURL } from "node:url";

/**
 * The module `@libredb/provider-sdk/<subpath>` inlined into one file in `outdir` and imported from there.
 *
 * @throws {Error} When the export does not inline into exactly one file, naming the build's log.
 */
export async function inlinedSdkCopy<Module>(subpath: string, outdir: string): Promise<Module> {
  const build = await Bun.build({
    entrypoints: [Bun.resolveSync(`@libredb/provider-sdk/${subpath}`, import.meta.dir)],
    target: "node",
    format: "esm",
    outdir,
  });
  if (!build.success || build.outputs.length !== 1) {
    throw new Error(
      `Bun.build could not inline the SDK's ${subpath} export into one file: ${build.logs.map(String).join("\n")}`,
    );
  }
  return (await import(pathToFileURL(build.outputs[0].path).href)) as Module;
}
