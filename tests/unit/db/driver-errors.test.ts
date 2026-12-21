import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../scripts/typescript-syntax.mjs";

/**
 * Each driver's error classification is its provider package's. The shared error module keeps the generic error types
 * and the generic words, and names no driver.
 */

const ROOT = join(import.meta.dir, "..", "..", "..");

describe("driver error classification", () => {
  test("the error types import no driver row, so a reader of an error class never bundles a provider", async () => {
    const file = "src/lib/db/errors.ts";
    const [source] = await parseSources([{ path: file, text: readFileSync(join(ROOT, file), "utf8") }]);
    const specifiers = source.statements
      .filter((statement) => ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement))
      .map((statement) => (statement as ts.ImportDeclaration).moduleSpecifier)
      .filter((specifier): specifier is ts.StringLiteral => specifier !== undefined && ts.isStringLiteral(specifier))
      .map((specifier) => specifier.text);
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((specifier) => /driver-errors|providers\//.test(specifier))).toEqual([]);
  });

  test.each(["src/lib/db/errors.ts"])(
    "the shared module %s names no engine, driver or driver code in a string or an identifier",
    async (file) => {
      const [source] = await parseSources([{ path: file, text: readFileSync(join(ROOT, file), "utf8") }]);
      const words =
        /oracle|mssql|tedious|mysql|maria|sqlite|postgres|\bpg\b|db2|mongo|ora-|njs-|dpi-|tns:|ecancel|login failed/i;
      const found: string[] = [];
      const visit = (node: ts.Node): void => {
        if ((ts.isStringLiteralLikeNode(node) || ts.isIdentifier(node)) && words.test(node.text)) found.push(node.text);
        if (ts.isTemplateExpression(node)) {
          for (const part of [node.head, ...node.templateSpans.map((span) => span.literal)]) {
            if (words.test(part.text)) found.push(part.text);
          }
        }
        node.forEachChild(visit);
      };
      visit(source);
      expect(found).toEqual([]);
    },
  );
});
