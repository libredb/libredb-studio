/**
 * Where the connection dialog draws a field, and what it calls it, as each engine's connection form declares it
 * (engine contract design, row 8). No engine Studio bundles draws a field behind the Advanced accordion since Oracle's
 * service name and SQL Server's instance name left with their moves into their provider packages; every field is drawn
 * in the open. The labels, placeholders and hints the
 * dialog used to choose by type id are declarations now, so neither the dialog nor `buildConnection` compares the
 * type with an engine's id: the last case parses both files and holds them to that.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { connectionFieldPlacement, engineConnectionForm } from "@/lib/db-ui-config";
import { publishedClientCatalog } from "../../helpers/planted-client-catalog";
import { shippedEngineIds } from "../../helpers/shipped-engines";

const ROOT = join(import.meta.dir, "..", "..", "..");
describe("connectionFieldPlacement", () => {
  test("a field with no declared placement is refused, not drawn in the open by default", () => {
    // LibreDB's published form, which takes no service name.
    const form = engineConnectionForm(publishedClientCatalog(), "libredb");
    expect(() => connectionFieldPlacement(form, "serviceName")).toThrow(
      `${form.label} declares no placement for serviceName`,
    );
  });
});

// The labels the dialog used to choose by type id have no legacy subject since Apache Cassandra, the last legacy engine
// whose declaration names one, moved into its provider package (backlog PP393).

describe("no comparison with an engine's id", () => {
  // Every shipped engine's id, a package engine's included: no engine is bundled since LibreDB's move.
  const TYPE_IDS = new Set(shippedEngineIds());
  const EQUALITY = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
  ]);

  /** Each `a === "<type id>"` (or `!==`, `==`, `!=`) in a source text, as written. */
  const typeIdComparisons = (file: string, text: string): string[] => {
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const found: string[] = [];
    const isTypeId = (node: ts.Expression): boolean =>
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && TYPE_IDS.has(node.text);
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        EQUALITY.has(node.operatorToken.kind) &&
        (isTypeId(node.left) || isTypeId(node.right))
      ) {
        found.push(node.getText(source));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  };

  test("the planted sample is found, so an empty answer below means something", () => {
    expect(
      typeIdComparisons("s.tsx", 'const a = <p>{type === "libredb" && "x"}</p>; const b = "libredb" !== t;'),
    ).toEqual(['type === "libredb"', '"libredb" !== t']);
    expect(typeIdComparisons("s.ts", 'const a = mode === "connectionString";')).toEqual([]);
  });

  test.each(["src/components/ConnectionModal.tsx", "src/hooks/use-connection-form.ts"])("%s", (file) => {
    expect(typeIdComparisons(file, readFileSync(join(ROOT, file), "utf8"))).toEqual([]);
  });
});
