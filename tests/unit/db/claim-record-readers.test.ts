/**
 * Studio's review of each policy, MCP, connection and agent mode claim is read only by Studio's grant reader,
 * `src/lib/db/claim-grants.ts`: every gate reads the grant, the more restrictive of the engine's request and the
 * review, so a gate that read the review again would read a claim no grant covers once a loader admits a package's
 * declaration.
 *
 * Studio's review of each policy, MCP and connection claim and of the statement language claim, and the two host review
 * records, is the grant register, `@/lib/grant-register`, and no longer a record of core: no module but the grant
 * reader and the register's own loads the register, by an import declaration, a side-effect import, a re-export, an
 * `export *`, a dynamic `import()` or a `require()` of its module path, a subpath of it or a relative path into
 * src/lib/grant-register/, while a type-only import or export, which loads nothing, passes. One module is listed by path with the two subpaths
 * it may load, `REGISTER_FORM_READERS`: the providers lock format, which reads a lock entry's grant by the register's
 * schema and row reader (`@/lib/grant-register/parse` and its `register.schema.json`), neither of which holds a row. The grant reader imports none of the records whose
 * rows moved there, `MOVED_TO_REGISTER`, and no module of `MOVED_FROM_MODULES` exports one; `STUDIO_CLAIM_RECORDS`, the
 * table form the grant reader once composed from the register's legacy rows, is among them, since every engine is now
 * granted against its own row by one call.
 *
 * Studio's review of the agent readings is the register's legacy rows' `agentReadings`, which only the grant reader
 * loads. The member is still held by member rather than by name, a request's or a grant table's alike: no module but
 * the grant reader, the claim projection, which reads each declaration's request and never Studio's row, and the
 * readers of an engine record's grant, the agent's and the client catalog's composer, which read the grant the grant
 * reader answers, reads a member named
 * `agentReadings`, by a property access, a string element access or a binding pattern key, whatever the object. Each
 * reader of the record's grant is listed by path rather than passed over by the shape of its read, so a new module that
 * reads the grant is refused until it is reviewed and listed. An object literal key and a type member key of that name are no read, so the generated requests and their
 * types are passed over. A file whose text does not hold the name is not parsed. The capabilities member of the same
 * name, `ProviderCapabilities.agentReadings`, which no module reads, is refused by the same rule, until the closed list
 * of that claim's readers decides it.
 *
 * The agent overlay's claim that its catalog read is a command is held by member the same way, its request and its
 * grant apart: no module but the claim projection, which reads each declaration's request, reads a member named
 * `commandShaped`, and no module but the grant reader, which grants the request against the register row's review, and
 * the catalog read's admission in src/lib/agent/tools.ts, which reads the engine record's grant, reads a member named
 * `catalogReadCommandShaped`.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../scripts/typescript-syntax.mjs";

const ROOT = path.resolve(import.meta.dir, "../../..");

/** The grant reader: the one module that may read Studio's review of a claim. */
const GRANT_READER = "src/lib/db/claim-grants.ts";

/**
 * The claim records whose rows are now the grant register's rows, and the table form the grant reader once composed
 * from them: none of them may be imported by the grant reader or exported by a module of `MOVED_FROM_MODULES`.
 */
const MOVED_TO_REGISTER: readonly string[] = [
  "STUDIO_CLAIM_RECORDS",
  "WRITE_REACH",
  "READS_FILE_ACCESS_POSTURE",
  "REFUSES_DENIED_FILE_ACCESS",
  "SINGLE_WRITER_FILE",
  "READ_ROOTS_REQUIRED",
  "AGENT_CREDENTIAL_FORM",
  "MASKING_EXEMPT_COLUMNS",
  "MCP_EXPOSABLE",
  "MCP_STATEMENT_READ",
  "MCP_METADATA_READ_CHANGES_STATE",
  "MCP_AGENT_CREDENTIAL_REQUIRED",
  "OPENS_LOCAL_FILE",
  "HOST_PATH_FIELDS",
  "OPENS_SERVER_LEVEL_WITHOUT_DATABASE",
  "SSH_TUNNEL_REFUSAL",
  "SEED_AGENT_CREDENTIAL",
  "AGENT_STATEMENT_LANGUAGE",
  "SERVES_ONE_SESSION",
  "AGENT_EXECUTION_ENGINES",
];

/**
 * The modules, without their extension, a record of `MOVED_TO_REGISTER` was or could be exported from: the two that
 * held them and the grant reader. A closed list, so a moved record exported again from one of them is refused by name.
 */
