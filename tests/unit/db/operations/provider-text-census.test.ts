import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import * as ts from "typescript/ast";
import { parseSources } from "../../../../scripts/typescript-syntax.mjs";

/**
 * The one scrub of provider text, and who wrote a refusal, held by the syntax tree.
 *
 * On the paths the census covers (`PROVIDER_TEXT_PATHS`: the agent and MCP paths, every database route, the
 * object routes, the fleet health check, the query events those routes record, the provider factory's log lines, a
 * provider package's paste reading and the VS Code extension's backend child) every text a provider hands core (an error's message, name, stack, detail or fix
 * statement, a result's warnings, an object read's sentences, the sentences a success answer carries in the provider's
 * words) passes core's one scrub
 * (src/lib/db/operations/provider-text.ts) before it reaches a prompt, the ledger, a response, a query event or a log
 * line. The census below records each crossing and the core function it calls, and every other read of such a text on
 * those paths is classified, with its reason, as not provider text. A read of a provider method whose answer carries
 * the provider's sentences (`SENTENCE_ANSWERS`) is answered through that answer's core scrubs in the same declaration,
 * or is classified.
 * A new read of a provider's text on those paths is a finding until it is recorded as one or the other, and an error
 * response rendered there without the connection's scrub is a finding unless it is classified. The scan is
 * syntactic and keyed on names (`error`, `refusal`, `warnings`, `logger.error`, `createErrorResponse`); a provider
 * text carried under another name escapes it, which tests/security/provider-text-scrub.test.ts catches by behaviour.
 * Every log line of the provider factory that renders a value the code around it caught renders it through
 * `withholdProviderError`, or is classified as rendering no provider text (`FACTORY_LOG_NOT_PROVIDER_TEXT`).
 *
 * Who wrote a refusal, held by class.
 *
 * The agent and MCP say a refusal Studio wrote in Studio's voice and fence a provider's as the provider's text
 * (src/lib/db/operations/provider-text.ts, `isStudioRefusal`). The line between the two is a class only core
 * constructs, never the text or the reason code, which do not partition by author. So no module of Studio's source
 * constructs a plain `ExecutionProfileError` (core writes `StudioProfileRefusal`), and the pre-send refusal classes
 * are constructed where their author is known. The one core
 * place that constructs a provider's class is the answer of a kind a provider package raised as data
 * (`kindErrorBuilder` in src/lib/api/package-errors.ts), whose author is the package.
 *
 * The scan reads the TypeScript syntax tree, so a comment naming a class is never a finding, and a finding names its
 * file and innermost declaration, never a line.
 *
 * Every source file is parsed once, when this module loads, and only what the tests ask of it is kept: its
 * constructions, the identifiers it names, its reads of provider text and the calls each declaration makes. A test reads
 * that census and never parses the tree again, so no test pays a whole-tree parse inside its own time budget.
 */

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const SOURCE_ROOTS = ["src", join("vscode-extension", "src")];
const READ_ALLOWANCE = join("src", "lib", "db", "read-allowance.ts");
const PROVIDER_TEXT = join("src", "lib", "db", "operations", "provider-text.ts");
const READ_ONLY_STATEMENT = join("src", "lib", "db", "operations", "read-only-statement.ts");
/**
 * The one core place that constructs a provider's class on a package's behalf: the answer of a kind a provider package
 * raised as data, since the SDK gives a package none of Studio's classes.
 */
const PACKAGE_KIND_ANSWER = `${join("src", "lib", "api", "package-errors.ts")}: kindErrorBuilder`;
const PACKAGE_READ_ALLOWANCE_ANSWER = `${join("src", "lib", "provider-host", "package-read-allowance.ts")}: recordedReadAllowanceRefusal`;

function sourceFiles(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(ROOT, directory))) {
    const path = join(directory, entry);
    if (statSync(join(ROOT, path)).isDirectory()) {
      if (entry !== "node_modules") found.push(...sourceFiles(path));
    } else if (/\.(ts|tsx|mts|cts)$/.test(entry) && !entry.endsWith(".d.ts")) {
      found.push(path);
    }
  }
  return found;
}

/** The trees of `sources`, in their order, from one parse: a `.tsx` file is read as TSX, any other by its extension. */
function parseAll(sources: readonly { readonly file: string; readonly text: string }[]): Promise<ts.SourceFile[]> {
  return parseSources(
    sources.map(({ file, text }) => ({
      path: file,
      text,
      kind: file.endsWith(".tsx") ? ts.ScriptKind.TSX : undefined,
    })),
  );
}

/** The name of the innermost named function, method or class around `node`, or the file's top level. */
function enclosingDeclaration(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (
      (ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at) || ts.isClassDeclaration(at)) &&
      at.name !== undefined &&
      ts.isIdentifier(at.name)
    ) {
      return at.name.text;
    }
    if (
      (ts.isVariableDeclaration(at) || ts.isPropertyAssignment(at)) &&
      ts.isIdentifier(at.name) &&
      at.initializer !== undefined &&
      (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))
    ) {
      return at.name.text;
    }
  }
  return "(top level)";
}

/** The innermost named function or method around `node`, as `enclosingDeclaration` names it, without classes. */
function functionAround(node: ts.Node): string {
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (
      (ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) &&
      at.name !== undefined &&
      ts.isIdentifier(at.name)
    ) {
      return at.name.text;
    }
    if (
      (ts.isVariableDeclaration(at) || ts.isPropertyAssignment(at)) &&
      ts.isIdentifier(at.name) &&
      at.initializer !== undefined &&
      (ts.isArrowFunction(at.initializer) || ts.isFunctionExpression(at.initializer))
    ) {
      return at.name.text;
    }
  }
  return "(top level)";
}

/** The names a rejection is bound to around `node`: a catch clause's, and a `.catch` or `.then` rejection handler's. */
function caughtNames(node: ts.Node): Set<string> {
  const names = new Set<string>();
  for (let at: ts.Node | undefined = node.parent; at !== undefined; at = at.parent) {
    if (ts.isCatchClause(at) && at.variableDeclaration !== undefined && ts.isIdentifier(at.variableDeclaration.name)) {
      names.add(at.variableDeclaration.name.text);
    }
    if (
      (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) &&
      ts.isCallExpression(at.parent) &&
      ts.isPropertyAccessExpression(at.parent.expression) &&
      ["catch", "then"].includes(at.parent.expression.name.text)
    ) {
      const index = at.parent.arguments.indexOf(at);
      if (index === (at.parent.expression.name.text === "catch" ? 0 : 1)) {
        for (const parameter of at.parameters) if (ts.isIdentifier(parameter.name)) names.add(parameter.name.text);
      }
    }
  }
  return names;
}

const PROVIDER_TEXT_MEMBERS = new Set(["message", "stack", "name", "detail", "fixStatement"]);
const PROVIDER_SENTENCE_MEMBERS = new Set(["unavailable", "sampledFrom", "needsConfiguration"]);

/**
 * Each provider method whose answer carries sentences in the provider's words, and the core scrubs a declaration that
 * reads it calls to answer them: the object reads', a monitoring answer's panel errors, whether read from the provider
 * or through the monitoring facade's dashboard read, a maintenance answer's message,
 * a maintenance preview's sentences, and a key page's skipped reason and read outcome.
 */
