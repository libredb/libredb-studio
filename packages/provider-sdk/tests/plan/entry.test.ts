/**
 * The plan entry, `@libredb/provider-sdk/plan`: the plan tree a package's plan reader answers and Studio's plan view
 * draws, the text plan reader's pieces and the two formatters of a plan's amounts, each value also exported by the
 * package root; no name it exports holds an engine id, as the isolation ratchet defines one; and its files import
 * nothing but each other, so the entry loads in a browser as on a server.
 * The entry's names are read from its source text with the TypeScript parser, so its type names count beside its
 * run-time ones. The test lists a directory and reads specifiers; it compares no path, so it reaches the same step on
 * Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as packageRoot from "@libredb/provider-sdk";
import * as plan from "@libredb/provider-sdk/plan";
import ts from "typescript";
import { engineIds } from "../helpers/engine-ids";

const DIRECTORY = path.join(import.meta.dir, "../../src/plan");

/** Every name the entry's export declarations list, `*` for a declaration that lists none. */
function entryExports(): string[] {
  const file = path.join(DIRECTORY, "index.ts");
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  return source.statements.flatMap((statement) => {
    if (!ts.isExportDeclaration(statement)) return [];
    const clause = statement.exportClause;
    if (clause === undefined || !ts.isNamedExports(clause)) return ["*"];
    return clause.elements.map((element) => element.name.text);
  });
}

/** Every specifier the entry's files import or re-export, each with its file. */
function entrySpecifiers(): [string, string][] {
  const found: [string, string][] = [];
  for (const name of readdirSync(DIRECTORY)
    .filter((entry) => entry.endsWith(".ts"))
    .sort()) {
    const source = ts.createSourceFile(
      name,
      readFileSync(path.join(DIRECTORY, name), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    for (const statement of source.statements) {
      if (
        (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
        statement.moduleSpecifier !== undefined &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        found.push([name, statement.moduleSpecifier.text]);
      }
    }
  }
  return found;
}

describe("the plan entry", () => {
  test("the plan entry exports the text plan reader and the two formatters, each re-exported by the root, and names no engine", () => {
    const values = Object.keys(plan).sort();
    expect(values).toEqual([
      "PLAN_INDENT",
      "buildPlanTree",
      "formatPlanNumber",
      "formatPlanTime",
      "isPlanRecord",
      "planCellText",
      "withPlanRoot",
    ]);
    for (const name of values) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (plan as Record<string, unknown>)[name],
      }).toEqual({ name, same: true });
    }

    const names = entryExports().sort();
    expect(names).toEqual([
      "PLAN_INDENT",
      "Plan",
      "PlanCosting",
      "PlanFinding",
      "PlanInsight",
      "PlanLine",
      "PlanMode",
      "PlanNode",
      "PlanNodeDraft",
      "PlanNodeMetrics",
      "PlanNodeRole",
      "buildPlanTree",
      "formatPlanNumber",
      "formatPlanTime",
      "isPlanRecord",
      "planCellText",
      "withPlanRoot",
    ]);
    const ids = engineIds();
    expect(ids.size).toBeGreaterThan(40);
    expect(names.filter((name) => [...ids].some((id) => name.toLowerCase().includes(id.toLowerCase())))).toEqual([]);

    const outside = entrySpecifiers().filter(([, specifier]) => !/^\.\/[a-z-]+$/.test(specifier));
    expect(outside).toEqual([]);
    expect(entrySpecifiers().length).toBeGreaterThan(0);
  });
});
