/**
 * A package engine's console stated as data draws, completes, formats and refuses as the same table held as code.
 *
 * The planted package engine states the Qdrant-shaped stand-in dialect (tests/helpers/console-stand-ins.ts, its text
 * bound at the schema's maximum) and the 17 routes of the committed Qdrant v1 route fixture as `consoleData`, which
 * the SDK's validator admits; the browser composes its console from the served catalog entry
 * (`declaredConsoleLanguages`). The same dialect and routes held as code are the oracle, read over the 257 Qdrant
 * documentation blocks under tests/fixtures/vector/corpus/ and a refusal corpus, through `corpusOutcomes`
 * (tests/helpers/console-corpus.ts). No legacy provider module is read here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Monaco from "monaco-editor";
import type { RouteSpec } from "@/lib/db/console/dialect";
import { formatConsole } from "@/lib/db/console/format";
import { ConsoleRefusal } from "@/lib/db/console/parser";
import {
  declaredConsoleLanguages,
  type EditorLanguage,
  formatterForLanguage,
  registerEditorLanguages,
} from "@/lib/db/editor-language";
import { type CorpusCase, type CorpusTable, corpusOutcomes } from "../../helpers/console-corpus";
import { consoleDataOf, QDRANT_STAND_IN, type RouteTableJson, standInRoutes } from "../../helpers/console-stand-ins";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

const FIXTURES = join(import.meta.dir, "..", "..", "fixtures", "vector");
const readJson = <T>(...path: string[]): T => JSON.parse(readFileSync(join(FIXTURES, ...path), "utf8")) as T;

const MONACO_ID = "acme-request";
/** The stand-in under the planted engine's Monaco id, its text bound the schema's maximum. */
const SPEC = { ...QDRANT_STAND_IN, id: MONACO_ID, maxTextBytes: 1_048_576 };
const ROUTES: readonly RouteSpec[] = standInRoutes(readJson<RouteTableJson>("routes", "qdrant-v1.json"), () => "read");

/** The documentation blocks, then one text per rule the dialect can break. */
const CASES: readonly CorpusCase[] = [
  ...readJson<{ blocks: { file: string; text: string }[] }>("corpus", "qdrant-docs.json").blocks.map(
    (block, index) => ({ name: `${block.file}#${index}`, table: "t", text: block.text, full: true }),
  ),
  ...[
    "DELETE /collections/docs",
    "GET /collections/{collection_name}",
    "GET /collections/docs#points",
    "POST /collections/docs/points/query?wait=true\n{}",
    "POST /collections/docs/points/query?timeout=-1\n{}",
    "GET /collections\n{}",
    'POST /collections/docs/points/query\n{"query": [0.1, 0.2]\n# note\n}',
    'POST /collections/docs/points/query\n{"filter": {"must": [}',
    'POST /collections/docs/points/query\n{"query": "http://x}',
    "GET /collections\nGET /collections",
    "GET https://cloud.example/collections",
    'POST /collections/docs/points/query\n{"limit": 1,}',
    "",
  ].map((text, index) => ({ name: `refusal#${index}`, table: "t", text, full: true })),
];

/** The planted engine's console as the browser composes it from the served catalog entry. */
function declaredConsole() {
  const { catalog } = plantedEditorEngine({
    console: { monacoId: MONACO_ID, accent: "border-hue-teal/40", consoleData: consoleDataOf(SPEC, ROUTES) },
  });
  const declared = declaredConsoleLanguages(catalog);
  const row = declared[MONACO_ID];
  if (row?.console === undefined) throw new Error("the planted engine's console was not composed");
  return { declared, row, console: row.console };
}