const SENTENCE_ANSWERS: Readonly<Record<string, readonly string[]>> = {
  countObjects: ["scrubKindCounts"],
  describeObject: ["scrubObjectDetail"],
  describeObjects: ["scrubObjectDetail"],
  readObjectSource: ["scrubSourceDocument"],
  getMonitoringData: ["scrubMonitoringData"],
  readDashboard: ["scrubMonitoringData"],
  runMaintenance: ["scrubMaintenanceResult"],
  previewMaintenance: ["scrubMaintenancePreview"],
  scanKeysPage: ["scrubKeyScanPage"],
};

/** What the tests ask of one source file, read from its syntax tree in one walk; the tree itself is not kept. */
type Census = {
  /** Every `new <Class>(...)`, by class name, as "file: declaration". */
  constructions: Map<string, string[]>;
  /** Every name the file uses as an identifier, a comment never counting. */
  identifiers: Set<string>;
  /**
   * Every read of a provider's text, as "file: declaration: read": a text member of a caught error, of an `error` or
   * `refusal` property or of a `refusal`; any `warnings`; any `unavailable`, `sampledFrom` or `needsConfiguration` sentence and a
   * `truncated.reason`; a read of a provider method whose answer carries the provider's sentences (`SENTENCE_ANSWERS`);
   * the error a `logger.error` line is given; the error `createErrorResponse` renders, marked `, scrub` when its context
   * names the connection's scrub.
   */
  providerTextReads: string[];
  /**
   * Every log line (`logger.<level>` or `console.<method>`) that renders a value the code around it caught: a catch
   * clause's binding, a `.catch` or `.then` rejection handler's parameter, or a settled rejection's `reason`; marked
   * `, scrub` when it is the error `withholdProviderError` withholds. As "file: declaration: callee(value)".
   */
  caughtLogs: string[];
  /** The functions and methods each named function or method calls, as a function or as a method. */
  calls: Map<string, Set<string>>;
};

/** Whether `node` is the error a call of `withholdProviderError` is given, its second argument. */
function withheldArgument(node: ts.Node): boolean {
  const call = node.parent;
  return (
    ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === "withholdProviderError" &&
    call.arguments[1] === node
  );
}

/**
 * The caught values a log call renders, each found once: an identifier a rejection is bound to around the call that is
 * not a member's name (`x.error`) or a property's name (`{ error: ... }`; a shorthand `{ error }` renders it), and a
 * settled rejection's `reason`. A value found is not walked further.
 */
function caughtValues(call: ts.CallExpression, source: ts.SourceFile): string[] {
  const caught = caughtNames(call);
  const values: string[] = [];
  const visit = (node: ts.Node) => {
    const memberName = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
    const propertyName = ts.isPropertyAssignment(node.parent) && node.parent.name === node;
    if (
      (ts.isIdentifier(node) && caught.has(node.text) && !memberName && !propertyName) ||
      (ts.isPropertyAccessExpression(node) && node.name.text === "reason")
    ) {
      values.push(`${node.getText(source)}${withheldArgument(node) ? ", scrub" : ""}`);
      return;
    }
    node.forEachChild(visit);
  };
  for (const argument of call.arguments) visit(argument);
  return values;
}

/** Whether a `createErrorResponse` context is an object literal that names a `scrub`, assigned or shorthand. */
function givenScrub(context: ts.Expression | undefined): boolean {
  return (
    context !== undefined &&
    ts.isObjectLiteralExpression(context) &&
    context.properties.some(
      (property) =>
        (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) &&
        ts.isIdentifier(property.name) &&
        property.name.text === "scrub",
    )
  );
}

async function scan(file: string, text: string): Promise<Census> {
  const [source] = await parseAll([{ file, text }]);
  return scanSource(file, source);
}

