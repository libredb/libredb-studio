/**
 * The Snowflake seam guard, ported from Studio's legacy suite (tests/unit/db/snowflake/seam-guard.test.ts at
 * fd6431523) onto the package's own src/: every source of the package is parsed, so a file a later change adds is held
 * by the same rules without editing this list. The legacy rule numbers are kept.
 *
 * 2. Only `transport.ts` names `createTextTransport` or `createByteTransport`, the SDK's socket paths: the transport
 *    builds them and its production deps hand them over. No file imports `node:http` or `node:https`, and none reaches
 *    `fetch`.
 * 3. Only `statements.ts` holds a string literal whose whole value starts with `/api/v2/statements`.
 * 4. Only `transport.ts` holds a string literal that starts with an `x-snowflake-` header name, in any case.
 * 5. A SQL statement literal (a literal whose whole value starts with an upper-case statement keyword and a space)
 *    appears only in `introspect.ts`, which also holds what the open and health send, `monitoring.ts`, `statements.ts`
 *    and `plan.ts`, which holds the prefix of the plan statement Studio sends (`EXPLAIN USING JSON `), so `provider.ts`
 *    sends none of its own. `errors.ts` may hold the `ALTER USER ... ADD KEY PAIR`
 *    statement its sentences print for the user to run; it never sends one.
 * 6. The wire envelope's field names (`statementHandle`, `resultSetMetaData`, `rowType`, `partitionInfo`), as names
 *    or literals, appear only in `statements.ts`, `rows.ts` and `decode.ts`.
 * 9. No file reads `process.env`.
 *
 * The legacy rules 1, 7, 8 and 10 held the directory's imports and exports inside Studio's tree: which provider
 * directory and which core module a file may import, which file builds an origin, and that every export has an
 * importer. A package imports nothing of Studio and no other package but the SDK, which Studio's
 * tests/unit/package-imports.test.ts holds for every package, and an export nothing imports is knip's to refuse, so
 * they are not ported.
 *
 * Each rule is proven both ways: the real sources pass, and a violation planted in a copy of a real file's text fails
 * by name.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const SRC = join(import.meta.dir, "..", "..", "src");
const DIR = "src";

const SOCKET_FACTORIES = ["createTextTransport", "createByteTransport"];
const SOCKET_FILES = new Set(["transport"]);
const SQL_FILES = new Set(["introspect", "monitoring", "statements", "plan"]);
const ENVELOPE_FILES = new Set(["statements", "rows", "decode"]);
const ENVELOPE_FIELDS = ["statementHandle", "resultSetMetaData", "rowType", "partitionInfo"];
/** An upper-case statement keyword and a space, at the start of a literal's whole value. */
const SQL_STATEMENT =
  /^(?:SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|ALTER|CREATE|DROP|INSERT|UPDATE|DELETE|MERGE|CALL|USE|GRANT|REVOKE|TRUNCATE|UNDROP|COPY|PUT|GET|LIST|REMOVE|EXECUTE|SET|UNSET|WITH) /;
/** The one statement errors.ts may hold: the key registration its sentences print. */
const PRINTED_STATEMENT = /^ALTER USER (?:ADD KEY PAIR |<name> ADD KEY PAIR )/;

const stem = (file: string): string => file.replace(/^.*\//, "").replace(/\.tsx?$/, "");
const parsed = (file: string, text: string): ts.SourceFile =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

/** The module names a file loads: an import, a re-export, an import type, import() and require(). */
function specifiers(file: string, text: string): (string | undefined)[] {
  const found: (string | undefined)[] = [];
  const plain = (node: ts.Node | undefined) =>
    node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)) {
      found.push(plain(node.moduleSpecifier));
    } else if (ts.isImportTypeNode(node)) {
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
  visit(parsed(file, text));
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
  visit(parsed(file, text));
  return found;
}

/** Every identifier and property name a file spells, imports and declarations included. */
function names(file: string, text: string): Set<string> {
  const found = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) found.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(parsed(file, text));
  return found;
}

/** True when a file names `fetch` as a value: a call, `globalThis.fetch`, `globalThis["fetch"]`, or any other reference. */
function reachesFetch(file: string, text: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "fetch") found = true;
    if (ts.isElementAccessExpression(node) && joined(node.argumentExpression) === "fetch") found = true;
    ts.forEachChild(node, visit);
  };
  visit(parsed(file, text));
  return found;
}

/** True when a file reads `process.env`, by property or by element access. */
function readsEnvironment(file: string, text: string): boolean {
  let found = false;
  const isProcess = (node: ts.Node) => ts.isIdentifier(node) && node.text === "process";
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && isProcess(node.expression) && node.name.text === "env") found = true;
    if (ts.isElementAccessExpression(node) && isProcess(node.expression) && joined(node.argumentExpression) === "env") {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed(file, text));
  return found;
}

