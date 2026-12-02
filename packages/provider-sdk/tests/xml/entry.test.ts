/**
 * The xml entry, `@libredb/provider-sdk/xml`: the bounded XML reader, its walk and the text cutter, each value also
 * exported by the package root; no name it exports holds an engine id, as the isolation ratchet defines one; and its
 * files import nothing outside their own directory, so the entry loads in a browser as on a server.
 * The entry's names are read from its source text with the TypeScript parser, so its type names count beside its
 * run-time ones. The test lists a directory and reads specifiers; it compares no path, so it reaches the same step on
 * Linux, macOS and Windows.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as packageRoot from "@libredb/provider-sdk";
import * as xml from "@libredb/provider-sdk/xml";
import ts from "typescript";
import { engineIds } from "../helpers/engine-ids";

const DIRECTORY = path.join(import.meta.dir, "../../src/xml");

/** Every name the entry's export declarations list. */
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

describe("the xml entry", () => {
  test("the xml entry exports exactly its names, each value also from the package root, and names no engine", () => {
    const values = Object.keys(xml).sort();
    expect(values).toEqual(["readXml", "walkXml", "xmlTextPieces"]);
    for (const name of values) {
      expect({
        name,
        same: (packageRoot as Record<string, unknown>)[name] === (xml as Record<string, unknown>)[name],
      }).toEqual({ name, same: true });
    }

    const names = entryExports().sort();
    expect(names).toEqual([
      "XmlBounds",
      "XmlElement",
      "XmlReadResult",
      "XmlRefusal",
      "XmlVisitor",
      "XmlWalkResult",
      "readXml",
      "walkXml",
      "xmlTextPieces",
    ]);
    const ids = engineIds();
    expect(ids.size).toBeGreaterThan(40);
    expect(names.filter((name) => [...ids].some((id) => name.toLowerCase().includes(id.toLowerCase())))).toEqual([]);
  });

  test("the xml entry's files import nothing outside their own directory", () => {
    const files = readdirSync(DIRECTORY).filter((file) => file.endsWith(".ts"));
    expect(files).toContain("index.ts");
    const outside = files.flatMap((file) =>
      ts
        .preProcessFile(readFileSync(path.join(DIRECTORY, file), "utf8"), true, true)
        .importedFiles.map((reference) => reference.fileName)
        .filter((specifier) => !specifier.startsWith("./"))
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(outside).toEqual([]);
  });
});