/** The census of one parsed source file, as `scan` takes it. */
function scanSource(file: string, source: ts.SourceFile): Census {
  const found: Census = {
    constructions: new Map(),
    identifiers: new Set(),
    providerTextReads: [],
    caughtLogs: [],
    calls: new Map(),
  };
  const at = (node: ts.Node, read: string) => found.providerTextReads.push(`${file}: ${functionAround(node)}: ${read}`);
  const visit = (node: ts.Node) => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const className = node.expression.text;
      found.constructions.set(className, [
        ...(found.constructions.get(className) ?? []),
        `${file}: ${enclosingDeclaration(node)}`,
      ]);
    }
    if (ts.isIdentifier(node)) found.identifiers.add(node.text);
    if (ts.isPropertyAccessExpression(node)) {
      const member = node.name.text;
      const owner = node.expression;
      if (
        PROVIDER_TEXT_MEMBERS.has(member) &&
        ((ts.isIdentifier(owner) && (caughtNames(node).has(owner.text) || owner.text === "refusal")) ||
          (ts.isPropertyAccessExpression(owner) && ["error", "refusal"].includes(owner.name.text)))
      ) {
        at(node, owner.getText(source) + "." + member);
      }
      if (member === "warnings") at(node, owner.getText(source) + ".warnings");
      // The sentences a provider writes on its inventory answers: a refused count or index read, a sampled count, a
      // bounded description.
      if (
        PROVIDER_SENTENCE_MEMBERS.has(member) ||
        (member === "reason" && ts.isPropertyAccessExpression(owner) && owner.name.text === "truncated")
      ) {
        at(node, owner.getText(source) + "." + member);
      }
      // A provider method whose answer carries the provider's sentences. A `typeof provider.x` type query is an entity
      // name, not a property access, so it is not recorded.
      if (Object.hasOwn(SENTENCE_ANSWERS, member)) at(node, owner.getText(source) + "." + member);
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.expression.getText(source) === "logger" &&
        callee.name.text === "error" &&
        node.arguments[1] !== undefined
      ) {
        at(node, `logger.error(${node.arguments[1].getText(source)})`);
      }
      if (ts.isPropertyAccessExpression(callee) && ["logger", "console"].includes(callee.expression.getText(source))) {
        const line = callee.getText(source);
        for (const value of caughtValues(node, source)) {
          found.caughtLogs.push(`${file}: ${functionAround(node)}: ${line}(${value})`);
        }
      }
      if (ts.isIdentifier(callee) && callee.text === "createErrorResponse" && node.arguments[0] !== undefined) {
        at(
          node,
          `createErrorResponse(${node.arguments[0].getText(source)}${givenScrub(node.arguments[1]) ? ", scrub" : ""})`,
        );
      }
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : undefined;
      if (name !== undefined) {
        const declaration = functionAround(node);
        found.calls.set(declaration, (found.calls.get(declaration) ?? new Set()).add(name));
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

const FILES = await (async () => {
  const files = SOURCE_ROOTS.flatMap(sourceFiles);
  const sources = await parseAll(files.map((file) => ({ file, text: readFileSync(join(ROOT, file), "utf8") })));
  return files.map((file, index) => ({ file, census: scanSource(file, sources[index]) }));
})();

const CENSUS = new Map(FILES.map(({ file, census }) => [file, census]));

/** The census of `file`, which must be a source file under one of the roots. */
function censusOf(file: string): Census {
  const found = CENSUS.get(file);
  if (found === undefined) throw new Error(`${file} is not a source file under ${SOURCE_ROOTS.join(" or ")}`);
  return found;
}

/** The constructions of `className` in the source files `where` keeps, every one by default. */
function constructed(className: string, where: (file: { file: string }) => boolean = () => true): string[] {
  return FILES.filter(where).flatMap(({ census }) => census.constructions.get(className) ?? []);
}

describe("control 3.43: who wrote a refusal", () => {
  test("the scan finds a construction and not a comment naming one", async () => {
    const planted = [
      "// new ExecutionProfileError('x', 'UNSUPPORTED_PROFILE')",
      "/** new ExecutionProfileError */",
      "function acquire() { throw new ExecutionProfileError('x', 'UNSUPPORTED_PROFILE'); }",
    ].join("\n");
    expect((await scan("planted.ts", planted)).constructions.get("ExecutionProfileError")).toEqual([
      "planted.ts: acquire",
    ]);
  });

  test("no module but the answer of a package's raised kind constructs a plain ExecutionProfileError", () => {
    expect(constructed("ExecutionProfileError")).toEqual([PACKAGE_KIND_ANSWER]);
  });

  test("only the read allowance, the host's answer of a refusal it handed a package and the answer of a package's raised kind construct a RefusedBeforeSendError, and only that answer an OffsetUnsupportedError", () => {
    expect(constructed("RefusedBeforeSendError")).toEqual([PACKAGE_KIND_ANSWER]);
    // The host's answer rebuilds the ledger's own refusal from its record, in the sentence the ledger raised.
    expect(
      constructed("ReadAllowanceExceededError").every(
        (finding) => finding.startsWith(`${READ_ALLOWANCE}: `) || finding === PACKAGE_READ_ALLOWANCE_ANSWER,
      ),
    ).toBe(true);
    expect(constructed("ReadAllowanceExceededError")).toContain(PACKAGE_READ_ALLOWANCE_ANSWER);
    expect(constructed("ReadAllowanceExceededError").length).toBeGreaterThan(0);
    expect(constructed("OffsetUnsupportedError")).toEqual([PACKAGE_KIND_ANSWER]);
  });

  test("only the accessor's refusal of a package session's offset and the host's page writer's refusal of an offset on a statement it did not bound construct a StudioOffsetRefusal", () => {
    expect(constructed("StudioOffsetRefusal").sort()).toEqual([
      `${join("src", "lib", "db", "host-paging.ts")}: unwrittenOffsetRefusal`,
      `${providerHost("access.ts")}: notOfferedError`,
    ]);
  });

  test("no module but the answer of a package's raised kind constructs a provider's budget refusal class", () => {
    for (const className of [
      "RowBudgetRefusal",
      "ByteBudgetRefusal",
      "TimeBudgetRefusal",
      "CutValueRefusal",
      "SerialisedResultRefusal",
    ]) {
      expect(constructed(className)).toEqual([PACKAGE_KIND_ANSWER]);
    }
  });

  test("the core read path constructs no plain QueryError, and its row and byte refusals are Studio's own", () => {
    const corePath = (file: { file: string }) => file.file === READ_ONLY_STATEMENT;
    expect(constructed("QueryError", corePath)).toEqual([]);
    expect(constructed("StudioRowBudgetRefusal", corePath)).toEqual([`${READ_ONLY_STATEMENT}: sharedRowRefusal`]);
    expect(constructed("StudioByteBudgetRefusal", corePath)).toEqual([`${READ_ONLY_STATEMENT}: sharedByteRefusal`]);
  });

  test("the agent tool layer constructs a TimeoutError only as Studio's own", () => {
    const agentLayer = (file: { file: string }) => file.file.startsWith(join("src", "lib", "agent") + sep);
    expect(constructed("TimeoutError", agentLayer)).toEqual([]);
    expect(constructed("StudioTimeoutRefusal", agentLayer)).toEqual([
      // The statistics read's own time limit, built by the `timeRefusal` of the grant it hands
      // `runComposedSessionStatement`.
      `${join("src", "lib", "agent", "tools.ts")}: timeRefusal`,
    ]);
  });

  test("only the core scrub constructs a ProviderTextWithheldError", () => {
    const found = constructed("ProviderTextWithheldError");
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((finding) => finding.startsWith(`${PROVIDER_TEXT}: `))).toBe(true);
  });
});

/**
 * The paths the census covers: the agent and MCP, and the core read path they share; every database
 * route, the object routes' and the maintenance routes' shared handlers, the fleet health check and the shared steps behind them (the caller
 * facades among them), the query events those routes record, the provider factory's log lines, and the VS Code
 * extension's backend child.
 */
const PROVIDER_TEXT_PATHS = [
  join("src", "lib", "agent"),
  join("src", "lib", "mcp"),
  join("src", "app", "api", "agent"),
  join("src", "app", "api", "mcp"),
  join("src", "lib", "db", "operations", "read-only-statement.ts"),
  join("src", "app", "api", "db"),
  join("src", "app", "api", "admin", "fleet-health"),
  join("src", "lib", "api", "object-route.ts"),
  join("src", "lib", "api", "maintenance-route.ts"),
  join("src", "lib", "api", "editor-query.ts"),
  join("src", "lib", "api", "read-only-execute.ts"),
  join("src", "lib", "api", "editor-provider.ts"),
  join("src", "lib", "api", "object-profile.ts"),
  join("src", "lib", "api", "editor-transaction.ts"),
  join("src", "lib", "api", "object-tree.ts"),
  join("src", "lib", "api", "provider-maintenance.ts"),
  join("src", "lib", "api", "provider-monitoring.ts"),
  join("src", "lib", "provider-host"),
  join("src", "lib", "api", "one-shot-session.ts"),
  join("src", "lib", "api", "test-connection.ts"),
  join("src", "lib", "api", "connection-containers.ts"),
  join("src", "lib", "api", "connection-paste.ts"),
  join("src", "lib", "query-events"),
  join("src", "lib", "db", "factory.ts"),
  join("src", "lib", "db", "inventory-scan.ts"),
  join("vscode-extension", "src", "backend", "handlers.ts"),
];

function pathFiles(path: string): string[] {
  return statSync(join(ROOT, path)).isDirectory() ? sourceFiles(path) : [path];
}

const agent = (...path: string[]) => join("src", "lib", "agent", ...path);
const mcp = (...path: string[]) => join("src", "lib", "mcp", ...path);
const api = (...path: string[]) => join("src", "app", "api", "agent", ...path);
const dbRoute = (...path: string[]) => join("src", "app", "api", "db", ...path, "route.ts");
const objectRoute = join("src", "lib", "api", "object-route.ts");
const maintenanceRoute = join("src", "lib", "api", "maintenance-route.ts");
const fleetHealth = join("src", "app", "api", "admin", "fleet-health", "route.ts");
const recordedRun = join("src", "lib", "query-events", "recorded-run.ts");
const editorQuery = join("src", "lib", "api", "editor-query.ts");
const readOnlyExecute = join("src", "lib", "api", "read-only-execute.ts");
const objectProfile = join("src", "lib", "api", "object-profile.ts");
const editorProvider = join("src", "lib", "api", "editor-provider.ts");
const providerHost = (...path: string[]) => join("src", "lib", "provider-host", ...path);
const oneShotSession = join("src", "lib", "api", "one-shot-session.ts");
const testConnectionCore = join("src", "lib", "api", "test-connection.ts");
const connectionContainersCore = join("src", "lib", "api", "connection-containers.ts");
const routeEvents = join("src", "lib", "query-events", "route-events.ts");
const childHandlers = join("vscode-extension", "src", "backend", "handlers.ts");
const factory = join("src", "lib", "db", "factory.ts");
const sessionBacked = join("src", "lib", "provider-host", "session-backed-provider.ts");