/** Every finding of rules 2 to 6 and 9 for one file. */
function seamFindings(file: string, text: string): string[] {
  const findings: string[] = [];
  const name = stem(file);
  for (const specifier of specifiers(file, text)) {
    if (specifier === undefined) findings.push(`seam: ${file} loads a module whose name is not a plain string`);
    else if (["node:http", "node:https", "http", "https"].includes(specifier)) {
      findings.push(`rule 2: ${file} imports ${specifier}`);
    }
  }
  const spelled = names(file, text);
  if (!SOCKET_FILES.has(name)) {
    for (const factory of SOCKET_FACTORIES) {
      if (spelled.has(factory)) findings.push(`rule 2: ${file} names ${factory}, which only transport.ts names`);
    }
  }
  if (reachesFetch(file, text)) findings.push(`rule 2: ${file} reaches fetch`);
  if (!ENVELOPE_FILES.has(name)) {
    for (const field of ENVELOPE_FIELDS) {
      if (spelled.has(field)) findings.push(`rule 6: ${file} names the envelope field ${field}`);
    }
  }
  for (const literal of literals(file, text)) {
    if (name !== "statements" && literal.startsWith("/api/v2/statements")) {
      findings.push(`rule 3: ${file} holds the path literal "${literal}", which only statements.ts may hold`);
    }
    if (name !== "transport" && literal.toLowerCase().startsWith("x-snowflake-")) {
      findings.push(`rule 4: ${file} holds the header name "${literal}", which only transport.ts may hold`);
    }
    const printed = name === "errors" && PRINTED_STATEMENT.test(literal);
    if (!SQL_FILES.has(name) && SQL_STATEMENT.test(literal) && !printed) {
      findings.push(`rule 5: ${file} holds the SQL statement literal "${literal.slice(0, 40)}"`);
    }
    if (!ENVELOPE_FILES.has(name) && ENVELOPE_FIELDS.includes(literal)) {
      findings.push(`rule 6: ${file} holds the envelope field literal "${literal}"`);
    }
  }
  if (readsEnvironment(file, text)) findings.push(`rule 9: ${file} reads process.env`);
  return findings;
}

const read = (file: string): string => readFileSync(join(SRC, file.slice(`${DIR}/`.length)), "utf8");
const SOURCES = readdirSync(SRC)
  .filter((entry) => entry.endsWith(".ts"))
  .map((entry) => `${DIR}/${entry}`);

describe("the Snowflake package holds its seams", () => {
  test("every source passes rules 2 to 6 and 9", () => {
    expect(SOURCES).toContain(`${DIR}/provider.ts`);
    expect(SOURCES).toContain(`${DIR}/transport.ts`);
    expect(SOURCES.flatMap((file) => seamFindings(file, read(file)))).toEqual([]);
  });

  test("the detector reads real code", () => {
    for (const factory of SOCKET_FACTORIES) {
      expect(names(`${DIR}/transport.ts`, read(`${DIR}/transport.ts`)).has(factory)).toBe(true);
    }
    expect(literals(`${DIR}/transport.ts`, read(`${DIR}/transport.ts`))).toContain(
      "x-snowflake-authorization-token-type",
    );
    expect(literals(`${DIR}/statements.ts`, read(`${DIR}/statements.ts`))).toContain("/api/v2/statements");
    expect(literals(`${DIR}/introspect.ts`, read(`${DIR}/introspect.ts`)).some((l) => SQL_STATEMENT.test(l))).toBe(
      true,
    );
    expect(names(`${DIR}/statements.ts`, read(`${DIR}/statements.ts`)).has("statementHandle")).toBe(true);
    const errors = literals(`${DIR}/errors.ts`, read(`${DIR}/errors.ts`));
    expect(errors.some((literal) => PRINTED_STATEMENT.test(literal))).toBe(true);
    expect(specifiers(`${DIR}/rows.ts`, read(`${DIR}/rows.ts`))).toContain("node:zlib");
  });
});

/** A planted file: a real file's text under its own name or a name a later change will add. */
const plant = (as: string, from: string, line: string): string[] =>
  seamFindings(`${DIR}/${as}`, line + read(`${DIR}/${from}`));