const MOVED_FROM_MODULES: readonly string[] = [
  "src/lib/db/compatibility",
  "src/lib/db/connection-fields",
  "src/lib/db/claim-grants",
];

/** The grant register's module path, and its directory in this repository. */
const GRANT_REGISTER_MODULE = "@/lib/grant-register";
const GRANT_REGISTER_DIRECTORY = "src/lib/grant-register";

/**
 * The modules that load the register's form but no row of it, each with the subpaths it may load and the reason; any
 * other specifier naming the register still counts against it.
 */
const REGISTER_FORM_READERS: Readonly<
  Record<string, { readonly subpaths: readonly string[]; readonly reason: string }>
> = {
  "src/lib/provider-host/providers-lock-format.ts": {
    subpaths: [`${GRANT_REGISTER_MODULE}/parse`, `${GRANT_REGISTER_MODULE}/register.schema.json`],
    reason:
      "reads a lock entry's grant by the register's row schema and reader, which hold no row (an operator package's grant is its lock entry's)",
  },
};

interface SourceText {
  readonly path: string;
  readonly text: string;
}

/** The trees of `files`, each read as TSX when its path ends in `.tsx` and as TypeScript otherwise, from one parse. */
function parseFiles(files: readonly SourceText[]): Promise<ts.SourceFile[]> {
  return parseSources(
    files.map((file) => ({ ...file, kind: file.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS })),
  );
}

/** Every `.ts` and `.tsx` file under `directory`, a repository path, read as text. */
function sourceFiles(directory: string): SourceText[] {
  return readdirSync(path.join(ROOT, directory), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => path.relative(ROOT, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort()
    .map((file) => ({ path: file, text: readFileSync(path.join(ROOT, file), "utf8") }));
}

/** The member that requests, reviews and grants the agent readings. */
const AGENT_READINGS = "agentReadings";

/** The modules that may read a member named `agentReadings`, each with why. */
const AGENT_READINGS_READERS: Readonly<Record<string, string>> = {
  [GRANT_READER]: "the grant reader, which grants each engine's request against its legacy row in the grant register",
  "src/lib/db/engine-catalog/projection.ts":
    "the claim projection, which reads each declaration's request and never Studio's row",
  "src/lib/agent/agent-manifest.ts":
    "reads an agent engine's grant, `grants.agentReadings`, an engine record's or a catalog entry's, which the grant reader answers",
  "src/lib/catalog/client-catalog-of.ts":
    "copies the engine record's grant, `grants.agentReadings`, into the client catalog the browser reads, which the grant reader answers",
  "src/lib/agent/run-ledger-ids.ts":
    "reads the engine record's grant, `servedEngineRecord(...).grants.agentReadings`, which the grant reader answers",
  "src/lib/agent/tools.ts":
    "reads the engine record's grant, `servedEngineRecord(...).grants.agentReadings`, which the grant reader answers",
};

/** The member of an engine's server overlay catalog read that is its request to be read as a command. */
const COMMAND_SHAPED = "commandShaped";

/** The modules that may read a member named `commandShaped`, each with why. */
const COMMAND_SHAPED_READERS: Readonly<Record<string, string>> = {
  "src/lib/db/engine-catalog/projection.ts":
    "the claim projection, which reads each declaration's request into `agent.catalogReadCommandShaped` and never Studio's row",
};

/** The member of a register row, of a claim request and of an engine's grants that names the overlay's claim. */
const CATALOG_READ_COMMAND_SHAPED = "catalogReadCommandShaped";

/** The modules that may read a member named `catalogReadCommandShaped`, each with why. */
const CATALOG_READ_COMMAND_SHAPED_READERS: Readonly<Record<string, string>> = {
  [GRANT_READER]:
    "the grant reader, which grants each engine's request against its register row's review in `grantEngineClaims`",
  "src/lib/agent/tools.ts":
    "the catalog read's admission, `catalogReadAdmission`, which reads the engine record's grant, `servedEngineRecord(...).grants.catalogReadCommandShaped`",
};

/** Each read `file` makes of a member named `member`, as `<file> reads <member>`, once per file. */
async function memberReads(file: SourceText, member: string): Promise<string[]> {
  if (!file.text.includes(member)) return [];
  const [source] = await parseFiles([file]);
  return memberReadsIn(file, source, member);
}

/** Each read the parsed `file` makes of a member named `member`, as `memberReads` names it. */
function memberReadsIn(file: SourceText, source: ts.SourceFile, member: string): string[] {
  let reads = false;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === member) reads = true;
    else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLikeNode(node.argumentExpression) &&
      node.argumentExpression.text === member
    )
      reads = true;
    else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name;
      if (key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteral(key)) && key.text === member) reads = true;
    }
    node.forEachChild(visit);
  };
  visit(source);
  return reads ? [`${file.path} reads ${member}`] : [];
}