/** Every crossing of provider text on the covered paths, and the core function each calls: one row per call. */
const CROSSINGS: readonly (readonly [file: string, declaration: string, callee: string])[] = [
  [agent("tools.ts"), "runTextScrub", "connectionTextScrub"],
  [agent("tools.ts"), "readObjectInventoryForGrounding", "runTextScrub"],
  [agent("tools.ts"), "runCuratedRead", "runTextScrub"],
  [agent("tools.ts"), "runAuditedAgentCall", "runTextScrub"],
  [agent("tools.ts"), "runAuditedAgentCall", "scrubProviderText"],
  [agent("tools.ts"), "runAuditedAgentCall", "withScrubbedWarnings"],
  [agent("tools.ts"), "runAuditedAgentCall", "fenceProviderText"],
  [agent("tools.ts"), "unreadPartRule", "scrubProviderText"],
  [agent("inventory-walk.ts"), "walkObjectInventory", "providerSentence"],
  [agent("inventory-walk.ts"), "count", "providerSentence"],
  [agent("inventory-walk.ts"), "describe", "providerSentence"],
  [agent("inventory-walk.ts"), "putInPlace", "providerSentence"],
  [agent("investigation.ts"), "describeSettled", "scrubProviderText"],
  [agent("context-snapshot.ts"), "scrubSnapshotSentences", "scrubProviderText"],
  [agent("investigation.ts"), "describeSettled", "fenceProviderText"],
  // What the model wrote, which can repeat a secret a provider text held: a turn's text, and its words to a tool.
  [agent("answer-text.ts"), "release", "scrubProviderText"],
  [agent("model-words.ts"), "words", "scrubProviderText"],
  [agent("runtime.ts"), "driveAgentRun", "withholdProviderError"],
  [agent("runtime.ts"), "driveAgentRunOutcome", "connectionTextScrub"],
  // A provider package's own profile refusal sentence, recorded on the run's ending under its record's grant of its own
  // words (`packageRefusalSentence`), through core's scrub of the run's connection.
  [agent("runtime.ts"), "packageRefusalSentence", "scrubProviderText"],
  [api("runs", "route.ts"), "POST", "connectionTextScrub"],
  [api("runs", "[runId]", "results", "[resultId]", "read", "route.ts"), "POST", "connectionTextScrub"],
  [mcp("context.ts"), "mcpTextScrub", "connectionTextScrub"],
  [mcp("output.ts"), "engineMessage", "scrubProviderText"],
  [mcp("tools", "run-statement.ts"), "execute", "textScrub"],
  [mcp("tools", "run-statement.ts"), "failureAnswer", "scrubProviderText"],
  [mcp("tools", "run-statement.ts"), "failureAnswer", "providerTextError"],
  [mcp("tools", "run-statement.ts"), "profileRefusal", "scrubProviderText"],
  [mcp("tools", "run-statement.ts"), "profileRefusal", "providerTextError"],
  [mcp("tools", "run-statement.ts"), "statementFailure", "providerTextError"],
  [mcp("tools", "run-statement.ts"), "executeOpened", "withScrubbedWarnings"],
  [mcp("tools", "inspect-schema.ts"), "inspectSchema", "textScrub"],
  [mcp("tools", "inspect-schema.ts"), "inspectSchema", "scrubProviderText"],
  [mcp("tools", "inspect-schema.ts"), "inspectTable", "engineMessage"],
  // A provider package's sentence in a schema answer and its failure reach the client by its record's grant of its own
  // words (`providerSentence`, `packageFailureAnswer` in src/lib/api/package-errors.ts, each through core's scrub).
  [mcp("tools", "inspect-schema.ts"), "inspectTable", "providerSentence"],
  [mcp("tools", "inspect-schema.ts"), "packageAnswer", "packageFailureAnswer"],
  [mcp("tools", "inspect-schema.ts"), "packageAnswer", "providerTextError"],
  [dbRoute("query"), "POST", "connectionTextScrub"],
  [dbRoute("multi-query"), "POST", "connectionTextScrub"],
  [dbRoute("multi-query"), "runStatement", "withScrubbedWarnings"],
  [dbRoute("multi-query"), "statementError", "withholdProviderError"],
  [dbRoute("schema-migration"), "POST", "connectionTextScrub"],
  [dbRoute("transaction"), "POST", "connectionTextScrub"],
  [dbRoute("transaction"), "runScriptInTransaction", "withholdProviderError"],
  [dbRoute("transaction"), "eventError", "withheldProviderError"],
  [dbRoute("transaction"), "rollBackOnProvider", "withholdProviderError"],
  [dbRoute("test-connection"), "POST", "connectionTextScrub"],
  [oneShotSession, "withOneShotSession", "connectionTextScrub"],
  [testConnectionCore, "testConnection", "connectionTextScrub"],
  [testConnectionCore, "test", "scrubProviderWarnings"],
  [testConnectionCore, "healthFailureSentence", "withheldProviderError"],
  [testConnectionCore, "packageCheckCautions", "withholdProviderError"],
  [dbRoute("connection-containers"), "POST", "connectionTextScrub"],
  [connectionContainersCore, "connectionContainers", "connectionTextScrub"],
  // A provider package's warnings reach the client by its record's grant of its own words, a statement's page and a
  // unit of the editor's script alike: through core's scrub, or only as Studio's count sentence, each logged through
  // core's scrub (`packageWarnings` in src/lib/api/package-errors.ts, which calls `scrubProviderWarnings`).
  [editorQuery, "packagePageBody", "packageWarningsByGrant"],
  [editorQuery, "packageWarningsByGrant", "scrubProviderWarnings"],
  [editorQuery, "packageWarningsByGrant", "packageWarnings"],
  // A provider package's read-only statement session: its failure is a statement failure in the words its record
  // grants, its warnings as the editor's are, each through core's scrub of the connection over every field the
  // package receives.
  [editorProvider, "readOnlyStatementSession", "connectionTextScrub"],
  [readOnlyExecute, "packageAnswer", "packageStatementFailure"],
  [readOnlyExecute, "readOnlySessionPage", "scrubProviderWarnings"],
  [readOnlyExecute, "readOnlySessionPage", "packageWarnings"],
  [routeEvents, "failure", "connectionTextScrub"],
  [routeEvents, "failure", "withheldProviderError"],
  [recordedRun, "runRecorded", "withheldProviderError"],
  [dbRoute("cancel"), "POST", "connectionTextScrub"],
  [dbRoute("health"), "POST", "connectionTextScrub"],
  [dbRoute("pool-stats"), "POST", "connectionTextScrub"],
  [dbRoute("provider-meta"), "POST", "connectionTextScrub"],
  [dbRoute("monitoring"), "POST", "connectionTextScrub"],
  [dbRoute("monitoring"), "POST", "scrubMonitoringData"],
  [maintenanceRoute, "handleMaintenanceRequest", "connectionTextScrub"],
  [dbRoute("maintenance"), "POST", "scrubMaintenanceResult"],
  [dbRoute("maintenance", "preview"), "POST", "scrubMaintenancePreview"],
  [dbRoute("keys", "scan"), "POST", "scrubKeyScanPage"],
  [dbRoute("statement", "analyze"), "POST", "connectionTextScrub"],
  [dbRoute("profile"), "POST", "connectionTextScrub"],
  [objectProfile, "reasonOf", "withheldProviderError"],
  [fleetHealth, "POST", "connectionTextScrub"],
  [fleetHealth, "POST", "withheldProviderError"],
  [objectRoute, "handleObjectRequest", "connectionTextScrub"],
  // The failure of an object route's request, before its response and after it began: rendered under the scrub the
  // handler took of the resolved connection.
  [objectRoute, "failureResponse", "createErrorResponse"],
  [dbRoute("objects", "content"), "stat", "providerSentence"],
  [dbRoute("objects", "counts"), "POST", "scrubKindCounts"],
  [dbRoute("objects", "describe"), "POST", "scrubObjectDetail"],
  [dbRoute("objects", "inventory"), "POST", "scrubObjectDetail"],
  [dbRoute("objects", "inventory"), "POST", "providerSentence"],
  [dbRoute("objects", "source"), "POST", "scrubSourceDocument"],
  // A provider package's object edit: its sentences under the record's grant of its words, its failures withheld.
  [dbRoute("objects", "edit-plan"), "packagePlan", "readObjectEditRefusal"],
  [dbRoute("objects", "edit-plan"), "packagePlan", "readObjectEditPlan"],
  [dbRoute("objects", "edit-apply"), "comparedApply", "withholdProviderError"],
  // A provider package's upload whose outcome is not known: its error withheld for the log, Studio's sentence answered.
  [dbRoute("objects", "upload"), "recordedWrite", "withholdProviderError"],
  [dbRoute("objects", "edit-apply"), "packageWords", "readObjectEditOutcome"],
  [dbRoute("objects", "edit-apply"), "grantedCode", "recordedProviderCode"],
  // A provider package's paste reading: its notices and cautions through core's scrub of the secret fields it read, for
  // the web's paste route and the extension's child alike.
  [join("src", "lib", "api", "connection-paste.ts"), "withheldSentences", "connectionTextScrub"],
  [join("src", "lib", "api", "connection-paste.ts"), "withheldSentences", "scrubProviderText"],
  [childHandlers, "runQuery", "providerTextScrub"],
  [childHandlers, "answeringFor", "providerTextScrub"],
  [childHandlers, "answeringFor", "toResponseError"],
  [childHandlers, "treeWords", "providerTextScrub"],
  [childHandlers, "countObjects", "scrubKindCounts"],
  [childHandlers, "describeObject", "scrubObjectDetail"],
  [childHandlers, "toResponseError", "withheldProviderError"],
  [childHandlers, "toResponseError", "withWithheldText"],
  // The published library's session-backed provider answers each sentence a package writes in an answer as the route of
  // that call answers it, under the record's grant of its words, each through core's scrub of the connection.
  [sessionBacked, "countObjects", "scrubKindCounts"],
  [sessionBacked, "describeObject", "scrubObjectDetail"],
  [sessionBacked, "describeObjects", "scrubObjectDetail"],
  [sessionBacked, "describeObjects", "providerSentence"],
  [sessionBacked, "readObjectSource", "scrubSourceDocument"],
  [sessionBacked, "scanKeysPage", "scrubKeyScanPage"],
  [sessionBacked, "getMonitoringData", "scrubMonitoringData"],
  [sessionBacked, "getOverview", "scrubOverview"],
  [sessionBacked, "getPerformanceMetrics", "providerSentence"],
  [sessionBacked, "runMaintenance", "scrubMaintenanceResult"],
  [sessionBacked, "previewMaintenance", "scrubMaintenancePreview"],
  [sessionBacked, "testConnectionWarnings", "scrubProviderWarnings"],
  [factory, "releaseTunnelOfUnopenedProvider", "withholdProviderError"],
  [factory, "withOneShotTunnel", "providerTextScrub"],
  [factory, "withEngineOneShotTunnel", "withholdProviderError"],
  [factory, "openCachedSession", "connectionTextScrub"],
];

