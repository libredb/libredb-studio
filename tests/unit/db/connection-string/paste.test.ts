/**
 * The paste leg of the connection string registry: the Paste URL box's formats over a served catalog, and the parser
 * itself, which names no engine and no scheme and imports no engine module.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { inPickerOrder } from "@/lib/catalog/engine-order";
import { pasteFormatsText } from "@/lib/connection-paste-formats";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";
import { withUrlForm } from "../../../helpers/package-catalog";
import { plantedClientCatalog } from "../../../helpers/planted-client-catalog";
import { shippedEngineIds } from "../../../helpers/shipped-engines";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const PARSER = "src/lib/connection-string-parser.ts";

async function sourceOf(path: string, text: string): Promise<ts.SourceFile> {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const [file] = await parseSources([{ path, text, kind }]);
  return file;
}

describe("the Paste URL box's formats", () => {
  test("a served engine whose paste names its package's reader names its formats, since Studio's server reads it", () => {
    // The planted engine declares a paste reader and a format of its own: the reader its package exports reads a
    // claimed text on Studio's server, so the box names the format.
    const { client } = plantedClientCatalog(["acmepaste"], [], {
      acmepaste: (engine) => {
        engine.connection.connectionString = {
          scheme: "acmepaste",
          paste: { reader: "pasteReader", formats: ["acmepaste://"], claims: ["acmepaste://"] },
        };
      },
    });
    expect(client.engines.some(({ id }) => id === "acmepaste")).toBe(true);
    expect(pasteFormatsText(client.engines).split(", ")).toContain("acmepaste://");
  });
});

describe("the Paste URL box's declared formats", () => {
  test("a served engine whose paste states a URL form names its formats, in the picker's order", () => {
    const { client } = plantedClientCatalog(["acmeurlform"], [], {
      acmeurlform: withUrlForm({
        schemes: [
          ["acmeurlform", 7443, null],
          ["acmeurlform+tls", 7443, null],
        ],
      }),
    });
    const ordered = inPickerOrder(client.engines);
    const at = ordered.findIndex(({ id }) => id === "acmeurlform");
    const before = pasteFormatsText(ordered.slice(0, at));
    const after = pasteFormatsText(ordered.slice(at + 1));

    expect(at).toBeGreaterThan(-1);
    // No bundled engine names a format since PostgreSQL's moved into its provider package (#3177), so the planted
    // engine's formats are the whole list; a bundled engine's would stand on whichever side the picker's order puts them.
    expect(`${before}${after}`).toBe("");
    expect(pasteFormatsText(client.engines)).toBe(
      [before, "acmeurlform://, acmeurlform+tls://", after].filter((part) => part !== "").join(", "),
    );
  });
});

/**
 * The type ids and schemes a source text spells as a string literal, import and export specifiers aside, and each type
 * id it spells as a name, such as a registry row read as `CONNECTION_STRING.libredb`.
 */
async function engineLiterals(path: string, text: string): Promise<string[]> {
  // Every shipped engine's id, a provider package's included: the registry's rows held them all until LibreDB, the last
  // bundled engine, moved into its provider package (#3182), and the registry holds none since.
  const ids = new Set<string>(shippedEngineIds());
  const file = await sourceOf(path, text);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const specifier =
      (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)) &&
      node.parent.moduleSpecifier === node;
    if (!specifier && (ts.isStringLiteralLikeNode(node) || ts.isTemplateLiteralToken(node))) {
      const value = node.text;
      if (ids.has(value) || /[a-z][a-z0-9+.-]*:\/\//i.test(value)) found.push(value);
    } else if (ts.isIdentifier(node) && ids.has(node.text)) {
      found.push(node.text);
    }
    node.forEachChild(visit);
  };
  file.forEachChild(visit);
  return found;
}

/**
 * The modules the parser may import from: the registry it walks, the types it names, and the SDK's calls, whose paste
 * reading is the shape a package reader's answer takes on Studio's server.
 */
const PARSER_IMPORTS: ReadonlySet<string> = new Set([
  "@libredb/provider-sdk/calls",
  "@/lib/db/connection-string",
  "@/lib/db/connection-string/types",
  "@/lib/types",
]);

/**
 * The names the parser may re-export, by module. The engine modules here hold the sentences the form shows and the
 * parser tests import from the parser; a re-export binds no local name, so it cannot steer a paste.
 */
const PARSER_REEXPORTS: Readonly<Record<string, readonly string[]>> = {
  "@/lib/db/connection-string/types": ["ParsedConnection"],
};

/** Each import or re-export in a source text outside the closed lists above, and each `import()` or `require()`. */
async function moduleFaults(path: string, text: string): Promise<string[]> {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!PARSER_IMPORTS.has(node.moduleSpecifier.text)) found.push(`import ${node.moduleSpecifier.text}`);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const allowed = PARSER_REEXPORTS[node.moduleSpecifier.text] ?? [];
      const names =
        node.exportClause && ts.isNamedExports(node.exportClause)
          ? node.exportClause.elements.map((element) => (element.propertyName ?? element.name).text)
          : ["*"];
      for (const name of names)
        if (!allowed.includes(name)) found.push(`export ${name} from ${node.moduleSpecifier.text}`);
    } else if (ts.isImportEqualsDeclaration(node)) {
      found.push(`import ${node.name.text} =`);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      found.push(`${node.expression.getText()}()`);
    }
    node.forEachChild(visit);
  };
  visit(await sourceOf(path, text));
  return found;
}

describe("the parser names no engine", () => {
  test(`${PARSER} spells no type id and no scheme as a literal, and no type id as a name`, async () => {
    expect(await engineLiterals(PARSER, readFileSync(join(ROOT, PARSER), "utf8"))).toEqual([]);
  });

  test(`${PARSER} imports only the registry and its types, and re-exports only the listed names`, async () => {
    expect(await moduleFaults(PARSER, readFileSync(join(ROOT, PARSER), "utf8"))).toEqual([]);
  });

  test("the module scan finds an engine import, an unlisted re-export, a dynamic import and a require", async () => {
    const plantedText = [
      'import { isAcmePaste } from "@/lib/db/providers/sql/acme/paste";',
      "",
      'export { parseAcmeURL } from "@/lib/db/providers/sql/acme/paste";',
      'export * from "@/lib/db/connection-string";',
      'const m = await import("@/lib/db/providers/sql/snowflake/paste");',
      'const r = require("@/lib/db/providers/sql/snowflake/paste");',
    ].join("\n");
    expect(await moduleFaults("planted.ts", plantedText)).toEqual([
      "import @/lib/db/providers/sql/acme/paste",
      "export parseAcmeURL from @/lib/db/providers/sql/acme/paste",
      "export * from @/lib/db/connection-string",
      "import()",
      "require()",
    ]);
  });

  test("the scan finds a type id, a scheme, a template scheme and a registry row read by name, and skips module specifiers", async () => {
    const planted = [
      'import { x } from "@/lib/db/providers/sql/postgres-connection-string";',
      'const a = "libredb";',
      'if (text.startsWith("rediss://")) return null;',
      "const b = `jdbc:sc://${host}`;",
      'const c = "keypair";',
      "if (CONNECTION_STRING.libredb.paste.claims(text)) return null;",
      "const { libredb } = CONNECTION_STRING;",
    ].join("\n");
    expect(await engineLiterals("planted.ts", planted)).toEqual([
      "libredb",
      "rediss://",
      "jdbc:sc://",
      "libredb",
      "libredb",
    ]);
  });
});
