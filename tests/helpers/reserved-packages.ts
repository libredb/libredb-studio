/**
 * The LibreDB packages `distribution/reserved-engines.json` lists, by their whole npm name, each with the engine ids
 * reserved for it, in the file's order: what a test takes a package of ours and an engine of it from.
 */
import reservedFile from "../../distribution/reserved-engines.json";

export const RESERVED_PACKAGES: readonly { readonly name: string; readonly engines: readonly string[] }[] =
  Object.entries(reservedFile.packages as Record<string, string[]>).map(([name, engines]) => ({
    name: `${reservedFile.prefix}${name}`,
    engines,
  }));
