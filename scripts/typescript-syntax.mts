/**
 * TypeScript 7's syntax trees, for the tests and scripts that read source code as a tree.
 *
 * TypeScript 7.1 parses only through its API: `typescript/async` starts the native compiler as a child process
 * (`tsc --api`), and each parse is a request to it. Its other client, `typescript/sync`, does not start under Bun
 * (measured on Bun 1.5.0). `withSyntaxParser` starts one such process for its callback and stops it when the callback
 * settles, by returning or by throwing, so no process outlives the work that started it, and a parse after that is
 * refused. A parser has at most `REQUESTS_IN_FLIGHT` parses and syntax error reads in flight (a read of several files
 * is one), and starts the others as those settle, in the order they were asked for, so a batch of parses of any size
 * holds no more than that many files at once.
 *
 * A tree is the client's own copy: the parser releases the compiler's copy as soon as the tree arrives (the API keeps
 * a parsed file only while its lease is held), and the tree stays readable after the process stops. Its nodes are
 * those `typescript/ast` declares: walk them with `node.forEachChild(visit)` and test them with that module's guards.
 * A tree's `fileName` is the path it was parsed under, resolved against the repository root and written with `/`
 * separators, so a finding names its file by that path rather than by `fileName`.
 *
 * Four shapes of these trees catch a walker out. A hole in an array binding pattern (`[, b]`) is a binding element
 * with no name. A type in an interface's `extends` clause or a class's `implements` clause is a type reference, while
 * a class's `extends` type is an expression with type arguments, which `isTypeNode` leaves out. In a JavaScript file
 * what its JSDoc writes is part of the tree: its types, and its `@typedef` and `@import` tags as declarations that
 * `isTypeAliasDeclaration` and `isImportDeclaration` accept. The root of each such part is flagged
 * `NodeFlags.Reparsed` and every node below it `NodeFlags.JSDoc`, so a walk that does not enter a node flagged
 * `Reparsed` reads only code. And the text of a string or template literal lacks a U+FEFF at its start or right after
 * a lone surrogate, which TypeScript 7.1's client drops as it decodes the text (microsoft/TypeScript#65458).
 *
 * The syntax errors of a file are the compiler's parse errors for the text read as that file: those of a program that
 * holds the files read together, with no library and no import read, and a file's parse errors do not depend on the
 * other files of the program. The program reads those files' texts from the parser, and every other path from the disk.
 *
 * The file is an `.mts` module so that the scripts Node runs load it as an ES module, by Node's own type stripping,
 * without guessing its module type; a TypeScript importer names it `typescript-syntax.mjs`, as TypeScript resolves
 * that name to this file.
 */
import { resolve } from "node:path";
import { API, type Diagnostic, type RawCompilerOptions } from "typescript/async";
import * as ts from "typescript/ast";
import { type FileSystemCallbacks, serverFS } from "typescript/fs";

/** The repository root, which a relative path is resolved against. */
const ROOT = resolve(import.meta.dirname, "..");

/**
 * `path` resolved against the repository root and written with `/` separators: the name a parse and a syntax error read
 * both give the compiler for it. The compiler resolves a path itself too, but it leaves a Windows path rooted without a
 * drive letter, such as `/b.ts`, without one.
 */
function compilerPath(path: string): string {
  return resolve(ROOT, path).replaceAll("\\", "/");
}

/** The options of the program that reads files' syntax errors: those files alone, with no library or import read. */
const SYNTAX_PROGRAM_OPTIONS: RawCompilerOptions = { allowJs: true, noLib: true, noResolve: true, types: [] };

/**
 * The most parses and syntax error reads a parser has in flight. Sent all at once, the 2766 files of `src/` and
 * `tests/` took the API's process to 3.2 GB and this one to 1.6 GB; 32 at a time took them to 162 MB and 529 MB, in
 * less time.
 */
const REQUESTS_IN_FLIGHT = 32;

/**
 * How long a parser may wait with no progress (waiting for the compiler to start, for an in-flight request to
 * answer, or for `api.close()` to settle) before failing by name. Half the Windows per-test budget (60 s), so a
 * wedged compiler reports what it was waiting for instead of dying as a generic 60 s test timeout.
 */
const STALL_TIMEOUT_MS = 30_000;

/** The subset of `typescript/async`'s `API` that `withSyntaxParser` calls. */
type SyntaxParserApi = Pick<API, "getCanonicalFileName" | "createSourceFile" | "createProgram" | "close">;