/** Each read of a member named `member` in `files` that no module of `readers` makes. */
async function memberReaders(
  files: readonly SourceText[],
  member: string,
  readers: Readonly<Record<string, string>>,
): Promise<string[]> {
  // A file that does not hold the name reads nothing, as `memberReads` answers, so only the others are parsed.
  const read = files.filter((file) => !Object.hasOwn(readers, file.path) && file.text.includes(member));
  const sources = await parseFiles(read);
  return read.flatMap((file, index) => memberReadsIn(file, sources[index], member));
}

/** Each read of a member named `agentReadings` in `files` that no module of `AGENT_READINGS_READERS` makes. */
function agentReadingsReaders(files: readonly SourceText[]): Promise<string[]> {
  return memberReaders(files, AGENT_READINGS, AGENT_READINGS_READERS);
}

/**
 * Whether `specifier`, written in `file`, names the grant register: its module path or a subpath of it, or a relative
 * specifier resolving into its directory; a subpath `REGISTER_FORM_READERS` lists for `file` is passed over.
 */
function namesGrantRegister(file: string, specifier: string): boolean {
  if (REGISTER_FORM_READERS[file]?.subpaths.includes(specifier) === true) return false;
  if (specifier === GRANT_REGISTER_MODULE || specifier.startsWith(`${GRANT_REGISTER_MODULE}/`)) return true;
  if (!specifier.startsWith(".")) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  return resolved === GRANT_REGISTER_DIRECTORY || resolved.startsWith(`${GRANT_REGISTER_DIRECTORY}/`);
}

/**
 * Whether `file` loads the grant register: an import declaration, a side-effect import among them, a re-export, an
 * `export *`, or a dynamic `import()` or `require()` of a string naming it. A type-only import or export, `import type`,
 * an import whose every named binding is `type`, or `export type`, loads nothing and is passed over.
 */
async function importsGrantRegister(file: SourceText): Promise<boolean> {
  const [source] = await parseFiles([file]);
  return importsGrantRegisterIn(file, source);
}

/** Whether the parsed `file` loads the grant register, as `importsGrantRegister` answers. */
function importsGrantRegisterIn(file: SourceText, source: ts.SourceFile): boolean {
  let imports = false;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        clause !== undefined &&
        (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (clause.name === undefined &&
            bindings !== undefined &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((element) => element.isTypeOnly)));
      if (!typeOnly && namesGrantRegister(file.path, node.moduleSpecifier.text)) imports = true;
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (clause !== undefined &&
          ts.isNamedExports(clause) &&
          clause.elements.length > 0 &&
          clause.elements.every((element) => element.isTypeOnly));
      if (!typeOnly && namesGrantRegister(file.path, node.moduleSpecifier.text)) imports = true;
    } else if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const loads =
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require");
      const argument = node.arguments[0];
      if (loads && argument !== undefined && ts.isStringLiteralLikeNode(argument)) {
        if (namesGrantRegister(file.path, argument.text)) imports = true;
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return imports;
}

/**
 * Each module of `files` but the grant reader and the register's own that loads the grant register, as
 * `<file> imports the grant register`.
 */
async function grantRegisterImporters(files: readonly SourceText[]): Promise<string[]> {
  const read = files.filter(
    (file) => file.path !== GRANT_READER && !file.path.startsWith(`${GRANT_REGISTER_DIRECTORY}/`),
  );
  const sources = await parseFiles(read);
  return read
    .filter((file, index) => importsGrantRegisterIn(file, sources[index]))
    .map((file) => `${file.path} imports the grant register`);
}

/** Whether `file` declares an exported variable named `name`, by a TypeScript parse of its statements. */
async function exportsName(file: SourceText, name: string): Promise<boolean> {
  const [source] = await parseSources([file]);
  return exportsNameIn(source, name);
}

/** Whether the parsed `source` declares an exported variable named `name`, as `exportsName` answers. */
function exportsNameIn(source: ts.SourceFile, name: string): boolean {
  return source.statements.some(
    (statement) =>
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true &&
      statement.declarationList.declarations.some((declaration) => declaration.name.getText(source) === name),
  );
}

