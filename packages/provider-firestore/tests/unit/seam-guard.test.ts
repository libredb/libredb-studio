/**
 * The Firestore seam guard (spec 3.1, S1, S12), ported from Studio's tests/unit/db/firestore/seam-guard.test.ts over the
 * package's src/. Every source under it, the `console/` and `google/` directories included, is parsed with the
 * TypeScript compiler, so a file a later change adds is held by the same rules without editing this test.
 *
 * 2. No file names `fetch`.
 * 3. Outside `seams.ts`, no file imports a runtime built-in (`node:` or bare), reads `process.env` or `Date.now`, or
 *    names `setTimeout` or `setInterval`. One import is admitted by name: `node:crypto` in `google/token-source.ts`,
 *    the service-account assertion's RS256 signer, which reads no clock, variable, file or timer.
 * 5. Outside `requests.ts`, which holds the closed request table, no string literal equals or starts with a write,
 *    transaction, pipeline, listen or partition verb, and none equals an HTTP method other than GET and POST.
 *
 * The legacy rules 1 and 4 left with the move: a package imports no other provider's module, which
 * tests/unit/package-imports.test.ts holds for every package, and no package module is bundled for the browser.
 *
 * Each rule is proven both ways: the real sources pass, a violation planted in a copy of a real file's text fails by
 * name, and a close but allowed line passes.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import ts from "typescript";
import { platformTimeoutMs } from "../helpers/platform-timeout";

const PACKAGE = join(import.meta.dir, "..", "..");
const DIR = "src";
const SEAMS = `${DIR}/seams.ts`;
const CLOSED_TABLE = `${DIR}/requests.ts`;
/** The one runtime built-in a file other than seams.ts may import, by file. */
const ADMITTED_IMPORTS: Readonly<Record<string, string>> = Object.freeze({
  [`${DIR}/google/token-source.ts`]: "node:crypto",
});
const VERBS = [
  ":commit",
  ":batchWrite",
  ":beginTransaction",
  ":rollback",
  ":executePipeline",
  ":listen",
  ":write",
  ":partitionQuery",
];
const METHODS: ReadonlySet<string> = new Set(["PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "CONNECT", "TRACE"]);
const EFFECTS = ["process.env", "Date.now", "setTimeout", "setInterval"] as const;

const read = (file: string): string => readFileSync(join(PACKAGE, file), "utf8");

/** Every module name a file loads: an import, a re-export, an import type, import() and require(). */
function specifiers(file: string, text: string): (string | undefined)[] {
  const found: (string | undefined)[] = [];
  const plain = (node: ts.Node | undefined) =>
    node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) found.push(plain(node.moduleSpecifier));
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)
      found.push(plain(node.moduleSpecifier));
    else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      found.push(ts.isLiteralTypeNode(argument) ? plain(argument.literal) : undefined);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      found.push(plain(node.arguments[0]));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

/** A `+` of string literals as the one string it builds, or undefined when any operand is not a literal. */
function joined(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return joined(node.expression);
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return undefined;
  const [left, right] = [joined(node.left), joined(node.right)];
  return left === undefined || right === undefined ? undefined : left + right;
}

/** The literal texts of a file: strings, plain templates, each part of a template, and literals joined by `+`. */
function literals(file: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      found.push(node.text);
    } else if (ts.isBinaryExpression(node)) {
      const whole = joined(node);
      if (whole !== undefined) found.push(whole);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

/** The effects a file names: `fetch`, `process.env`, `Date.now`, `setTimeout` and `setInterval`, however reached. */
function effects(file: string, text: string): Set<string> {
  const found = new Set<string>();
  const member = (node: ts.Node): string | undefined => {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isElementAccessExpression(node)) return joined(node.argumentExpression);
    return undefined;
  };
  const owner = (node: ts.Node): string | undefined => (ts.isIdentifier(node) ? node.text : member(node));
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && ["fetch", "setTimeout", "setInterval"].includes(node.text)) found.add(node.text);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = member(node);
      if (name === "fetch" || name === "setTimeout" || name === "setInterval") found.add(name);
      const of = owner(node.expression);
      if (name === "env" && of === "process") found.add("process.env");
      if (name === "now" && of === "Date") found.add("Date.now");
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  return found;
}