/** Minimal shape of the spawned `tsc --api` child process on `typescript/async`'s internal `RpcClient`. */
interface CompilerProcess {
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
}

/** Observed exit status of the `tsc --api` child process. */
interface ProcessExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

function formatProcessExit(exit: ProcessExit): string {
  return `code=${exit.code ?? "null"}, signal=${exit.signal ?? "null"}`;
}

/**
 * Watches `api.client.process` (when `api` is `typescript/async`'s `API` or a compatible fake) and invokes `onExit`
 * the first time the spawned `tsc --api` child process exits.
 */
function observeCompilerProcess(api: SyntaxParserApi, onExit: (exit: ProcessExit) => void): void {
  const client = (api as { client?: { process?: CompilerProcess } }).client;
  if (!client || typeof client !== "object" || !("process" in client)) return;
  let observed: CompilerProcess | undefined;
  const attach = (proc: CompilerProcess | undefined): void => {
    if (!proc || proc === observed || typeof proc.once !== "function") return;
    observed = proc;
    proc.once("exit", (code, signal) => onExit({ code, signal }));
  };
  attach(client.process);
  if (Object.getOwnPropertyDescriptor(client, "process")?.configurable) {
    let current = client.process;
    Object.defineProperty(client, "process", {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: (value: CompilerProcess | undefined) => {
        current = value;
        attach(value);
      },
    });
  }
}

/** Options for `withSyntaxParser`, used by tests to exercise stall reporting. */
interface SyntaxParserOptions {
  readonly stallTimeoutMs?: number;
  readonly api?: SyntaxParserApi;
}

/** One file to parse. */
export interface SourceText {
  readonly path: string;
  readonly text: string;
  /** The syntax to read the text in; the one the path's extension names when absent. */
  readonly kind?: ts.ScriptKind;
}

/** A parser, live for the callback `withSyntaxParser` gives it to. */
export interface SyntaxParser {
  /** The tree of `text` read as the file `path`, in the syntax `kind` names or else the one the extension names. */
  parse(path: string, text: string, kind?: ts.ScriptKind): Promise<ts.SourceFile>;
  /**
   * The parse errors of `text` read as the file `path`. Two reads of one path at once are refused, since the program
   * reads the path's text from the parser.
   */
  syntaxErrors(path: string, text: string): Promise<readonly Diagnostic[]>;
  /**
   * The parse errors of each of `files`, in their order, from one program, which is cheaper than one read per file.
   * A path given twice, or being read by another call, is refused.
   */
  syntaxErrorsOf(
    files: readonly { readonly path: string; readonly text: string }[],
  ): Promise<(readonly Diagnostic[])[]>;
}