/** The names `file`'s import declarations bind by name from any module, a type-only one included. */
async function importedNames(file: SourceText): Promise<string[]> {
  const [source] = await parseSources([file]);
  return source.statements.flatMap((statement) => {
    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : undefined;
    if (bindings === undefined || !ts.isNamedImports(bindings)) return [];
    return bindings.elements.map((element) => (element.propertyName ?? element.name).text);
  });
}

describe("control 3.49: the claim record readers", () => {
  test("only the grant reader imports the grant register, and the scan finds each way a module could import it", async () => {
    const files = [...sourceFiles("src"), ...sourceFiles("vscode-extension/src")];

    expect(await grantRegisterImporters(files)).toEqual([]);
    // Vacuity: the grant reader itself imports the register.
    const grantReader = files.find((file) => file.path === GRANT_READER);
    if (grantReader === undefined) throw new Error(`${GRANT_READER} is not in the source read`);
    expect(await importsGrantRegister(grantReader)).toBe(true);

    const planted = (file: string, text: string) => grantRegisterImporters([{ path: file, text }]);
    const imports = (file: string) => [`${file} imports the grant register`];
    // An import declaration, a side-effect import, a re-export, an export *, a dynamic import and a require, by the
    // module path, a subpath of it or a relative path into its directory.
    expect(await planted("src/lib/a.ts", 'import { readGrantRegister } from "@/lib/grant-register";')).toEqual(
      imports("src/lib/a.ts"),
    );
    expect(await planted("src/lib/a.ts", 'import register from "@/lib/grant-register";')).toEqual(
      imports("src/lib/a.ts"),
    );
    expect(await planted("src/lib/a.ts", 'import * as register from "@/lib/grant-register";')).toEqual(
      imports("src/lib/a.ts"),
    );
    expect(await planted("src/lib/a.ts", 'import "@/lib/grant-register";')).toEqual(imports("src/lib/a.ts"));
    expect(
      await planted("src/lib/a.ts", 'import { type GrantRegister, LEGACY_KEY } from "@/lib/grant-register";'),
    ).toEqual(imports("src/lib/a.ts"));
    expect(await planted("src/lib/a.ts", 'import schema from "@/lib/grant-register/register.schema.json";')).toEqual(
      imports("src/lib/a.ts"),
    );
    expect(await planted("src/lib/a.ts", 'export { LEGACY_KEY } from "@/lib/grant-register";')).toEqual(
      imports("src/lib/a.ts"),
    );
    expect(await planted("src/lib/a.ts", 'export * from "@/lib/grant-register";')).toEqual(imports("src/lib/a.ts"));
    expect(await planted("src/lib/a.ts", 'export * as register from "@/lib/grant-register";')).toEqual(
      imports("src/lib/a.ts"),
    );
    expect(await planted("src/lib/a.ts", 'const register = await import("@/lib/grant-register");')).toEqual(
      imports("src/lib/a.ts"),
    );
    expect(await planted("src/lib/a.ts", 'const register = require("@/lib/grant-register");')).toEqual(
      imports("src/lib/a.ts"),
    );
    expect(await planted("src/lib/db/a.ts", 'import rows from "../grant-register/register.json";')).toEqual(
      imports("src/lib/db/a.ts"),
    );
    expect(
      await planted("vscode-extension/src/backend/a.ts", 'import { readGrantRegister } from "@/lib/grant-register";'),
    ).toEqual(imports("vscode-extension/src/backend/a.ts"));

    // Not imports: a type-only import or export in every form, another module whose path begins the same, a relative
    // path outside the directory, a string that is no specifier, a comment, the grant reader itself and the register's own modules.
    expect(
      await planted(
        "src/lib/a.ts",
        [
          'import type { GrantRegister } from "@/lib/grant-register";',
          'import type * as register from "@/lib/grant-register";',
          'import { type GrantRegister as G, type RegisterGrants } from "@/lib/grant-register";',
          'export type { GrantRegister } from "@/lib/grant-register";',
          'export { type RegisterGrants } from "@/lib/grant-register";',
          'import { readGrantRegisterFake } from "@/lib/grant-register-elsewhere";',
          'import { other } from "./grant-register-elsewhere/index";',
          'const name = "@/lib/grant-register";',
          '// import { readGrantRegister } from "@/lib/grant-register";',
        ].join("\n"),
      ),
    ).toEqual([]);
    expect(await planted(GRANT_READER, 'import { readGrantRegister } from "@/lib/grant-register";')).toEqual([]);
    expect(await planted(`${GRANT_REGISTER_DIRECTORY}/index.ts`, 'import committed from "./register.json";')).toEqual(
      [],
    );

    // A listed form reader loads its subpaths and nothing else of the register; another module loading them counts.
    const [formReader] = Object.keys(REGISTER_FORM_READERS);
    if (formReader === undefined) throw new Error("REGISTER_FORM_READERS lists no module");
    expect(await planted(formReader, 'import { registerRefusals } from "@/lib/grant-register/parse";')).toEqual([]);
    expect(await planted(formReader, 'import { readGrantRegister } from "@/lib/grant-register";')).toEqual(
      imports(formReader),
    );
    expect(await planted("src/lib/a.ts", 'import { registerRefusals } from "@/lib/grant-register/parse";')).toEqual(
      imports("src/lib/a.ts"),
    );
  }, 60_000);

  test("the grant reader imports no claim record whose rows moved to the grant register", async () => {
    const grantReader = { path: GRANT_READER, text: readFileSync(path.join(ROOT, GRANT_READER), "utf8") };
    const imported = await importedNames(grantReader);

    expect(imported.filter((name) => MOVED_TO_REGISTER.includes(name))).toEqual([]);
    const modules = MOVED_FROM_MODULES.map((recordModule) => {
      const file = `${recordModule}.ts`;
      return { path: file, text: readFileSync(path.join(ROOT, file), "utf8") };
    });
    const sources = await parseSources(modules);
    expect(
      modules.flatMap((file, index) =>
        MOVED_TO_REGISTER.filter((name) => exportsNameIn(sources[index], name)).map(
          (name) => `${file.path} exports ${name}`,
        ),
      ),
    ).toEqual([]);
    // Vacuity: the parse reads the grant reader's named imports, the body connection fields among them, and each
    // module's exported names, the grant reader's own register among them.
    expect(imported).toContain("BODY_CONNECTION_FIELDS");
    const grantReaderModule = modules.find((file) => file.path === GRANT_READER);
    if (grantReaderModule === undefined) throw new Error(`${GRANT_READER} is not among the modules read`);
    expect(await exportsName(grantReaderModule, "STUDIO_GRANT_REGISTER")).toBe(true);
    expect(
      await importedNames({ path: "src/lib/a.ts", text: 'import { WRITE_REACH as reach } from "./compatibility";' }),
    ).toEqual(["WRITE_REACH"]);
    expect(
      await exportsName(
        { path: "src/lib/db/a.ts", text: "export const WRITE_REACH = Object.freeze({});" },
        "WRITE_REACH",
      ),
    ).toBe(true);
  });

  test("the agent readings member is read only by the grant reader, the claim projection and the readers of an engine record's grant, and the scan finds each way a module could read it", async () => {
    const files = [...sourceFiles("src"), ...sourceFiles("vscode-extension/src")];

    expect(await agentReadingsReaders(files)).toEqual([]);
    // Vacuity: each listed reader reads the member. The generated claim requests module declared it too until LibreDB,
    // the last engine with a declaration, moved into its provider package (#3182): it declares no engine's request
    // since, and goes with the legacy machinery in M18a (backlog PP398).
    for (const reader of Object.keys(AGENT_READINGS_READERS)) {
      const file = files.find((candidate) => candidate.path === reader);
      if (file === undefined) throw new Error(`${reader} is not in the source read`);
      // oxlint-disable-next-line no-await-in-loop -- each case is asserted in turn, so a failure names its own case.
      expect(await memberReads(file, AGENT_READINGS)).toEqual([`${reader} reads ${AGENT_READINGS}`]);
    }

    const planted = (text: string) => agentReadingsReaders([{ path: "src/lib/agent/a.ts", text }]);
    const read = [`src/lib/agent/a.ts reads ${AGENT_READINGS}`];
    // A property access, optional or not, a string element access and a binding pattern key are reads.
    expect(await planted(`ENGINE_FACETS.postgres.${AGENT_READINGS}.length;`)).toEqual(read);
    expect(await planted(`engineFacetsFor(type)?.${AGENT_READINGS};`)).toEqual(read);
    // A read of the engine record's grant outside the listed readers is refused like any other.
    expect(await planted(`servedEngineRecord(type).grants.${AGENT_READINGS};`)).toEqual(read);
    expect(await planted(`row["${AGENT_READINGS}"];`)).toEqual(read);
    expect(await planted(`row[\`${AGENT_READINGS}\`];`)).toEqual(read);
    expect(await planted(`const { ${AGENT_READINGS} } = row;`)).toEqual(read);
    expect(await planted(`const { ${AGENT_READINGS}: offered } = row;`)).toEqual(read);
    expect(await planted(`const { "${AGENT_READINGS}": offered } = row;`)).toEqual(read);
    expect(
      await planted(`function offered({ ${AGENT_READINGS} }: EngineFacets) { return ${AGENT_READINGS}; }`),
    ).toEqual(read);
    // Not reads: an object literal key, a type member key, a string such as a log line, a comment, and another member.
    expect(
      await planted(
        [
          `const row = { ${AGENT_READINGS}: ["health"] };`,
          `const quoted = { "${AGENT_READINGS}": [] };`,
          `interface Row { readonly ${AGENT_READINGS}: readonly string[] }`,
          `type Other = { ${AGENT_READINGS}?: readonly string[] };`,
          `const line = "${AGENT_READINGS}";`,
          `// row.${AGENT_READINGS}`,
          "row.agentReading;",
        ].join("\n"),
      ),
    ).toEqual([]);
    // A file that does not hold the name is not read at all, and a listed reader is passed over.
    expect(await planted("row.maintenance;")).toEqual([]);
    expect(await agentReadingsReaders([{ path: GRANT_READER, text: `row.${AGENT_READINGS};` }])).toEqual([]);
  }, 60_000);

  test("the overlay's command-shaped catalog read request is read only by the claim projection, and its grant only by the grant reader and the catalog read's admission, and the scan finds each way a module could read either", async () => {
    const files = [...sourceFiles("src"), ...sourceFiles("vscode-extension/src")];
    const scans = [
      [COMMAND_SHAPED, COMMAND_SHAPED_READERS],
      [CATALOG_READ_COMMAND_SHAPED, CATALOG_READ_COMMAND_SHAPED_READERS],
    ] as const;

    for (const [member, readers] of scans) {
      // oxlint-disable-next-line no-await-in-loop -- each case is asserted in turn, so a failure names its own case.
      expect(await memberReaders(files, member, readers)).toEqual([]);
      // Vacuity: each listed reader reads the member.
      for (const reader of Object.keys(readers)) {
        const file = files.find((candidate) => candidate.path === reader);
        if (file === undefined) throw new Error(`${reader} is not in the source read`);
        // oxlint-disable-next-line no-await-in-loop -- each case is asserted in turn, so a failure names its own case.
        expect(await memberReads(file, member)).toEqual([`${reader} reads ${member}`]);
      }
    }
    // No overlay of the source read requests the claim since Elasticsearch's and OpenSearch's, the two that did, moved
    // into their provider package, whose manifest states the request as data; each listed reader is held above.
    expect(
      files
        .filter((file) => file.path.endsWith(".ts") && file.text.includes(`${COMMAND_SHAPED}: true`))
        .map((file) => file.path),
    ).toEqual([]);

    /* oxlint-disable no-await-in-loop -- each case is asserted in turn, so a failure names its own case. */
    for (const [member, readers] of scans) {
      const planted = (text: string) =>
        memberReaders([{ path: "src/lib/agent/composed-sql.ts", text }], member, readers);
      const read = [`src/lib/agent/composed-sql.ts reads ${member}`];
      // A property access, optional or not, a string element access and a binding pattern key are reads.
      expect(await planted(`dialect.catalogRead.${member} === true;`)).toEqual(read);
      expect(await planted(`servedEngineRecord(type).grants?.${member};`)).toEqual(read);
      expect(await planted(`read["${member}"];`)).toEqual(read);
      expect(await planted(`const { ${member} } = read;`)).toEqual(read);
      expect(await planted(`const { ${member}: command } = read;`)).toEqual(read);
      // Not reads: an object literal key, a type member key, a string, a comment and another member.
      expect(
        await planted(
          [
            `const read = { ${member}: true };`,
            `interface Read { readonly ${member}?: boolean }`,
            `const claim = "agent.overlay.dialect.catalogRead.${member}";`,
            `// read.${member}`,
            "read.declaredSchema;",
          ].join("\n"),
        ),
      ).toEqual([]);
      // A listed reader is passed over.
      const [listed] = Object.keys(readers);
      expect(await memberReaders([{ path: listed, text: `read.${member};` }], member, readers)).toEqual([]);
    }
    /* oxlint-enable no-await-in-loop */
  }, 60_000);
});
