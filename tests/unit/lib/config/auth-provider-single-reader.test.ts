import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";

// One module reads the sign-in mode, so no file can take a branch on a value the boot check never saw (a typo that
// falls back to local sign-in) or read it at build time. Parsed, not grepped: comments and strings that name the
// variable are not reads, and the three shapes below are.
const VARIABLE = "NEXT_PUBLIC_AUTH_PROVIDER";
const READER = "src/lib/config/auth-provider.ts";

async function readsTheMode(source: string, fileName = "probe.ts"): Promise<boolean> {
  const [found] = await readTheMode([{ source, fileName }]);
  return found;
}

/** For each of the sources, whether it reads the sign-in mode, each parsed as TSX. */
async function readTheMode(sources: readonly { source: string; fileName: string }[]): Promise<boolean[]> {
  const files = await parseSources(
    sources.map(({ source, fileName }) => ({ path: fileName, text: source, kind: ts.ScriptKind.TSX })),
  );
  return files.map(fileReadsTheMode);
}

function fileReadsTheMode(file: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(node) && node.name.text === VARIABLE) found = true;
    else if (
      ts.isElementAccessExpression(node) &&
      (ts.isStringLiteral(node.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) &&
      node.argumentExpression.text === VARIABLE
    )
      found = true;
    else if (
      ts.isBindingElement(node) &&
      node.name !== undefined &&
      (node.propertyName ?? node.name).getText(file) === VARIABLE
    )
      found = true;
    else node.forEachChild(visit);
  };
  visit(file);
  return found;
}

function sourceFiles(): string[] {
  const listed = execFileSync("git", ["ls-files", "src"], { cwd: process.cwd(), encoding: "utf8" });
  return listed.split("\n").filter((name) => /\.(ts|tsx|mts|cts)$/.test(name));
}

describe("the sign-in mode has one reader", () => {
  test("the detector finds each read shape and ignores comments and plain strings", async () => {
    expect(await readsTheMode("const a = process.env.NEXT_PUBLIC_AUTH_PROVIDER;")).toBe(true);
    expect(await readsTheMode('const a = process.env["NEXT_PUBLIC_AUTH_PROVIDER"];')).toBe(true);
    expect(await readsTheMode("const a = process.env['NEXT_PUBLIC_AUTH_PROVIDER'];")).toBe(true);
    expect(await readsTheMode("const a = process.env[`NEXT_PUBLIC_AUTH_PROVIDER`];")).toBe(true);
    expect(await readsTheMode("const { NEXT_PUBLIC_AUTH_PROVIDER } = process.env;")).toBe(true);
    expect(await readsTheMode("const { NEXT_PUBLIC_AUTH_PROVIDER: mode = 'local' } = process.env;")).toBe(true);
    expect(await readsTheMode("// process.env.NEXT_PUBLIC_AUTH_PROVIDER\n/* env.NEXT_PUBLIC_AUTH_PROVIDER */")).toBe(
      false,
    );
    expect(await readsTheMode('const message = "set NEXT_PUBLIC_AUTH_PROVIDER to oidc";')).toBe(false);
  });

  test("no file under src/ other than the mode reader reads NEXT_PUBLIC_AUTH_PROVIDER", async () => {
    // Each read shape above spells the name, so only a file whose text names the variable is parsed: parsing every
    // file under src/ outran the 5000 ms test bound on CI.
    const naming = sourceFiles()
      .filter((name) => name !== READER)
      .map((name) => ({ source: readFileSync(join(process.cwd(), name), "utf8"), fileName: name }))
      .filter(({ source }) => source.includes(VARIABLE));
    const reads = await readTheMode(naming);
    const offenders = naming.filter((_, index) => reads[index]).map(({ fileName }) => fileName);
    expect(offenders).toEqual([]);
  });

  test("the mode reader itself reads the variable", async () => {
    expect(await readsTheMode(readFileSync(join(process.cwd(), READER), "utf8"))).toBe(true);
  });
});
