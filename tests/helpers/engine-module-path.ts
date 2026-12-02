/**
 * The module a legacy engine keeps beside its provider for one of Studio's registries (the migration DDL functions, the
 * connection string functions), found in the tree by the two placements those registries use, so a test that lists
 * the registry's modules reads them from the tree instead of from a list of engines.
 *
 * The placements, for the module named `<name>`:
 * - inside the provider's directory, `<directory>/<name>.ts`, where the provider's code is a directory;
 * - beside the provider's code, `<parent>/<type-id>-<name>.ts`, where the code is a file, and also where it is a
 *   directory whose engine kept its flat module when the provider was split (Oracle's are).
 *
 * The provider's code is the one tests/helpers/provider-layout.ts resolves. A directory that serves two type-ids
 * (tests/helpers/provider-directory-map.ts) answers its `<directory>/<name>.ts` for both, so a registry test reading
 * the two would see the module twice and fail by its path.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { DatabaseType } from "@/lib/types";
import { providerTriad } from "./provider-layout";

/**
 * The repository-relative path, joined with `/`, of `type`'s module named `name`, or null where the tree holds none.
 *
 * @throws {Error} Naming both paths, where the tree holds the module in both placements.
 */
export function engineModulePath(root: string, type: DatabaseType, name: string): string | null {
  const { code } = providerTriad(root, type);
  const inside = code.endsWith(".ts") ? null : path.join(code, `${name}.ts`);
  const beside = path.join(path.dirname(code), `${type}-${name}.ts`);
  const found = [inside, beside].filter((file): file is string => file !== null && existsSync(file));
  const relative = found.map((file) => path.relative(root, file).split(path.sep).join("/"));
  if (relative.length > 1) throw new Error(`${type} has its ${name} module in two places: ${relative.join(" and ")}`);
  return relative[0] ?? null;
}