/** Starts a parser for `work` and stops it when `work` settles, with the value or the error `work` settles with. */
export async function withSyntaxParser<T>(
  work: (parser: SyntaxParser) => Promise<T>,
  parserOptions?: SyntaxParserOptions,
): Promise<T> {
  const stallTimeoutMs = parserOptions?.stallTimeoutMs ?? STALL_TIMEOUT_MS;
  /** The texts `syntaxErrors` is reading, by absolute path with `/` separators. */
  const programTexts = new Map<string, string>();
  /**
   * The text of `file` when `syntaxErrors` is reading it. A path is compared by its canonical name, which matches the
   * file system's letter case; the compiler calls this only inside a request, after the API has learnt that case.
   */
  const programText = (file: string): string | undefined => {
    const wanted = api.getCanonicalFileName(file);
    for (const [path, text] of programTexts) if (api.getCanonicalFileName(path) === wanted) return text;
    return undefined;
  };
  const fs: FileSystemCallbacks = {
    directoryExists: serverFS.useOS,
    fileExists: (file) => (programText(file) === undefined ? serverFS.useOS : true),
    getAccessibleEntries: serverFS.useOS,
    readFile: (file) => programText(file) ?? serverFS.useOS,
    realpath: serverFS.useOS,
    stat: serverFS.useOS,
    writeFile: serverFS.error,
    removeFile: serverFS.error,
  };
  const api: SyntaxParserApi = parserOptions?.api ?? new API({ cwd: ROOT, fs });
  /** How many requests are in flight, and the starts of those waiting for one of them to settle, oldest first. */
  let inFlight = 0;
  const waiting: (() => void)[] = [];
  let nextRequestId = 0;
  let sent = 0;
  let answered = 0;
  let closing = false;
  let closed = false;
  const active = new Map<number, string>();
  let phaseStart = Date.now();
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let stalledError: Error | undefined;
  let rejectStall: ((error: Error) => void) | undefined;
  let processExit: ProcessExit | undefined;

  const isStarted = (): boolean => {
    if (answered > 0) return true;
    try {
      api.getCanonicalFileName("");
      return true;
    } catch {
      return false;
    }
  };

  const pendingSummary = (): { counts: string; detail: string; exitDetail: string } => {
    const counts = `${answered}/${sent} answered, ${inFlight} in flight, ${waiting.length} queued`;
    const pending = [...active.values()].slice(0, 5).join(", ");
    const more = active.size > 5 ? `, +${active.size - 5} more` : "";
    const detail = pending ? `; pending: ${pending}${more}` : "";
    const exitDetail = processExit ? `; compiler exited (${formatProcessExit(processExit)})` : "";
    return { counts, detail, exitDetail };
  };

  const stallMessage = (elapsedMs: number): string => {
    const { counts, detail, exitDetail } = pendingSummary();
    if (closing) {
      return `SyntaxParser stalled after ${elapsedMs}ms waiting for the end (api.close(); ${counts}${exitDetail})`;
    }
    if (!isStarted()) {
      return `SyntaxParser stalled after ${elapsedMs}ms waiting for the start (${counts}${detail}${exitDetail})`;
    }
    return `SyntaxParser stalled after ${elapsedMs}ms waiting for ${inFlight} answers (${counts}${detail}${exitDetail})`;
  };

  const disarm = (): void => {
    if (stallTimer !== undefined) {
      clearTimeout(stallTimer);
      stallTimer = undefined;
    }
  };

  observeCompilerProcess(api, (exit) => {
    processExit = exit;
    if (closed || closing || stalledError !== undefined) return;
    disarm();
    const { counts, detail } = pendingSummary();
    const error = new Error(
      `SyntaxParser compiler process exited unexpectedly (${formatProcessExit(exit)}; ${counts}${detail})`,
    );
    stalledError = error;
    rejectStall?.(error);
  });

  const arm = (): void => {
    disarm();
    if (closed || stalledError !== undefined || (inFlight === 0 && !closing)) return;
    phaseStart = Date.now();
    stallTimer = setTimeout(() => {
      stallTimer = undefined;
      const error = new Error(stallMessage(Date.now() - phaseStart));
      stalledError = error;
      rejectStall?.(error);
    }, stallTimeoutMs);
  };

  const raceStall = <R,>(promise: Promise<R>): Promise<R> =>
    Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        if (stalledError !== undefined) {
          reject(stalledError);
          return;
        }
        rejectStall = reject;
      }),
    ]);

  /** Sends `request` once fewer than `REQUESTS_IN_FLIGHT` others are in flight, and hands its place on when it settles. */
  const inTurn = async <R,>(label: string, request: (setStep: (step: string) => void) => Promise<R>): Promise<R> => {
    if (stalledError !== undefined) throw stalledError;
    if (inFlight < REQUESTS_IN_FLIGHT) inFlight++;
    else await new Promise<void>((start) => waiting.push(start));
    if (stalledError !== undefined) {
      const next = waiting.shift();
      if (next === undefined) inFlight--;
      else next();
      throw stalledError;
    }
    const id = nextRequestId++;
    sent++;
    active.set(id, label);
    arm();
    try {
      return await request((step) => {
        active.set(id, `${label} (${step})`);
      });
    } finally {
      active.delete(id);
      answered++;
      const next = waiting.shift();
      if (next === undefined) inFlight--;
      else next();
      arm();
    }
  };
  const parser: SyntaxParser = {
    parse(path, text, kind) {
      return inTurn(`parse ${path}`, async (setStep) => {
        setStep("createSourceFile");
        const options = kind === undefined ? undefined : { scriptKind: kind };
        const retained = await api.createSourceFile(compilerPath(path), text, options);
        setStep("releaseSourceFile");
        await retained.dispose();
        return retained.sourceFile;
      });
    },
    async syntaxErrors(path, text) {
      const [errors] = await parser.syntaxErrorsOf([{ path, text }]);
      return errors as readonly Diagnostic[];
    },
    async syntaxErrorsOf(files) {
      const added: string[] = [];
      try {
        for (const { path, text } of files) {
          const file = compilerPath(path);
          if (programTexts.has(file)) throw new Error(`${path} is already being read for its syntax errors`);
          programTexts.set(file, text);
          added.push(file);
        }
        const label =
          files.length === 1
            ? `syntaxErrorsOf ${files[0].path}`
            : `syntaxErrorsOf ${files.length} files (${files[0]?.path ?? ""})`;
        return await inTurn(label, async (setStep) => {
          setStep("createProgram");
          const program = await api.createProgram(added, SYNTAX_PROGRAM_OPTIONS);
          try {
            setStep("getSyntacticDiagnostics");
            return await Promise.all(added.map((file) => program.getSyntacticDiagnostics(file)));
          } finally {
            setStep("disposeProgram");
            await program.dispose();
          }
        });
      } finally {
        for (const file of added) programTexts.delete(file);
      }
    },
  };
  try {
    const workPromise = work(parser);
    workPromise.catch(() => {});
    return await raceStall(workPromise);
  } finally {
    disarm();
    closing = true;
    rejectStall = undefined;
    const closePromise = Promise.resolve(api.close());
    closePromise.catch(() => {});
    try {
      if (stalledError !== undefined) {
        let closeTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            closePromise,
            new Promise<void>((resolve) => {
              closeTimer = setTimeout(resolve, Math.min(stallTimeoutMs, 5_000));
            }),
          ]);
        } finally {
          if (closeTimer !== undefined) clearTimeout(closeTimer);
        }
      } else {
        arm();
        await raceStall(closePromise);
      }
    } finally {
      closed = true;
      disarm();
    }
  }
}