const builtin = (specifier: string): boolean => isBuiltin(specifier) || specifier.startsWith("bun:");

/** Every finding of rules 2, 3 and 5 for one file's text. */
function seamFindings(file: string, text: string): string[] {
  const findings: string[] = [];
  for (const specifier of specifiers(file, text)) {
    if (specifier === undefined) {
      findings.push(`seam: ${file} loads a module whose name is not a plain string`);
      continue;
    }
    if (builtin(specifier) && file !== SEAMS && ADMITTED_IMPORTS[file] !== specifier)
      findings.push(`rule 3: ${file} imports ${specifier} outside seams.ts`);
  }
  const named = effects(file, text);
  if (named.has("fetch")) findings.push(`rule 2: ${file} reaches fetch`);
  if (file !== SEAMS)
    for (const effect of EFFECTS)
      if (named.has(effect)) findings.push(`rule 3: ${file} uses ${effect} outside seams.ts`);
  if (file !== CLOSED_TABLE) {
    for (const literal of literals(file, text)) {
      if (VERBS.some((verb) => literal === verb || literal.startsWith(verb)))
        findings.push(`rule 5: ${file} holds the literal "${literal}", a verb outside the closed request table`);
      if (METHODS.has(literal))
        findings.push(`rule 5: ${file} holds the HTTP method "${literal}" outside the closed request table`);
    }
  }
  return findings;
}

const walk = (dir: string): string[] =>
  readdirSync(join(PACKAGE, dir), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(`${dir}/${entry.name}`) : entry.name.endsWith(".ts") ? [`${dir}/${entry.name}`] : [],
  );
const SOURCES = walk(DIR);

/** A planted file: a real file's text, under its own name or another file's, with one line in front. */
const plant = (as: string, from: string, line: string): string[] =>
  seamFindings(`${DIR}/${as}`, line + read(`${DIR}/${from}`));

describe("the package's src holds its seams", () => {
  // The first parse of the directory pays the parser's warm-up, so it carries its own bound.
  test(
    "every source passes rules 2, 3 and 5",
    () => {
      for (const file of [
        `${DIR}/provider.ts`,
        `${DIR}/index.ts`,
        SEAMS,
        CLOSED_TABLE,
        `${DIR}/console/lexer.ts`,
        ...Object.keys(ADMITTED_IMPORTS),
      ])
        expect(SOURCES).toContain(file);
      expect(SOURCES.flatMap((file) => seamFindings(file, read(file)))).toEqual([]);
    },
    platformTimeoutMs(40_000),
  );

  test("the detector reads real code", () => {
    // seams.ts holds the real effects, which only its own exemption admits.
    expect(seamFindings(`${DIR}/sampling.ts`, read(SEAMS)).some((finding) => finding.startsWith("rule 3:"))).toBe(true);
    // The signer's one admitted import is a finding under any other file's name.
    expect(seamFindings(`${DIR}/names.ts`, read(`${DIR}/google/token-source.ts`))).toContain(
      `rule 3: ${DIR}/names.ts imports node:crypto outside seams.ts`,
    );
    expect(literals(`${DIR}/key-scan.ts`, read(`${DIR}/key-scan.ts`))).toContain("__name__");
  });
});

