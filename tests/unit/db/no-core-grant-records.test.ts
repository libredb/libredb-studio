/**
 * The exit of milestone M3 of the provider plugins program: no module of Studio's `src/` keeps a hand-written grant
 * record or grant projection keyed by engine id. Every such record or projection core still exports is on
 * `CORE_GRANT_RECORDS` (tests/helpers/core-grant-records.ts), a closed list, each entry with the changes that remove
 * it; the list is empty since the legacy adapter's deletion took its last entry, the reader of a legacy engine's grants
 * by id.
 *
 * A record is found two ways:
 * - every entry of the engine table inventory (tests/unit/db/engine-declarations/inventory.ts) whose destination is a
 *   claim table, `REVIEW_RECORD_PHRASE`, or a granted table, `GRANTED_DESTINATION`;
 * - by name, `UNINVENTORIED_GRANT_RECORDS`, the records the inventory cannot see or classifies otherwise.
 * A detected record the list does not name fails by name, and so does an entry whose module no longer exports its name
 * or a reader file that does not exist or does not import the name.
 *
 * The list may only shrink. A new record keyed by engine id raises the isolation ratchet's `engineKeyedTypePositions`,
 * and a new list of engine ids its `coreHandwritten.linesNamingAnEngine`, both gate counters that only fall, so an
 * addition is refused there.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  CLAIM_GRANTS,
  CORE_GRANT_RECORDS,
  type GrantRecordEntry,
  type RemovedBy,
} from "../../helpers/core-grant-records";
import { ENGINE_TABLE_INVENTORY, GRANTED_DESTINATION, REVIEW_RECORD_PHRASE } from "./engine-declarations/inventory";

const ROOT = path.resolve(import.meta.dir, "../../..");

const COMPATIBILITY = "src/lib/db/compatibility.ts";

/** The grant records the engine table inventory cannot see or classifies otherwise, each with why. */
const UNINVENTORIED_GRANT_RECORDS: readonly (Pick<GrantRecordEntry, "module" | "name"> & { readonly why: string })[] =
  [];

function key(entry: { readonly module: string; readonly name: string }): string {
  return `${entry.module} ${entry.name}`;
}

/** Whether `module` exports a value declaration or a function declaration named `name`. */
function exportsName(module: string, name: string): boolean {
  const file = path.join(ROOT, module);
  if (!existsSync(file)) return false;
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(module, text, ts.ScriptTarget.Latest, true);
  const exported = (statement: ts.VariableStatement | ts.FunctionDeclaration) =>
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;
  return source.statements.some(
    (statement) =>
      (ts.isVariableStatement(statement) &&
        exported(statement) &&
        statement.declarationList.declarations.some((declaration) => declaration.name.getText(source) === name)) ||
      (ts.isFunctionDeclaration(statement) && exported(statement) && statement.name?.text === name),
  );
}

/** Every reader of `entry`, over all its removals. */
function readersOf(entry: GrantRecordEntry): readonly string[] {
  return entry.removedBy.flatMap((removal) => ("readers" in removal ? removal.readers : []));
}

/** Whether `module` imports `name` by an import declaration, a type-only one excepted. */
function importsName(module: string, name: string): boolean {
  const file = path.join(ROOT, module);
  if (!existsSync(file)) return false;
  const text = readFileSync(file, "utf8");
  const kind = module.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(module, text, ts.ScriptTarget.Latest, true, kind);
  return source.statements.some((statement) => {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly === true) return false;
    const bindings = statement.importClause?.namedBindings;
    return (
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      bindings.elements.some((element) => !element.isTypeOnly && (element.propertyName ?? element.name).text === name)
    );
  });
}

describe("the exit of M3", () => {
  test("every module of src exporting a grant record or projection keyed by engine id is on the closed list, each with the item or the browser reader and milestone that removes it", () => {
    const detected = [
      ...ENGINE_TABLE_INVENTORY.filter(
        (entry) => entry.destination.includes(REVIEW_RECORD_PHRASE) || entry.destination === GRANTED_DESTINATION,
      ),
      ...UNINVENTORIED_GRANT_RECORDS,
    ];
    const listed = new Set(CORE_GRANT_RECORDS.map(key));

    expect(detected.filter((entry) => !listed.has(key(entry))).map(key)).toEqual([]);
    expect(new Set(detected.map(key)).size).toBe(CORE_GRANT_RECORDS.length);
    expect(listed.size).toBe(CORE_GRANT_RECORDS.length);
    expect(CORE_GRANT_RECORDS.filter((entry) => !exportsName(entry.module, entry.name)).map(key)).toEqual([]);
    for (const entry of CORE_GRANT_RECORDS) {
      for (const removal of entry.removedBy) {
        if ("readers" in removal) expect(removal.readers.length).toBeGreaterThan(0);
      }
      for (const reader of readersOf(entry)) {
        expect({ entry: key(entry), reader, imports: importsName(reader, entry.name) }).toEqual({
          entry: key(entry),
          reader,
          imports: true,
        });
      }
    }
  });

  test("no grant projection is left for a browser reader", () => {
    const claimTables = ENGINE_TABLE_INVENTORY.filter((entry) => entry.destination.includes(REVIEW_RECORD_PHRASE));
    const grantedTables = ENGINE_TABLE_INVENTORY.filter((entry) => entry.destination === GRANTED_DESTINATION);
    const count = (removed: (removal: RemovedBy) => boolean) =>
      CORE_GRANT_RECORDS.filter((entry) => entry.removedBy.some(removed)).length;

    expect(claimTables).toHaveLength(0);
    expect(grantedTables).toHaveLength(0);
    expect(count((removal) => "item" in removal && removal.item === 4)).toBe(0);
    // No M7 entry is left: the browser's confirmation gate reads its engine's catalog entry, not a grant by id.
    expect(count((removal) => "milestone" in removal && removal.milestone === "M7")).toBe(0);
    // No M18 entry is left: the legacy adapter's deletion took the reader of a legacy engine's grants by id.
    expect(count((removal) => "milestone" in removal && removal.milestone === "M18")).toBe(0);
  });

  test("the list's checks fail by name on a stale entry, a module that does not export the name and a reader that does not import it", () => {
    expect(exportsName(COMPATIBILITY, "SHIPPED_DATABASE_TYPES")).toBe(true);
    expect(exportsName(COMPATIBILITY, "NOT_A_RECORD")).toBe(false);
    expect(exportsName(CLAIM_GRANTS, "grantEngineClaims")).toBe(true);
    expect(exportsName(CLAIM_GRANTS, "grantTables")).toBe(false);
    expect(exportsName("src/lib/db/absent-module.ts", "WRITE_REACH")).toBe(false);
    expect(importsName("src/lib/db/server-catalog-compose.ts", "grantEngineClaims")).toBe(true);
    expect(importsName("src/components/read-only-marker.tsx", "grantEngineClaims")).toBe(false);
    expect(importsName("src/components/absent.tsx", "grantEngineClaims")).toBe(false);
  });
});