/** The trees of `sources`, in their order, from one parser. */
export function parseSources(sources: readonly SourceText[]): Promise<ts.SourceFile[]> {
  return withSyntaxParser((parser) =>
    Promise.all(sources.map((source) => parser.parse(source.path, source.text, source.kind))),
  );
}

/** The text of `node` when it is a string literal, or a template literal without substitutions where `template` allows. */
function literalText(node: ts.Node | undefined, template: boolean): string | undefined {
  if (node === undefined) return undefined;
  if (ts.isStringLiteral(node)) return node.text;
  return template && ts.isNoSubstitutionTemplateLiteral(node) ? node.text : undefined;
}

/** Whether `callee` is `require`, named alone or as a property, as in `module.require` or `import.meta.require`. */
function isRequire(callee: ts.Expression): boolean {
  return (
    (ts.isIdentifier(callee) && callee.text === "require") ||
    (ts.isPropertyAccessExpression(callee) && callee.name.text === "require")
  );
}

/**
 * The module names `source` imports, in source order with duplicates kept:
 * - the string literal specifier of every import declaration (`import type` included), `export ... from` declaration
 *   and `import x = require()` (exported or not);
 * - the string or substitution-free template literal argument of every `import()` call and `typeof import()` type, and
 *   of every call or `new` of `require`, named alone or as a property (`module.require("x")`);
 * - the name of every `declare module "x"`, which augments module x in a module and declares it in a script, so
 *   either way the file names that module;
 * - each such literal in the dependency list of an AMD `define()` call, after the module's own name if it has one.
 *
 * A call or type whose argument is anything else names nothing, and so do comments, strings, regular expressions,
 * JSX text and what TypeScript builds into a JavaScript file's tree from its JSDoc, an `@import` tag included.
 */
export function importedModuleNames(source: ts.SourceFile): string[] {
  const names: string[] = [];
  const add = (name: string | undefined): void => {
    if (name !== undefined) names.push(name);
  };
  const visit = (node: ts.Node): void => {
    if ((node.flags & ts.NodeFlags.Reparsed) !== 0) return;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      add(literalText(node.moduleSpecifier, false));
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(literalText(node.moduleReference.expression, false));
    } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      add(node.name.text);
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "define") {
      const [first, second] = node.arguments;
      const dependencies = literalText(first, true) === undefined ? first : second;
      if (dependencies !== undefined && ts.isArrayLiteralExpression(dependencies)) {
        for (const element of dependencies.elements) add(literalText(element, true));
      }
    } else if (
      (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequire(node.expression))) ||
      (ts.isNewExpression(node) && isRequire(node.expression))
    ) {
      add(literalText(node.arguments?.[0], true));
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(literalText(node.argument.literal, true));
    }
    node.forEachChild(visit);
  };
  visit(source);
  return names;
}
