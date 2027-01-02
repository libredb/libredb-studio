/**
 * The value-import closures of the lock command (scripts/providers-lock.ts) and the key command
 * (scripts/providers-key.ts). The lock command ships to operators, so it reaches none of Studio's engine knowledge but the
 * generated list of the engine ids reserved for LibreDB's packages (`distribution/reserved-engines.json`): no
 * module of the engine catalog, no compatibility table, no type-id module, no logger, and no
 * package but acorn and Node.js built-ins, so not the SDK's manifest validator. Of the grant register it reaches the
 * reader and schema (`src/lib/grant-register/parse.ts` and its `register.schema.json`), which read a lock entry's
 * grants, and not the register's root, which carries the committed register's rows. The key command is a repository
 * command that validates a manifest with the SDK, so the SDK is its own; it reaches no engine catalog, type-id or logger
 * module either.
 *
 * Each test carries its controls: the same judge names the forbidden modules in the closure of a real module that
 * imports them, so a judge that names nothing fails.
 */
import { describe, expect, test } from "bun:test";
import { type ValueImportClosure, valueImportClosure } from "../../../helpers/value-import-closure";

/** The modules no closure of the two commands may reach, by path or path prefix. */
const FORBIDDEN_MODULES: readonly string[] = [
  "src/lib/db/engine-catalog/",
  "src/lib/db/compatibility.ts",
  "src/lib/db/type-id.ts",
  "src/lib/logger.ts",
  "src/lib/grant-register/index.ts",
  "src/lib/grant-register/register.json",
];

/** The forbidden modules `closure` reaches. */
function forbiddenModules(closure: ValueImportClosure): string[] {
  return closure.modules.filter((module) =>
    FORBIDDEN_MODULES.some((forbidden) =>
      forbidden.endsWith("/") ? module.startsWith(forbidden) : module === forbidden,
    ),
  );
}

/** The packages the lock command may import besides `node:` built-ins. */
const LOCK_COMMAND_PACKAGES: readonly string[] = ["acorn"];

/** The packages of `closure` the lock command may not import: anything but `LOCK_COMMAND_PACKAGES` and a built-in. */
function forbiddenPackages(closure: ValueImportClosure): string[] {
  return closure.packages.filter((name) => !LOCK_COMMAND_PACKAGES.includes(name) && !name.startsWith("node:"));
}

describe("the lock commands' closures", () => {
  test("the lock command reaches no engine catalog module, no type-id module, no logger and no manifest validator", () => {
    const closure = valueImportClosure("scripts/providers-lock.ts");
    expect(closure.unresolved).toEqual([]);
    expect(forbiddenModules(closure)).toEqual([]);
    expect(forbiddenPackages(closure)).toEqual([]);
    expect(closure.packages).toEqual(["acorn", "node:crypto", "node:fs", "node:path"]);
    expect(closure.modules).toContain("src/lib/grant-register/parse.ts");
    expect(closure.modules).toContain("src/lib/grant-register/register.schema.json");
    expect(closure.modules).toContain("distribution/reserved-engines.json");

    // Controls: the served client catalog imports the type-id module, Studio's held names
    // import the engine catalog's projection, and the providers directory module imports the logger.
    const servedCatalog = forbiddenModules(valueImportClosure("src/lib/catalog/served-client-catalog.ts"));
    expect(servedCatalog).toContain("src/lib/db/type-id.ts");
    const heldNames = forbiddenModules(valueImportClosure("src/lib/db/studio-held-names.ts"));
    expect(heldNames.some((module) => module.startsWith("src/lib/db/engine-catalog/"))).toBe(true);
    expect(forbiddenModules(valueImportClosure("src/lib/provider-host/providers-dir.ts"))).toContain(
      "src/lib/logger.ts",
    );
    // Control: the grant reader reads the committed register through its root.
    expect(forbiddenModules(valueImportClosure("src/lib/db/claim-grants.ts"))).toEqual(
      expect.arrayContaining(["src/lib/grant-register/index.ts", "src/lib/grant-register/register.json"]),
    );
  });

  test("the key command reaches no engine catalog module, no type-id module and no logger", () => {
    const closure = valueImportClosure("scripts/providers-key.ts");
    expect(closure.unresolved).toEqual([]);
    expect(closure.modules).toContain("scripts/providers-lock.ts");
    expect(forbiddenModules(closure)).toEqual([]);

    // Control: the key command validates a manifest with the SDK, a package the lock command's rule refuses.
    expect(forbiddenPackages(closure)).toContain("@libredb/provider-sdk/manifest");
  });
});