describe("planted violations fail by name", () => {
  test.each([
    // rule 2
    [
      "statements.ts",
      "statements.ts",
      'import { createTextTransport } from "@libredb/provider-sdk/net";\n',
      `rule 2: ${DIR}/statements.ts names createTextTransport, which only transport.ts names`,
    ],
    [
      "rows.ts",
      "rows.ts",
      "const open = createByteTransport;\n",
      `rule 2: ${DIR}/rows.ts names createByteTransport, which only transport.ts names`,
    ],
    [
      "provider.ts",
      "provider.ts",
      "const open = createTextTransport;\n",
      `rule 2: ${DIR}/provider.ts names createTextTransport, which only transport.ts names`,
    ],
    [
      "errors.ts",
      "errors.ts",
      'import { request } from "node:https";\n',
      `rule 2: ${DIR}/errors.ts imports node:https`,
    ],
    ["provider.ts", "provider.ts", 'import http from "node:http";\n', `rule 2: ${DIR}/provider.ts imports node:http`],
    ["monitoring.ts", "monitoring.ts", "const send = fetch;\n", `rule 2: ${DIR}/monitoring.ts reaches fetch`],
    [
      "introspect.ts",
      "introspect.ts",
      'const send = globalThis["fetch"];\n',
      `rule 2: ${DIR}/introspect.ts reaches fetch`,
    ],
    // rule 3
    [
      "transport.ts",
      "transport.ts",
      'const path = "/api/v2/statements";\n',
      `rule 3: ${DIR}/transport.ts holds the path literal "/api/v2/statements", which only statements.ts may hold`,
    ],
    [
      "provider.ts",
      "provider.ts",
      "const path = (id: string) => `/api/v2/statements/${id}/cancel`;\n",
      `rule 3: ${DIR}/provider.ts holds the path literal "/api/v2/statements/", which only statements.ts may hold`,
    ],
    // rule 4
    [
      "statements.ts",
      "statements.ts",
      'const header = "X-Snowflake-Authorization-Token-Type";\n',
      `rule 4: ${DIR}/statements.ts holds the header name "X-Snowflake-Authorization-Token-Type", which only transport.ts may hold`,
    ],
    // rule 5
    [
      "provider.ts",
      "provider.ts",
      'const sql = "SELECT CURRENT_VERSION()";\n',
      `rule 5: ${DIR}/provider.ts holds the SQL statement literal "SELECT CURRENT_VERSION()"`,
    ],
    [
      "errors.ts",
      "errors.ts",
      'const sql = "SHOW USERS";\n',
      `rule 5: ${DIR}/errors.ts holds the SQL statement literal "SHOW USERS"`,
    ],
    [
      "connection.ts",
      "connection.ts",
      'const ddl = "ALTER TABLE t DROP COLUMN c";\n',
      `rule 5: ${DIR}/connection.ts holds the SQL statement literal "ALTER TABLE t DROP COLUMN c"`,
    ],
    // rule 6
    [
      "provider.ts",
      "provider.ts",
      "const handleOf = (answer: { statementHandle: string }) => answer.statementHandle;\n",
      `rule 6: ${DIR}/provider.ts names the envelope field statementHandle`,
    ],
    [
      "introspect.ts",
      "introspect.ts",
      'const field = "partitionInfo";\n',
      `rule 6: ${DIR}/introspect.ts holds the envelope field literal "partitionInfo"`,
    ],
    [
      "decode.ts",
      "decode.ts",
      'const loaded = await import(["./intro", "spect"].join(""));\n',
      `seam: ${DIR}/decode.ts loads a module whose name is not a plain string`,
    ],
    // rule 9
    [
      "provider.ts",
      "provider.ts",
      "const host = process.env.SNOWFLAKE_HOST;\n",
      `rule 9: ${DIR}/provider.ts reads process.env`,
    ],
    [
      "transport.ts",
      "transport.ts",
      'const flag = process["env"].DEBUG;\n',
      `rule 9: ${DIR}/transport.ts reads process.env`,
    ],
  ])("%s (from %s) with %p fails", (as, from, line, finding) => {
    expect(plant(as, from, line)).toContain(finding);
  });

  test.each([
    ["rows.ts", "rows.ts", 'import { gunzipSync } from "node:zlib";\n'],
    ["introspect.ts", "introspect.ts", 'const sql = "SHOW DATABASES LIMIT 1";\n'],
    ["errors.ts", "errors.ts", "const fix = (body: string) => `ALTER USER ADD KEY PAIR k PUBLIC_KEY = '${body}'`;\n"],
    ["provider.ts", "provider.ts", 'const sentence = "Set Warehouse on the connection to run statements.";\n'],
    ["errors.ts", "errors.ts", 'const sentence = "Snowflake refused POST /api/v2/statements before it ran.";\n'],
  ])("%s (from %s) with %p passes", (as, from, line) => {
    expect(plant(as, from, line)).toEqual([]);
  });
});