describe("planted violations fail by name", () => {
  test.each([
    // rule 2
    ["key-scan.ts", "key-scan.ts", "const send = globalThis.fetch;\n", `rule 2: ${DIR}/key-scan.ts reaches fetch`],
    ["objects.ts", "objects.ts", 'const send = globalThis["fetch"];\n', `rule 2: ${DIR}/objects.ts reaches fetch`],
    ["seams.ts", "seams.ts", "const send = fetch;\n", `rule 2: ${DIR}/seams.ts reaches fetch`],
    // rule 3
    [
      "objects.ts",
      "objects.ts",
      'import { readFileSync } from "node:fs";\n',
      `rule 3: ${DIR}/objects.ts imports node:fs outside seams.ts`,
    ],
    ["provider.ts", "provider.ts", 'import os from "os";\n', `rule 3: ${DIR}/provider.ts imports os outside seams.ts`],
    [
      "google/token-source.ts",
      "google/token-source.ts",
      'import { readFileSync } from "node:fs";\n',
      `rule 3: ${DIR}/google/token-source.ts imports node:fs outside seams.ts`,
    ],
    [
      "provider.ts",
      "provider.ts",
      "const home = process.env.HOME;\n",
      `rule 3: ${DIR}/provider.ts uses process.env outside seams.ts`,
    ],
    [
      "key-scan.ts",
      "key-scan.ts",
      'const home = globalThis.process["env"];\n',
      `rule 3: ${DIR}/key-scan.ts uses process.env outside seams.ts`,
    ],
    ["cursor.ts", "cursor.ts", "const at = Date.now();\n", `rule 3: ${DIR}/cursor.ts uses Date.now outside seams.ts`],
    [
      "objects.ts",
      "objects.ts",
      "setTimeout(() => undefined, 1);\n",
      `rule 3: ${DIR}/objects.ts uses setTimeout outside seams.ts`,
    ],
    [
      "provider.ts",
      "provider.ts",
      "const tick = globalThis.setInterval;\n",
      `rule 3: ${DIR}/provider.ts uses setInterval outside seams.ts`,
    ],
    // rule 5
    [
      "key-scan.ts",
      "key-scan.ts",
      'const verb = ":commit";\n',
      `rule 5: ${DIR}/key-scan.ts holds the literal ":commit", a verb outside the closed request table`,
    ],
    [
      "objects.ts",
      "objects.ts",
      "const path = (parent: string) => `${parent}:batchWrite`;\n",
      `rule 5: ${DIR}/objects.ts holds the literal ":batchWrite", a verb outside the closed request table`,
    ],
    [
      "provider.ts",
      "provider.ts",
      'const verb = ":begin" + "Transaction";\n',
      `rule 5: ${DIR}/provider.ts holds the literal ":beginTransaction", a verb outside the closed request table`,
    ],
    [
      "sampling.ts",
      "sampling.ts",
      'const verb = ":listen";\n',
      `rule 5: ${DIR}/sampling.ts holds the literal ":listen", a verb outside the closed request table`,
    ],
    [
      "transport.ts",
      "transport.ts",
      'const verb = ":partitionQuery";\n',
      `rule 5: ${DIR}/transport.ts holds the literal ":partitionQuery", a verb outside the closed request table`,
    ],
    [
      "key-scan.ts",
      "key-scan.ts",
      'const method = "DELETE";\n',
      `rule 5: ${DIR}/key-scan.ts holds the HTTP method "DELETE" outside the closed request table`,
    ],
    [
      "console/execute.ts",
      "console/execute.ts",
      'const method = "PATCH";\n',
      `rule 5: ${DIR}/console/execute.ts holds the HTTP method "PATCH" outside the closed request table`,
    ],
    // a module name that is not a plain string
    [
      "objects.ts",
      "objects.ts",
      'const loaded = await import(["./sam", "pling"].join(""));\n',
      `seam: ${DIR}/objects.ts loads a module whose name is not a plain string`,
    ],
  ])("%s (from %s) with %p fails", (as, from, line, finding) => {
    expect(plant(as, from, line)).toContain(finding);
  });

  test.each([
    ["seams.ts", "seams.ts", "const at = Date.now();\n"],
    ["seams.ts", "seams.ts", 'import { readFileSync } from "node:fs";\n'],
    ["seams.ts", "seams.ts", "const tick = setTimeout;\n"],
    ["google/token-source.ts", "google/token-source.ts", 'import { createHash } from "node:crypto";\n'],
    ["requests.ts", "requests.ts", 'const verb = ":commit";\n'],
    ["requests.ts", "requests.ts", 'const method = "DELETE";\n'],
    ["key-scan.ts", "key-scan.ts", 'const sentence = "Studio never sends a commit or a write.";\n'],
    ["key-scan.ts", "key-scan.ts", 'const verb = ":runQuery";\n'],
    ["key-scan.ts", "key-scan.ts", 'const method = "GET";\n'],
    ["provider.ts", "provider.ts", 'import { executeStatement } from "./console/execute";\n'],
    ["objects.ts", "objects.ts", 'const options = { env: "production" };\n'],
    ["sampling.ts", "sampling.ts", 'const label = "Date.now";\n'],
  ])("%s (from %s) with %p passes", (as, from, line) => {
    expect(plant(as, from, line)).toEqual([]);
  });
});