/**
 * The reason the inventory's shared scan (src/lib/db/inventory-scan.ts) and the library's schema read are no crossing of
 * their own: the scan hands each detail and the provider's column bound on as it was answered, and each caller scrubs
 * them, the inventory route through its POST crossings and `readSchemaObjects` through the session-backed provider's
 * own describeObjects crossings.
 */
const INVENTORY_SCAN_HANDED_ON =
  "a describeObjects answer handed on as answered: the inventory route's POST crossings scrub it, and the session-backed provider's describeObjects crossings scrub it before readSchemaObjects reads it";

/** The reason a read of an inventory snapshot's provider sentence is no crossing of its own. */
const SNAPSHOT_SENTENCE =
  "a snapshot's provider sentence: the walk (inventory-walk.ts) read it under the record's grant of its words at the capture, scrubSnapshotSentences before a prompt";

/**
 * The reason the server engine catalog's refusal of a connection's type is no provider text: `servedEngineRefusal`
 * (src/lib/db/server-catalog.ts) writes each of its sentences, quoting only the type the operator's seed entry gave
 * and the closed refusal codes, and no package's code runs to build one.
 */
const ENGINE_CATALOG_REFUSAL =
  "the server engine catalog's refusal of a connection's type, Studio's sentence naming only the operator's type and the closed refusal codes";

/**
 * The reason a listed connection's `unavailable` sentence is no provider text: `McpConnectionContext.unavailable`
 * (src/lib/mcp/context.ts) answers a seed's sentence from src/lib/mcp/availability.ts, and a user's own connection's
 * from the owner's sentences or the refusal the stored resolve's check wrote (#3632); no package's code runs to build
 * one.
 */
const LISTED_UNAVAILABLE =
  "Studio's sentence why no MCP open can serve a listed connection: a seed's from availability.ts, a user's own connection's from the owner's sentences or the stored resolve's refusal";

/**
 * The reason the refusal an MCP listing keeps for a user's own connection is no provider text: `ownTicked`
 * (src/lib/mcp/context.ts) keeps only the documented refusals of the stored resolve's check (`checkOwnConnection`),
 * a SeedConnectionError in Studio's words or the server engine catalog's refusal of the record's type, and rethrows
 * any other error; the check runs no package's code.
 */
const OWN_CONNECTION_REFUSAL =
  "the stored resolve's documented refusal of a user's own connection: Studio's SeedConnectionError sentence or the server engine catalog's refusal of its type";