/** A Monaco that keeps each language's completion provider, and answers the completions of one line. */
function completingMonaco() {
  const registered: string[] = [];
  const providers = new Map<string, Monaco.languages.CompletionItemProvider>();
  const languages = {
    getLanguages: () => registered.map((id) => ({ id })),
    register: (language: { id: string }) => registered.push(language.id),
    setTokensProvider: () => ({ dispose: () => {} }),
    setMonarchTokensProvider: () => ({ dispose: () => {} }),
    setLanguageConfiguration: () => ({ dispose: () => {} }),
    registerCompletionItemProvider: (id: string, provider: Monaco.languages.CompletionItemProvider) => {
      providers.set(id, provider);
      return { dispose: () => {} };
    },
    CompletionItemKind: new Proxy({}, { get: () => 1 }),
    CompletionItemInsertTextRule: new Proxy({}, { get: () => 4 }),
  };
  const completions = (id: string, line: string): { label: unknown; insertText: unknown }[] => {
    const provider = providers.get(id);
    if (provider === undefined) throw new Error(`no completion provider for ${id}`);
    const model = { getLineContent: () => line } as unknown as Monaco.editor.ITextModel;
    const position = { lineNumber: 1, column: line.length + 1 } as Monaco.Position;
    const answer = provider.provideCompletionItems(
      model,
      position,
      {} as Monaco.languages.CompletionContext,
      {} as Monaco.CancellationToken,
    ) as Monaco.languages.CompletionList;
    return answer.suggestions.map(({ label, insertText }) => ({ label, insertText }));
  };
  return { monaco: { languages } as unknown as typeof Monaco, registered, completions };
}

describe("a package engine's declared console", () => {
  test("a package engine's declared console registers under its dialect id and tokenizes as the legacy console does", () => {
    const { declared, console } = declaredConsole();
    expect(console.spec).toEqual(SPEC);
    expect(console.routes).toEqual(ROUTES);

    const { monaco, registered } = completingMonaco();
    registerEditorLanguages(monaco, declared);
    expect(registered).toEqual([MONACO_ID]);

    const code: CorpusTable = { spec: SPEC, routes: ROUTES };
    const asCode = corpusOutcomes({ t: code }, CASES);
    const asData = corpusOutcomes({ t: console }, CASES);
    expect(asData.map(({ name, tokens }) => ({ name, tokens }))).toEqual(
      asCode.map(({ name, tokens }) => ({ name, tokens })),
    );
  });

  test("it completes, formats and refuses every text of the Qdrant corpus as the same table held as code", () => {
    const { declared, console } = declaredConsole();
    const code: CorpusTable = { spec: SPEC, routes: ROUTES };
    const asCode = corpusOutcomes({ t: code }, CASES);
    expect(corpusOutcomes({ t: console }, CASES)).toEqual(asCode);
    // The corpus holds both verdicts, so the comparison is not over one kind of text.
    const verdicts = new Set(asCode.map((outcome) => outcome.verdict));
    expect(verdicts.has("accepted")).toBe(true);
    expect(verdicts.size).toBeGreaterThan(5);

    // The Format button's formatter, as the editor reads it from the catalog's rows, writes what the code path writes.
    const format = formatterForLanguage(MONACO_ID as EditorLanguage, declared);
    if (format === undefined) throw new Error("the declared console has no formatter");
    const formattedBy = (write: (text: string) => string, text: string): string => {
      try {
        return write(text);
      } catch (error) {
        if (error instanceof ConsoleRefusal) return `refused:${error.reason}`;
        throw error;
      }
    };
    for (const entry of CASES) {
      expect({ name: entry.name, formatted: formattedBy(format, entry.text) }).toEqual({
        name: entry.name,
        formatted: formattedBy((text) => formatConsole(SPEC, text), entry.text),
      });
    }

    const fromData = completingMonaco();
    registerEditorLanguages(fromData.monaco, declared);
    const fromCode = completingMonaco();
    registerEditorLanguages(fromCode.monaco, { [MONACO_ID]: { monacoId: MONACO_ID, console: code, accent: "" } });
    for (const line of ["GET ", "POST ", "GET /coll"]) {
      expect({ line, items: fromData.completions(MONACO_ID, line) }).toEqual({
        line,
        items: fromCode.completions(MONACO_ID, line),
      });
    }
    expect(fromData.completions(MONACO_ID, "POST ").length).toBeGreaterThan(0);
  });
});
