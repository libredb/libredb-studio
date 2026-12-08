/**
 * The vocabulary of Studio's shared SQL writing functions (docs/providers/CONTRACT.md, clause S-16): total over the
 * function slots of `sqlWriting`'s facts (`sqlWritingFacts`), which the schema states, each name once per slot in the schema's `functionName` form
 * and none of them a slot's own name.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import * as packageRoot from "@libredb/provider-sdk";
import { SHARED_SQL_WRITING_FUNCTIONS } from "@libredb/provider-sdk/sql";

/** A schema member, as far as the walk below reads it. */
interface SchemaMember {
  readonly $ref?: string;
  readonly oneOf?: readonly SchemaMember[];
  readonly properties?: Readonly<Record<string, SchemaMember>>;
  readonly pattern?: string;
}

const SCHEMA = JSON.parse(
  readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"), "utf8"),
) as { $defs: Readonly<Record<string, SchemaMember>> };

/** The definition a member refers to, or the member itself. */
function resolved(member: SchemaMember): SchemaMember {
  return member.$ref === undefined ? member : (SCHEMA.$defs[member.$ref.replace("#/$defs/", "")] as SchemaMember);
}

/** Whether `member` is a function name, alone or beside null. */
function namesAFunction(member: SchemaMember): boolean {
  const branches = member.oneOf ?? [member];
  return branches.some((branch) => branch.$ref === "#/$defs/functionName");
}

/**
 * The function slots under `member`, each by its path below `sqlWriting`: a slot under `inlineEdit` or `export` by the
 * rest of its path after that member, its segments joined in camel case (`createTableKey.clause` is
 * `createTableKeyClause`).
 */
function functionSlots(member: SchemaMember, at: readonly string[] = []): string[] {
  return Object.entries(resolved(member).properties ?? {}).flatMap(([key, child]) => {
    const here = [...at, key];
    if (namesAFunction(child)) {
      const rest = here[0] === "inlineEdit" || here[0] === "export" ? here.slice(1) : here;
      return [
        rest.map((segment, index) => (index === 0 ? segment : segment[0]?.toUpperCase() + segment.slice(1))).join(""),
      ];
    }
    const next = resolved(child.oneOf?.find((branch) => branch.$ref !== undefined) ?? child);
    return next.properties === undefined ? [] : functionSlots(next, here);
  });
}

describe("the vocabulary of Studio's shared SQL writing functions", () => {
  test("SHARED_SQL_WRITING_FUNCTIONS lists every function slot of sqlWriting, each name once in the functionName form and none a slot's own name", () => {
    // The standard word names no function, so the slots are the facts' (#3253).
    const slots = functionSlots(SCHEMA.$defs.sqlWritingFacts as SchemaMember);
    // Vacuity: the walk reaches the slots under inlineEdit, export and a create table key.
    expect(slots).toContain("boundEdit");
    expect(slots).toContain("binaryLiteral");
    expect(slots).toContain("createTableKeyClause");
    expect(slots.length).toBe(9);
    expect(Object.keys(SHARED_SQL_WRITING_FUNCTIONS).sort()).toEqual([...slots].sort());

    const form = new RegExp(SCHEMA.$defs.functionName?.pattern ?? "");
    const lists = Object.values(SHARED_SQL_WRITING_FUNCTIONS) as readonly (readonly string[])[];
    expect(Object.isFrozen(SHARED_SQL_WRITING_FUNCTIONS)).toBe(true);
    for (const names of lists) {
      expect(Object.isFrozen(names)).toBe(true);
      expect(new Set(names).size).toBe(names.length);
      expect(names.filter((name) => !form.test(name))).toEqual([]);
      expect(names.filter((name) => slots.includes(name))).toEqual([]);
    }
    // The five slots Studio holds shared functions for, each list in alphabetical order; the other four list none.
    expect(SHARED_SQL_WRITING_FUNCTIONS).toEqual({
      escapeLiteral: ["literalBackslash", "literalDoubleAndBackslash", "literalStandard", "literalUnicode"],
      unescapeLiteral: ["unquoteBackslash", "unquoteDoubleAndBackslash", "unquoteStandard", "unquoteUnicode"],
      quoteIdentifier: [
        "identifierBacktickBackslash",
        "identifierBacktickDoubled",
        "identifierBracket",
        "identifierDoubleQuoted",
      ],
      placeholder: ["placeholderAtP", "placeholderColon", "placeholderDollar", "placeholderQuestion"],
      boundEdit: [],
      binaryLiteral: [
        "binaryBinaryHex",
        "binaryHexToRaw",
        "binaryPgBytea",
        "binaryStandardHex",
        "binaryTextBackslash",
        "binaryUnhex",
        "binaryZeroX",
      ],
      declareFromSample: [],
      typedLiteral: [],
      createTableKeyClause: [],
    });
    // No inherited member of a list or of the record is a name.
    expect(lists.some((names) => names.includes("toString"))).toBe(false);
    expect(Object.hasOwn(SHARED_SQL_WRITING_FUNCTIONS, "toString")).toBe(false);
  });

  test("the package root exports the vocabulary", () => {
    expect(packageRoot.SHARED_SQL_WRITING_FUNCTIONS).toBe(SHARED_SQL_WRITING_FUNCTIONS);
  });
});