/**
 * The reason the value a provider package's entry threw at its import at boot is logged without the one scrub: the
 * scrub withholds the credentials of the connection a provider was handed, and at boot no connection exists and none
 * has reached a package, so there is nothing for it to withhold. The package runs in Studio's process with the
 * operator's trust (DESIGN section 0) and writes to the same log itself, so the line is the operator's record of their
 * own package's failure.
 */
const PACKAGE_IMPORT_FAILURE =
  "the value a provider package's entry threw at its import at boot, before any connection exists, so it holds no connection's credential for the one scrub to withhold; logged for the operator who installed the package";

/**
 * Every read of such a text on the three paths outside a recorded crossing, each with the reason it is not a
 * provider's text, is one a crossing already scrubbed, or is one no connection's credential can be in.
 */
const NOT_PROVIDER_TEXT: Readonly<Record<string, string>> = {
  [`${providerHost("package-functions.ts")}: logFailure: logger.error(named)`]:
    "Studio's own names of a package function's failure, its request reader's among them: its engine, its slot and Studio's word for how it failed",
  [`${agent("model-tuning", "index.ts")}: readOperatorDocument: error.message`]: "an operator document's parse error",
  [`${agent("tools.ts")}: resultText: result.warnings`]:
    "a stored result's warnings, which runAuditedAgentCall scrubbed (withScrubbedWarnings) before the store took them",
  [`${agent("inventory-objects.ts")}: unlistedInventoryReason: kinds[0].unavailable`]: SNAPSHOT_SENTENCE,
  [`${agent("inventory-objects.ts")}: unlistedInventoryReason: kind.unavailable`]: SNAPSHOT_SENTENCE,
  [`${agent("inventory-objects.ts")}: inventoryGaps: kind.unavailable`]: SNAPSHOT_SENTENCE,
  [`${agent("context-snapshot.ts")}: fingerprintInventory: table.indexes.unavailable`]: SNAPSHOT_SENTENCE,
  [`${agent("context-snapshot.ts")}: inventoryNotes: kind.unavailable`]: SNAPSHOT_SENTENCE,
  [`${agent("context-snapshot.ts")}: inventoryNotes: kind.sampledFrom`]: SNAPSHOT_SENTENCE,
  [`${agent("context-snapshot.ts")}: renderOperationsTable: table.indexes.unavailable`]: SNAPSHOT_SENTENCE,
  [`${agent("languages", "declared-verifiers.ts")}: declaredGoalRule: shortfalls.unavailable`]:
    "a curated reading's declared shortfall id, its language data's under the register's review, never an engine's word",
  [`${agent("model-adapter.ts")}: createAgentModel: error.message`]: "an LLM provider configuration error",
  [`${agent("model-adapter.ts")}: untakenEffortError: error.message`]: "the model SDK's request preparation failing",
  [`${agent("provider-registry.ts")}: openAIResponsesRequestWarnings: prepared.warnings`]: "the model SDK's warnings",
  [`${agent("provider-registry.ts")}: openAIResponsesReasoningWarnings: prepared.warnings`]: "the model SDK's warnings",
  [`${agent("run-service.ts")}: releaseDrive: logger.error(error)`]: "the run ledger's own failure",
  [`${agent("run-service.ts")}: end: logger.error(error)`]: "the run ledger's own failure",
  [`${agent("investigation.ts")}: describeSettled: refusal.detail`]: "Studio's own not-sent and unavailable sentences",
  [`${agent("investigation.ts")}: takeTurn: error.message`]: "an LLM stream error",
  [`${agent("capability-gate.ts")}: admitAgentModel: error.name`]: "an LLM probe error's class",
  [`${agent("column-values.ts")}: readValues: error.name`]:
    "the name of a class core constructs, which Studio's log says in place of the error's text",
  [`${agent("runtime.ts")}: recordDriveFailure: logger.error(recordingError)`]: "the run ledger's own failure",
  [`${agent("tools.ts")}: readCatalogForGrounding: outcome.refusal.message`]:
    "a refusal the funnel already scrubbed, read only to decide a catalog retry",
  [`${agent("catalog-reading.ts")}: unreadReason: outcome.refusal.message`]:
    "a refusal the funnel already scrubbed, kept as the reason of an unread catalog part, which scrubSnapshotSentences scrubs before a prompt",
  [`${agent("tools.ts")}: runReadQueryTool: refusal.message`]: "the language reader's own refusal, Studio's",
  [`${agent("plan-draft-request-check.ts")}: planDraftRequestReader: refusal.message`]:
    "the language reader's own refusal, handed to the scrub its caller passes (recordPlanStatement's scrubProviderText)",
  [`${agent("resume-sweep.ts")}: runResumeSweepOnce: logger.error(error)`]:
    "a drive's failure, which driveAgentRun already withheld",
  [`${mcp("output.ts")}: recordOrRefuse: logger.error(redactError(error))`]: "the audit sink's own failure",
  [`${mcp("preprocess.ts")}: meter: logger.error(auditError)`]: "the audit sink's own failure",
  [`${dbRoute("objects", "edit-apply")}: recordOutcome: logger.error(auditError)`]: "the audit sink's own failure",
  [`${dbRoute("objects", "upload")}: emitOutcome: logger.error(auditError)`]: "the audit sink's own failure",
  [`${dbRoute("schema-migration")}: recordOutcome: logger.error(auditError)`]: "the audit sink's own failure",
  [`${mcp("preprocess.ts")}: meter: createErrorResponse(new RateLimitError(decision.retryAfterSeconds))`]:
    "Studio's rate limit",
  [`${mcp("preprocess.ts")}: recordInvalidArguments: logger.error(auditError)`]: "the audit sink's own failure",
  [`${mcp("context.ts")}: resolvedSecrets: logger.error(redactError(error))`]:
    "a Vault error, read before any provider",
  [`${mcp("context.ts")}: load: logger.error(redactError(error))`]: "the seed file's own error",
  [`${mcp("tools", "run-statement.ts")}: build: raw.warnings`]: "a result executeOpened scrubbed before resultOf",
  [`${join("src", "lib", "api", "editor-transaction.ts")}: readTransactionState: read.error.message`]:
    "the accessor's own sentence for a state read the host stopped waiting for or refused before the call, Studio's: no provider text reaches it",
  [`${providerHost("core", "console.ts")}: runExecute: answer.warnings`]:
    "an execute answer's warnings carried by reference into the page record, which runEditorQuery never renders",
  [`${mcp("tools", "statement-arms.ts")}: fence: refusal.message`]: "the language reader's own refusal, Studio's",
  [`${mcp("bearer.ts")}: authenticateMcpRequest: logger.error(redactError(error))`]: "the token store's own failure",
  [`${mcp("bearer.ts")}: auditMcpDenial: logger.error(auditError)`]: "the audit sink's own failure",
  [`${mcp("account-check.ts")}: mcpTokenOwnerAllowed: logger.error(error)`]: "the account store's own failure",
  [`${api("conversations", "route.ts")}: GET: createErrorResponse(error)`]: "the run ledger's own failure",
  [`${api("conversations", "[conversationId]", "route.ts")}: GET: createErrorResponse(error)`]:
    "the run ledger's own failure",
  [`${api("runs", "route.ts")}: GET: createErrorResponse(error)`]: "the run ledger's own failure",
  [`${api("runs", "route.ts")}: POST: gate.refusal.message`]: "the capability gate's own refusal, Studio's",
  [`${api("runs", "route.ts")}: POST: logger.error(error)`]:
    "a background drive's failure, which driveAgentRun withheld",
  [`${api("runs", "[runId]", "route.ts")}: DELETE: createErrorResponse(error)`]: "the run ledger's own failure",
  [`${api("runs", "[runId]", "route.ts")}: PATCH: logger.error(error)`]:
    "a background drive's failure, which driveAgentRun withheld",
  [`${api("runs", "[runId]", "route.ts")}: PATCH: error.message`]:
    "an AgentRunServiceError, the run service's own sentence",
  [`${api("runs", "[runId]", "route.ts")}: PATCH: createErrorResponse(error)`]: "the run ledger's own failure",
  [`${join("src", "app", "api", "mcp", "token", "route.ts")}: POST: logger.error(auditError)`]:
    "the audit sink's own failure",
  [`${join("src", "app", "api", "mcp", "route.ts")}: admit: logger.error(undefined)`]: "a fixed log line with no error",
  [`${dbRoute("multi-query")}: carriedChannels: source.warnings`]: "a statement result runStatement scrubbed",
  [`${editorQuery}: packagePage: held.warnings`]:
    "Studio's own sentence, that an answer goes without the texts of its rows' documents (rowsHeldWithTexts)",
  [`${dbRoute("objects", "content")}: POST: stated.unavailable`]:
    "the reason `stat` answered in the same declaration, already through providerSentence",
  [`${dbRoute("objects", "request")}: answeredRequest: error.message`]:
    "Studio's own sentence: a package's declined request (PACKAGE_REQUEST_DECLINED_SENTENCE) or PackageFunctionError's, which quotes nothing the package's function wrote",
  [`${dbRoute("sql-writing")}: POST: error.message`]:
    "Studio's own sentence: a malformed input (SqlWritingInputError), a form written in the browser (SQL_WRITTEN_IN_BROWSER_SENTENCE), or PackageFunctionError's or AgentComposedSqlError's, which quote nothing the package's function wrote or was handed",
  [`${objectProfile}: packageRequest: error.message`]:
    "Studio's own sentence: a package's declined request (PACKAGE_REQUEST_DECLINED_SENTENCE) or PackageFunctionError's, which quotes nothing the package's function wrote",
  [`${dbRoute("disconnect")}: POST: createErrorResponse(error)`]:
    "a seed resolution or unknown-provider refusal, Studio's own; removeProvider logs a provider's disconnect failure itself and never throws it",
  [`${dbRoute("disconnect")}: POST: logger.error(error)`]:
    "the provider cache's own failure; removeProvider logs a provider's disconnect failure itself and never throws it",
  [`${fleetHealth}: POST: createErrorResponse(error)`]:
    "the request body's own failure; each connection's failure is answered in its own item",
  [`${join("src", "lib", "query-events", "sink.ts")}: recordQueryEvent: logger.error(error)`]:
    "the query event builder's own refusal of an input",
  [`${childHandlers}: runTarget: error.message`]: "the run target rule's RangeError, Studio's",
  [`${childHandlers}: packageStatementOf: error.message`]:
    "Studio's own sentence for a package's declined request (PACKAGE_REQUEST_DECLINED_SENTENCE), read only off a GeneratorRefusedError",
  [`${agent("inventory-walk.ts")}: count: this.tree.countObjects`]:
    "the grounding's counts, read through the host core's tree call, whose sentences the walk reads under the record's grant of its words with providerSentence",
  [`${agent("inventory-walk.ts")}: describe: this.tree.describeObjects`]:
    "a batch read through the host core's tree call, whose sentences the walk reads field by field (describe, putInPlace) under the record's grant of its words with providerSentence",
  [`${mcp("tools", "inspect-schema.ts")}: inspectTable: tree.describeObject`]:
    "a description of which inspectTable answers only the index sentence, through engineMessage, which scrubs it",
  [`${mcp("tools", "list-connections.ts")}: listed: refusal.message`]: ENGINE_CATALOG_REFUSAL,
  [`${mcp("availability.ts")}: mcpConnectionUnavailable: refusal.message`]: ENGINE_CATALOG_REFUSAL,
  [`${mcp("context.ts")}: reachableTypes: this.unavailable`]: LISTED_UNAVAILABLE,
  [`${mcp("context.ts")}: ownTicked: error.message`]: OWN_CONNECTION_REFUSAL,
  [`${mcp("tools", "list-connections.ts")}: listed: context.unavailable`]: LISTED_UNAVAILABLE,
  [`${mcp("tools", "run-statement.ts")}: runStatement: tool.context.unavailable`]: LISTED_UNAVAILABLE,
  [`${providerHost("boot.ts")}: refusedOf: refusal.name`]:
    "a refused package's name, the identifier the providers lock and admission record it by, never an error's name",
  [`${providerHost("composed-admission.ts")}: refusedOf: refusal.name`]:
    "a refused package's name, the identifier the library's build composed it by, never an error's name",
  [`${providerHost("admission-log.ts")}: logRefusal: logger.error(cause)`]: PACKAGE_IMPORT_FAILURE,
  [`${providerHost("admission-log.ts")}: logLateSettle: logger.error(settle.cause)`]: PACKAGE_IMPORT_FAILURE,
  [`${providerHost("manifest-grants.ts")}: withManifestGrants: error.message`]:
    "the grant register's refusal of a first-party manifest's grant, Studio's lines naming each rule and pointer and no value, read before any connection exists",
  [`${providerHost("socket-egress-refusals.ts")}: recordSocketEgressRefusal: refusal.message`]:
    "core's own egress refusal sentence, read when core's socket egress service raises it, before any package holds the object",
  [`${providerHost("package-read-allowance.ts")}: recordReadAllowanceRefusal: refusal.message`]:
    "core's own read allowance sentence, read when core's ledger raises it for a package's charge, before any package holds the object",
  [`${join("src", "lib", "db", "inventory-scan.ts")}: scanInventory: reader.describeObjects`]: INVENTORY_SCAN_HANDED_ON,
  [`${join("src", "lib", "db", "inventory-scan.ts")}: scanInventory: batch.truncated.reason`]: INVENTORY_SCAN_HANDED_ON,
  [`${providerHost("schema-objects.ts")}: schemaObjects: scan.truncated.reason`]: INVENTORY_SCAN_HANDED_ON,
};

/**
 * Every factory log line that renders a caught value without `withholdProviderError`, with the reason it is no provider
 * text. A key names one line, so a second line that renders the same value in the same declaration is a finding.
 */
const FACTORY_LOG_NOT_PROVIDER_TEXT: Readonly<Record<string, string>> = {
  [`${factory}: removeProvider: logger.warn(error)`]:
    "closeSSHTunnel's AggregateError, whose name and message are Studio's (the count of forwards that failed to close and the connection id); String renders none of its inner errors",
};

describe("control 3.43: the one scrub of provider text", () => {
  test("the scan finds a provider text read, an error handed to a log line or an error response, and not a comment naming one", async () => {
    const planted = [
      "// catch (error) { error.message; logger.error('x', error); createErrorResponse(error) }",
      "function answer(result) {",
      "  try { run(); } catch (error) { logger.error('failed', error); return createErrorResponse(error); }",
      "  promise.catch((failure) => failure.message);",
      "  return [refusal.message, result.warnings, settled.error.stack];",
      "}",
      "function walk(detail, count, batch, error) {",
      "  return [detail.indexes.unavailable, count.sampledFrom, batch.truncated.reason, error.reason];",
      "}",
      "function respond(error, route, scrub) {",
      "  return [createErrorResponse(error, { route, scrub }), createErrorResponse(error, { route, scrub: scrub })];",
      "}",
      "function read(provider) { return provider.getMonitoringData(); }",
    ].join("\n");
    expect((await scan("planted.ts", planted)).providerTextReads).toEqual([
      "planted.ts: answer: logger.error(error)",
      "planted.ts: answer: createErrorResponse(error)",
      "planted.ts: answer: failure.message",
      "planted.ts: answer: refusal.message",
      "planted.ts: answer: result.warnings",
      "planted.ts: answer: settled.error.stack",
      "planted.ts: walk: detail.indexes.unavailable",
      "planted.ts: walk: count.sampledFrom",
      "planted.ts: walk: batch.truncated.reason",
      "planted.ts: respond: createErrorResponse(error, scrub)",
      "planted.ts: respond: createErrorResponse(error, scrub)",
      "planted.ts: read: provider.getMonitoringData",
    ]);
  });

  test("outside the shared auth layer only the core module reads secretForms or holdsSecretForm", () => {
    const allowed = [join("src", "lib", "db", "auth") + sep];
    const readers = FILES.filter(
      ({ file }) =>
        !allowed.some((prefix) => file.startsWith(prefix)) &&
        file !== PROVIDER_TEXT &&
        file !== join("src", "lib", "db", "utils", "server-text.ts"),
    ).filter(({ census }) => ["secretForms", "holdsSecretForm"].some((name) => census.identifiers.has(name)));
    expect(readers.map(({ file }) => file)).toEqual([]);
  });

  test("on the paths the census covers only the core module reads secretFieldValues", () => {
    const readers = PROVIDER_TEXT_PATHS.flatMap(pathFiles).filter((file) =>
      censusOf(file).identifiers.has("secretFieldValues"),
    );
    expect(readers).toEqual([]);
  });

  test("every crossing the census records calls the core function it is listed with", () => {
    const missing = CROSSINGS.filter(
      ([file, declaration, callee]) => !censusOf(file).calls.get(declaration)?.has(callee),
    ).map((row) => row.join(": "));
    expect(missing).toEqual([]);
  });

  test("every provider text read and every error rendered on those paths is a recorded crossing or classified as not provider text", () => {
    const crossings = new Set(CROSSINGS.map(([file, declaration]) => `${file}: ${declaration}`));
    const findings = PROVIDER_TEXT_PATHS.flatMap(pathFiles).flatMap((file) => censusOf(file).providerTextReads);
    const unrecorded = findings.filter((finding) => {
      const [file, declaration] = finding.split(": ");
      return !crossings.has(`${file}: ${declaration}`) && !Object.hasOwn(NOT_PROVIDER_TEXT, finding);
    });
    expect(unrecorded).toEqual([]);
    // Every classified read still exists, so the list cannot keep a reason for a read that is gone.
    const found = new Set(findings);
    expect(Object.keys(NOT_PROVIDER_TEXT).filter((entry) => !found.has(entry))).toEqual([]);
  });

  test("on those paths every createErrorResponse is given the connection's scrub or is classified as rendering no provider text", () => {
    // A crossing in the same declaration never excuses a call without the scrub: the call renders the error itself.
    const withoutScrub = PROVIDER_TEXT_PATHS.flatMap(pathFiles)
      .flatMap((file) => censusOf(file).providerTextReads)
      .filter((finding) => finding.includes(": createErrorResponse(") && !finding.endsWith(", scrub)"))
      .filter((finding) => !Object.hasOwn(NOT_PROVIDER_TEXT, finding));
    expect(withoutScrub).toEqual([]);
  });

  test("on those paths every provider read whose answer carries the provider's sentences is answered through that answer's core scrubs in the same declaration, or is classified", () => {
    const findings = PROVIDER_TEXT_PATHS.flatMap(pathFiles).flatMap((file) => censusOf(file).providerTextReads);
    const withoutTheirScrubs = findings.filter((finding) => {
      const member = Object.keys(SENTENCE_ANSWERS).find((name) => finding.endsWith(`.${name}`));
      if (member === undefined || Object.hasOwn(NOT_PROVIDER_TEXT, finding)) return false;
      const [file, declaration] = finding.split(": ");
      const calls = censusOf(file).calls.get(declaration);
      return !SENTENCE_ANSWERS[member].every((scrub) => calls?.has(scrub));
    });
    expect(withoutTheirScrubs).toEqual([]);
  });

  test("the scan finds a log line that renders a caught failure, marked when withholdProviderError withholds it", async () => {
    const planted = [
      "function closeAll(entry, settled) {",
      "  try { run(); } catch (error) {",
      '    logger.warn("x", { connectionId, error: String(error) });',
      '    logger.warn("y", { error: String(withholdProviderError(entry.scrub, error)) });',
      '    logger.error("z", error, { connectionId });',
      "  }",
      '  promise.catch((failure) => console.error("w", id, failure));',
      '  settled.forEach((close) => logger.warn("v", { error: String(close.reason) }));',
      '  logger.info("u", { error: other.error });',
      "}",
    ].join("\n");
    expect((await scan("planted.ts", planted)).caughtLogs).toEqual([
      "planted.ts: closeAll: logger.warn(error)",
      "planted.ts: closeAll: logger.warn(error, scrub)",
      "planted.ts: closeAll: logger.error(error)",
      "planted.ts: closeAll: console.error(failure)",
      "planted.ts: closeAll: logger.warn(close.reason)",
    ]);
  });

  test("every log line of the provider factory renders a failure it caught only through withholdProviderError, or is classified", () => {
    const lines = censusOf(factory).caughtLogs;
    expect(
      lines.filter((line) => !line.endsWith(", scrub)") && !Object.hasOwn(FACTORY_LOG_NOT_PROVIDER_TEXT, line)),
    ).toEqual([]);
    // Each classification names exactly one line: one that is gone keeps no reason, and a second line of the same
    // declaration, callee and value is a line of its own, which needs its own reason.
    expect(
      Object.keys(FACTORY_LOG_NOT_PROVIDER_TEXT).filter((key) => lines.filter((line) => line === key).length !== 1),
    ).toEqual([]);
  });

  test("every route that resolves a connection is on the paths the census covers", () => {
    const covered = new Set(PROVIDER_TEXT_PATHS.flatMap(pathFiles));
    const routes = FILES.filter(
      ({ file, census }) =>
        file.startsWith(join("src", "app", "api") + sep) &&
        basename(file) === "route.ts" &&
        census.identifiers.has("resolveServedConnection"),
    ).map(({ file }) => file);
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.filter((file) => !covered.has(file))).toEqual([]);
  });
});
