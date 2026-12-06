/**
 * The editor language registry: every language a query tab renders in, each a contribution its owner declares, and
 * what the editor registers, completes, formats and tints from them.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Monaco from "monaco-editor";
import { formatConsole } from "@/lib/db/console/format";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import type { ConsoleData, EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { ConsoleRefusal, parseConsole } from "@/lib/db/console/parser";
import {
  composeEditorLanguages,
  declaredConsoleLanguages,
  declaredEngineCompletions,
  declaredTokenizerLanguages,
  EDITOR_LANGUAGES,
  type EditorLanguage,
  formatterForLanguage,
  registerEditorCompletions,
  registerEditorLanguages,
} from "@/lib/db/editor-language";
import type {
  EditorCompletionContext,
  EditorLanguageCode,
  EditorLanguageContribution,
  EditorSchemaObject,
} from "@/lib/db/editor-language/types";
import { HELD_EDITOR_LANGUAGES } from "@/lib/db/held-editor-languages";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { EditorLanguage as TabEditorLanguage } from "@/lib/editor/tab-language";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { NO_CONNECTION_SQL_GRAMMAR } from "@/lib/db/sql-grammar/no-connection";
import {
  consoleDataOf,
  GET_POST_STAND_IN,
  GET_POST_STAND_IN_ROUTES,
  POST_STAND_IN,
} from "../../helpers/console-stand-ins";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";
import { craftedCatalog, engineIn, plantedEditorEngine, type Writable } from "../../helpers/planted-editor-engine";
import {
  completionRecordingMonaco,
  PLANTED_COMPLETION_MODEL,
  plantedCompletionObjects,
  plantedTextModel,
  type RecordedProvider,
  statementCompletion,
  statementTokenizer,
} from "../../helpers/planted-completions";

/** True only where the two types are the same type, checked by the compiler in `bun run typecheck`. */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** A Monaco that records each language id it registers and each language a completion source registers for. */
function recordingMonaco() {
  const registered: { id: string }[] = [];
  const completions: string[] = [];
  const languages = {
    getLanguages: () => registered,
    register: (language: { id: string }) => registered.push(language),
    setTokensProvider: () => ({ dispose: () => {} }),
    setMonarchTokensProvider: () => ({ dispose: () => {} }),
    setLanguageConfiguration: () => ({ dispose: () => {} }),
    registerCompletionItemProvider: (language: string) => {
      completions.push(language);
      return { dispose: () => {} };
    },
    CompletionItemKind: new Proxy({}, { get: () => 1 }),
    CompletionItemInsertTextRule: new Proxy({}, { get: () => 4 }),
  };
  return { monaco: { languages } as unknown as typeof Monaco, registered, completions };
}

/**
 * The editor language each legacy engine's census states (`editorLanguage`), the rows besides core's own `sql` and
 * `json`; the exact per-engine lists below are read from it.
 */
const STATED_LANGUAGES = legacyEngineIds().flatMap((id) => {
  const language = censusOf(id).editorLanguage;
  return language === null ? [] : [language];
});

/** The ids of `STATED_LANGUAGES` that `holds`, in ascending order. */
function statedIds(holds: (language: (typeof STATED_LANGUAGES)[number]) => boolean = () => true): string[] {
  return STATED_LANGUAGES.filter(holds)
    .map((language) => language.id)
    .sort();
}

const EMPTY_CONTEXT: EditorCompletionContext = {
  schemaCache: { tableItems: [], columnMap: new Map(), allColumns: new Map() },
  schemaObjects: [],
  sqlText: null,
};

describe("EDITOR_LANGUAGES", () => {
  test("the derived language types are the registry's key set", () => {
    const fromRegistry: Equal<EditorLanguage, keyof typeof EDITOR_LANGUAGES> = true;
    const fromTabLanguage: Equal<TabEditorLanguage, keyof typeof EDITOR_LANGUAGES> = true;
    expect([fromRegistry, fromTabLanguage]).toEqual([true, true]);
  });

  test("holds sql, json and the language each engine's census states, each keyed by its own Monaco id", () => {
    // No census states a language since LibreDB's, the last, moved into its provider package (#3182).
    expect(Object.keys(EDITOR_LANGUAGES).sort()).toEqual(["sql", "json", ...statedIds()].sort());
    for (const [key, language] of Object.entries(EDITOR_LANGUAGES)) expect(language.monacoId).toBe(key);
  });

  test("is frozen, and so is every row", () => {
    expect(Object.isFrozen(EDITOR_LANGUAGES)).toBe(true);
    for (const [key, language] of Object.entries(EDITOR_LANGUAGES)) {
      expect(Object.isFrozen(language), `the ${key} row is mutable`).toBe(true);
    }
  });

  test("each language takes an accent of its own, and none is a status hue", () => {
    const accents = Object.values(EDITOR_LANGUAGES).map((language) => language.accent);
    expect(new Set(accents).size).toBe(accents.length);
    for (const accent of accents) {
      expect(accent).toMatch(/^border-hue-[a-z]+(-alt)?\/40$/);
      expect(accent).not.toMatch(/amber|rose|emerald/);
    }
  });

  test("each language keeps the accent its census states", () => {
    expect(Object.fromEntries(Object.entries(EDITOR_LANGUAGES).map(([key, row]) => [key, row.accent]))).toEqual({
      sql: "border-hue-blue/40",
      json: "border-hue-cyan/40",
      ...Object.fromEntries(STATED_LANGUAGES.map((language) => [language.id, language.accent])),
    });
  });
});

describe("composeEditorLanguages", () => {
  const register = (): void => {};
  const format = (text: string): string => text.trim();
  // A planted console dialect registering under `id`: composing reads only the console's Monaco id, not its routes.
  const consoleOf = (id: string) => ({ spec: { ...POST_STAND_IN, id }, routes: [] });
  /** Studio's code for three planted languages, in an order that is not their ids' ascending order. */
  const code: Readonly<Record<"gamma" | "alpha" | "beta", EditorLanguageCode>> = {
    gamma: { monacoId: "gamma", console: consoleOf("gamma"), format },
    alpha: { monacoId: "alpha", register },
    beta: { monacoId: "beta" },
  };
  /** The accent and console the declarations state for each, keyed in ascending order as the projection keys them. */
  const facts = {
    alpha: { accent: "border-hue-blue/40", console: false },
    beta: { accent: "border-hue-cyan/40", console: false },
    gamma: { accent: "border-hue-teal/40", console: true },
  };

  test("composeEditorLanguages gives each of Studio's languages the accent and console the declarations state, in the code's order", () => {
    const composed = composeEditorLanguages(facts, code);

    expect(Object.keys(composed)).toEqual(["gamma", "alpha", "beta"]);
    expect(composed.gamma).toEqual({ ...code.gamma, accent: "border-hue-teal/40" });
    expect(composed.alpha).toEqual({ ...code.alpha, accent: "border-hue-blue/40" });
    expect(composed.beta).toEqual({ monacoId: "beta", accent: "border-hue-cyan/40" });
    // The code's functions and console by identity, every row frozen and a copy of the code's.
    expect(composed.alpha.register).toBe(register);
    expect(composed.gamma.format).toBe(format);
    expect(composed.gamma.console).toBe(code.gamma.console);
    expect(Object.isFrozen(composed)).toBe(true);
    for (const row of Object.values(composed)) expect(Object.isFrozen(row)).toBe(true);
    expect(composed.beta).not.toBe(code.beta);
    // The registry is Studio's code composed with the held record, the generated one and Studio's own languages: each
    // accent the held one, in the code's order. The two orders agree since LibreDB's language, which the record held
    // between them, moved into its provider package (#3182), so the planted composition above holds the order.
    const held: Readonly<Record<string, { readonly accent: string; readonly console: boolean }>> =
      HELD_EDITOR_LANGUAGES;
    for (const [key, row] of Object.entries(EDITOR_LANGUAGES)) {
      expect(row.accent, key).toBe(held[key].accent);
      expect(row.console !== undefined, key).toBe(held[key].console);
    }
    expect(sortedKeys(EDITOR_LANGUAGES)).toEqual(sortedKeys(HELD_EDITOR_LANGUAGES));
  });

  test("composeEditorLanguages refuses by name a stated language Studio holds no code for, a language no declaration states, and a console the code and the declarations disagree on", () => {
    expect(() =>
      composeEditorLanguages({ ...facts, delta: { accent: "border-hue-pink/40", console: false } }, code),
    ).toThrow('The editor language "delta" is stated by an admitted declaration, and Studio holds no code for it.');
    const unstated = Object.fromEntries(Object.entries(facts).filter(([key]) => key !== "beta"));
    expect(() => composeEditorLanguages(unstated, code)).toThrow(
      'Studio holds the editor language "beta", and no admitted declaration states its accent.',
    );
    expect(() => composeEditorLanguages({ ...facts, beta: { ...facts.beta, console: true } }, code)).toThrow(
      'The editor language "beta" is stated as a console dialect, and Studio\'s code for it registers none.',
    );
    expect(() => composeEditorLanguages({ ...facts, gamma: { ...facts.gamma, console: false } }, code)).toThrow(
      'The editor language "gamma" is stated as no console dialect, and Studio\'s code for it registers one.',
    );
  });

  test("composeEditorLanguages refuses by name a code row or a console that names another Monaco id", () => {
    expect(() => composeEditorLanguages(facts, { ...code, beta: { monacoId: "alpha" } })).toThrow(
      'Studio\'s code for the editor language "beta" names the Monaco id "alpha".',
    );
    expect(() =>
      composeEditorLanguages(facts, { ...code, gamma: { ...code.gamma, console: consoleOf("gamma-console") } }),
    ).toThrow('Studio\'s console for the editor language "gamma" registers under "gamma-console", not its Monaco id.');
  });
});

describe("a console stated as data", () => {
  const accent = "border-hue-teal/40";
  /** A console's data as a declaration states it: lists of named params and query keys, the dialect with no id. */
  const data: ConsoleData = {
    dialect: {
      methods: ["GET", "POST"],
      pathPrefix: "/v1/",
      shortForm: true,
      commentMarkers: ["#", "//"],
      bodyComments: true,
      maxTextBytes: 65_536,
      maxDepth: 8,
      maxNodes: 512,
      maxNumericLeaves: 1024,
      maxScalarLeaves: 256,
    },
    routes: [
      {
        method: "GET",
        template: "items/{item}",
        op: "item",
        class: "read",
        params: [{ name: "item", kind: "name" }],
        query: [
          { name: "limit", kind: "positive-int" },
          { name: "order", kind: "word-list", words: ["asc", "desc"] },
        ],
        body: "none",
      },
      {
        method: "POST",
        template: "items/{item}/points/{id}",
        op: "points/upsert",
        class: "write",
        params: [
          { name: "item", kind: "name" },
          { name: "id", kind: "point-id" },
        ],
        query: [],
        body: "required",
      },
    ],
  };

  test("a console dialect stated as data registers under its Monaco id with its routes", () => {
    const register = (): void => {};
    const facts = {
      alpha: { accent: "border-hue-blue/40", console: false },
      gamma: { accent, console: true, consoleData: data },
    };
    const composed = composeEditorLanguages(facts, { alpha: { monacoId: "alpha", register } });

    expect(Object.keys(composed)).toEqual(["alpha", "gamma"]);
    expect(composed.gamma).toEqual({
      monacoId: "gamma",
      console: {
        spec: { id: "gamma", ...data.dialect },
        routes: [
          {
            method: "GET",
            template: "items/{item}",
            op: "item",
            class: "read",
            params: { item: "name" },
            query: { limit: { kind: "positive-int" }, order: { kind: "word-list", words: ["asc", "desc"] } },
            body: "none",
          },
          {
            method: "POST",
            template: "items/{item}/points/{id}",
            op: "points/upsert",
            class: "write",
            params: { item: "name", id: "point-id" },
            query: {},
            body: "required",
          },
        ],
      },
      accent,
      format: expect.any(Function),
    });
    // The spec's members in ConsoleDialectSpec's order, the id first, and every object and list frozen.
    expect(Object.keys(composed.gamma.console?.spec ?? {})).toEqual([
      "id",
      "methods",
      "pathPrefix",
      "shortForm",
      "commentMarkers",
      "bodyComments",
      "maxTextBytes",
      "maxDepth",
      "maxNodes",
      "maxNumericLeaves",
      "maxScalarLeaves",
    ]);
    const frozenThroughout = (value: unknown): boolean =>
      value === null ||
      typeof value !== "object" ||
      (Object.isFrozen(value) && Object.values(value).every((inner) => frozenThroughout(inner)));
    expect(frozenThroughout(composed.gamma)).toBe(true);

    const { monaco, registered, completions } = recordingMonaco();
    registerEditorLanguages(monaco, composed);
    expect(registered.map((language) => language.id)).toEqual(["gamma"]);
    expect(completions).toEqual(["gamma"]);
  });

  test("composeEditorLanguages refuses by name a console stated both as data and in Studio's code", () => {
    const facts = { gamma: { accent, console: true, consoleData: data } };
    const consoleCode = { spec: { ...GET_POST_STAND_IN, id: "gamma" }, routes: GET_POST_STAND_IN_ROUTES };

    expect(() =>
      composeEditorLanguages(facts, {
        gamma: { monacoId: "gamma", console: consoleCode },
      }),
    ).toThrow('The editor language "gamma" is stated as console data, and Studio\'s code holds a row for it too.');
  });

  test("a package engine's console stated as data registers from its catalog entry, and draws, completes and refuses as a registry row composed from the same data", () => {
    const registry = composeEditorLanguages({ gamma: { accent, console: true, consoleData: data } }, {});
    const legacy = registry.gamma;
    if (legacy?.console === undefined) throw new Error("the composed row is no console");
    const monacoId = "acme-console";
    const { catalog } = plantedEditorEngine({ console: { monacoId, accent, consoleData: data } });

    const declared = declaredConsoleLanguages(catalog);
    expect(Object.keys(declared)).toEqual([monacoId]);
    expect(declared[monacoId]).toEqual({
      monacoId,
      console: { spec: { ...legacy.console.spec, id: monacoId }, routes: legacy.console.routes },
      accent,
      format: expect.any(Function),
    });
    const bodied = 'POST /v1/items/a/points/7\n{"x":1,"y":[1,2]}';
    expect(declared[monacoId].format?.(bodied)).toBe(legacy.format?.(bodied));
    // The bundled catalog states no console its registry does not already hold.
    expect(
      declaredConsoleLanguages({
        ...catalog,
        engines: catalog.engines.filter((engine) => engine.id !== "acmeeditorjson"),
      }),
    ).toEqual({});

    const providers = providingMonaco();
    registerEditorLanguages(providers.monaco, registry);
    registerEditorLanguages(providers.monaco, declared);
    expect(providers.registered).toEqual(["gamma", monacoId]);

    const texts = [
      "GET /v1/items/a",
      "GET items/a",
      "GET /v1/items/a?limit=2&order=asc",
      "GET /v1/items/a?limit=0",
      "GET /v1/items/a?order=up",
      'POST /v1/items/a/points/7\n{"x":1}',
      "POST /v1/items/a/points/7",
      "# a comment\nGET /v1/items/a",
      "// a comment\nGET /v1/items/a",
      'GET /v1/items/a\n{"a":1}',
      "PUT /v1/items/a",
      "GET /v1/nowhere",
      "GET /v1/items/{item}",
      `GET /v1/items/${"x".repeat(70_000)}`,
    ];
    const answer = (id: string, text: string) => {
      const row = id === monacoId ? declared[monacoId] : legacy;
      if (row.console === undefined) throw new Error(`${id} is no console`);
      let parsed: unknown;
      try {
        const request = parseConsole(row.console.spec, row.console.routes, text);
        parsed = { op: request.route.op, params: request.params, query: request.query };
      } catch (error) {
        if (!(error instanceof ConsoleRefusal)) throw error;
        parsed = { reason: error.reason, message: error.message };
      }
      return { tokens: providers.tokens(id, text), parsed };
    };
    for (const text of texts) expect(answer(monacoId, text), text).toEqual(answer("gamma", text));
    expect(texts.filter((text) => "op" in (answer(monacoId, text).parsed as object)).length).toBeGreaterThan(0);
    for (const line of ["GET ", "POST ", "GET /v1/it"]) {
      expect(providers.completions(monacoId, line), line).toEqual(providers.completions("gamma", line));
    }
    expect(providers.completions(monacoId, "GET ").length).toBeGreaterThan(0);
  });

  test("two served engines stating one console id with different data are refused by name", () => {
    const monacoId = "acme-console";
    const { catalog } = plantedEditorEngine({
      console: { monacoId, accent: "border-hue-teal/40", consoleData: data },
    });
    const twice = craftedCatalog(catalog, (copy) => {
      const second = structuredClone(engineIn(copy, "acmeeditorjson"));
      second.id = "acmeeditorjson2";
      const language = second.client.editor.language;
      if (language.consoleData === undefined) throw new Error("the planted engine states no console data");
      language.consoleData.routes[0].op = "changed";
      copy.engines.push(second);
    });

    expect(() => declaredConsoleLanguages(twice)).toThrow(
      'The console "acme-console" is stated with different data by acmeeditorjson and acmeeditorjson2.',
    );
  });
});

describe("a tokenizer stated as data", () => {
  const accent = "border-hue-teal/40";
  const monacoId = "acme-commands";
  /** The SDK's tokenizer fixture: a command language's tokenizer stated as data, with `#` comments. */
  const data: EditorTokenizer = JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../packages/provider-sdk/tests/fixtures/tokenizer/command-words.json"),
      "utf8",
    ),
  );

  /** A Monaco that records the registrations a tokenizer row makes, keeping each tokens provider by id. */
  function tokenizerRecordingMonaco() {
    const registered: string[] = [];
    const tokensProviders: [string, Monaco.languages.TokensProvider][] = [];
    const monarch: string[] = [];
    const configurations: [string, Monaco.languages.LanguageConfiguration][] = [];
    const languages = {
      getLanguages: () => registered.map((id) => ({ id })),
      register: (language: { id: string }) => registered.push(language.id),
      setTokensProvider: (id: string, provider: Monaco.languages.TokensProvider) => {
        tokensProviders.push([id, provider]);
        return { dispose: () => {} };
      },
      setMonarchTokensProvider: (id: string) => {
        monarch.push(id);
        return { dispose: () => {} };
      },
      setLanguageConfiguration: (id: string, configuration: Monaco.languages.LanguageConfiguration) => {
        configurations.push([id, configuration]);
        return { dispose: () => {} };
      },
    };
    return { monaco: { languages } as unknown as typeof Monaco, registered, tokensProviders, monarch, configurations };
  }

  test("a package engine's tokenizer stated as data registers from its catalog entry under its Monaco id, through setTokensProvider, once, with its comment marker and closing pairs", () => {
    const { catalog } = plantedEditorEngine({ tokenizer: { monacoId, accent, tokenizerData: data } });

    const rows = declaredTokenizerLanguages(catalog);
    expect(Object.keys(rows)).toEqual([monacoId]);
    expect(rows[monacoId]).toEqual({ monacoId, accent, register: expect.any(Function) });
    expect(Object.isFrozen(rows)).toBe(true);
    expect(Object.isFrozen(rows[monacoId])).toBe(true);
    // A console stated as data is no tokenizer row, and the bundled catalog states no tokenizer.
    expect(declaredConsoleLanguages(catalog)).toEqual({});
    expect(
      declaredTokenizerLanguages({
        ...catalog,
        engines: catalog.engines.filter((engine) => engine.id !== "acmeeditorjson"),
      }),
    ).toEqual({});

    const recording = tokenizerRecordingMonaco();
    registerEditorLanguages(recording.monaco, rows);
    registerEditorLanguages(recording.monaco, rows);
    expect(recording.registered).toEqual([monacoId]);
    expect(recording.tokensProviders.map(([id]) => id)).toEqual([monacoId]);
    expect(recording.monarch).toEqual([]);
    expect(recording.configurations).toEqual([
      [monacoId, { comments: { lineComment: "#" }, autoClosingPairs: [...data.autoClosingPairs] }],
    ]);

    const [[, provider]] = recording.tokensProviders as [[string, Monaco.languages.TokensProvider]];
    const initial = provider.getInitialState();
    expect(initial.equals(provider.getInitialState())).toBe(true);
    expect(initial.clone().equals(initial)).toBe(true);
    const first = provider.tokenize('SET user:1 "open', initial);
    expect(first.tokens).toEqual([
      { startIndex: 0, scopes: "keyword" },
      { startIndex: 3, scopes: "" },
      { startIndex: 4, scopes: "identifier" },
      { startIndex: 10, scopes: "" },
      { startIndex: 11, scopes: "string" },
    ]);
    // The quote is still open, so the next line starts in another state than a text's first line.
    expect(first.endState.equals(initial)).toBe(false);
    const second = provider.tokenize('still" GET', first.endState);
    expect(second.tokens).toEqual([
      { startIndex: 0, scopes: "string" },
      { startIndex: 6, scopes: "" },
      { startIndex: 7, scopes: "keyword" },
    ]);
    expect(second.endState.equals(initial)).toBe(true);
  });

  test("a tokenizer stated with no comment marker configures no comments", () => {
    const { catalog } = plantedEditorEngine({
      tokenizer: { monacoId, accent, tokenizerData: { ...data, lineComment: null } },
    });
    const recording = tokenizerRecordingMonaco();
    registerEditorLanguages(recording.monaco, declaredTokenizerLanguages(catalog));

    expect(recording.configurations).toEqual([[monacoId, { autoClosingPairs: [...data.autoClosingPairs] }]]);
  });

  test("a tokenizer row whose language states completion data completes, one that states none does not", () => {
    const completing = declaredTokenizerLanguages(
      plantedEditorEngine({
        tokenizer: { monacoId, accent, tokenizerData: statementTokenizer() },
        completion: statementCompletion(),
        model: PLANTED_COMPLETION_MODEL,
      }).catalog,
    );
    expect(completing[monacoId]).toEqual({
      monacoId,
      accent,
      register: expect.any(Function),
      completions: expect.any(Function),
    });
    const { monaco, completions } = recordingMonaco();
    expect(registerEditorCompletions(monaco, monacoId as EditorLanguage, EMPTY_CONTEXT, completing)).toBeDefined();
    expect(completions).toEqual([monacoId]);

    const silent = declaredTokenizerLanguages(
      plantedEditorEngine({ tokenizer: { monacoId, accent, tokenizerData: data } }).catalog,
    );
    expect(Object.hasOwn(silent[monacoId] as object, "completions")).toBe(false);
    const quiet = recordingMonaco();
    expect(registerEditorCompletions(quiet.monaco, monacoId as EditorLanguage, EMPTY_CONTEXT, silent)).toBeUndefined();
    expect(quiet.completions).toEqual([]);

    // A language Studio's registry holds answers from its own row alone, never from a declared row under its id.
    const held = recordingMonaco();
    const heldId = "json" as const;
    expect(
      registerEditorCompletions(held.monaco, heldId, EMPTY_CONTEXT, { [heldId]: completing[monacoId] as never }),
    ).toBeUndefined();
    expect(held.completions).toEqual([]);
  });

  test("two served engines stating one tokenizer id with different data are refused by name", () => {
    const { catalog } = plantedEditorEngine({ tokenizer: { monacoId, accent, tokenizerData: data } });
    const twice = (change: (stated: Writable<EditorTokenizer>) => void) =>
      craftedCatalog(catalog, (copy) => {
        const second = structuredClone(engineIn(copy, "acmeeditorjson"));
        second.id = "acmeeditorjson2";
        const stated = second.client.editor.language.tokenizerData;
        if (stated === undefined) throw new Error("the planted engine states no tokenizer data");
        change(stated);
        copy.engines.push(second);
      });

    expect(() =>
      declaredTokenizerLanguages(
        twice((stated) => {
          stated.lineComment = null;
        }),
      ),
    ).toThrow(
      `The tokenizer ${JSON.stringify(monacoId)} is stated with different data by acmeeditorjson and acmeeditorjson2.`,
    );
    expect(Object.keys(declaredTokenizerLanguages(twice(() => {})))).toEqual([monacoId]);
  });

  test("a tokenizer stated beside one of Studio's editor languages completes that engine's editors and draws nothing", () => {
    const heldId = "json" as const;
    const { catalog } = plantedEditorEngine({
      tokenizer: { monacoId: heldId, accent: HELD_EDITOR_LANGUAGES.json.accent, tokenizerData: statementTokenizer() },
      completion: statementCompletion(),
      model: PLANTED_COMPLETION_MODEL,
    });

    // Nothing is registered under the held id: Monaco's own language keeps drawing the tabs.
    expect(declaredTokenizerLanguages(catalog)).toEqual({});
    const engines = declaredEngineCompletions(catalog);
    expect(Object.keys(engines)).toEqual(["acmeeditorjson"]);
    expect(engines.acmeeditorjson).toEqual({
      monacoId: heldId,
      accent: HELD_EDITOR_LANGUAGES.json.accent,
      completions: expect.any(Function),
    });
    expect(Object.isFrozen(engines)).toBe(true);
    expect(Object.isFrozen(engines.acmeeditorjson)).toBe(true);

    // The engine's own editors complete from its table, offering its shelves where a source goes.
    const { monaco, providers } = completionRecordingMonaco();
    const objects = plantedCompletionObjects();
    const own = registerEditorCompletions(
      monaco,
      heldId,
      {
        ...EMPTY_CONTEXT,
        schemaObjects: objects as readonly EditorSchemaObject[],
        databaseType: "acmeeditorjson" as never,
      },
      {},
      engines,
    );
    expect(own).toBeDefined();
    expect(providers.map(({ monacoId }) => monacoId)).toEqual([heldId]);
    const [recorded] = providers as [RecordedProvider];
    const text = "PICK x FROM ";
    const answer = recorded.provider.provideCompletionItems(
      plantedTextModel(text),
      { lineNumber: 1, column: text.length + 1 } as Monaco.Position,
      {} as Monaco.languages.CompletionContext,
      {} as Monaco.CancellationToken,
    ) as Monaco.languages.CompletionList;
    expect(answer.suggestions.length).toBeGreaterThan(0);
    own?.dispose();

    // Another engine's editor in the same language answers from Studio's row, which completes nothing in JSON.
    const other = completionRecordingMonaco();
    expect(
      registerEditorCompletions(
        other.monaco,
        heldId,
        { ...EMPTY_CONTEXT, databaseType: "acmeothereditor" as never },
        {},
        engines,
      ),
    ).toBeUndefined();
    expect(other.providers).toEqual([]);
    // A row whose language is not the tab's answers nothing either.
    expect(
      registerEditorCompletions(
        other.monaco,
        "sql",
        { ...EMPTY_CONTEXT, databaseType: "acmeeditorjson" as never },
        {},
        engines,
      ),
    ).toBeUndefined();
    expect(other.providers).toEqual([]);

    // Format stays the held language's.
    expect(formatterForLanguage(heldId, declaredConsoleLanguages(catalog))).toBe(EDITOR_LANGUAGES.json.format);
  });

  test("a served engine's tokenizer stated alone beside one of Studio's editor languages is refused by name", () => {
    const { catalog } = plantedEditorEngine({ tokenizer: { monacoId, accent, tokenizerData: data } });
    const [held] = Object.keys(EDITOR_LANGUAGES);
    if (held === undefined) throw new Error("Studio's registry holds no language");
    const underHeld = craftedCatalog(catalog, (copy) => {
      engineIn(copy, "acmeeditorjson").client.editor.tabEditor.monacoId = held;
    });

    expect(declaredTokenizerLanguages(underHeld)).toEqual({});
    expect(() => declaredEngineCompletions(underHeld)).toThrow(
      `The tokenizer ${JSON.stringify(held)} stated by acmeeditorjson beside Studio's editor language states no completion table.`,
    );
  });
});

/**
 * A Monaco that keeps each language's tokens and completion providers, and answers the tokens a text draws and the
 * labels a completion offers at the end of a one-line text, by language id.
 */
function providingMonaco() {
  const registered: string[] = [];
  const tokenProviders = new Map<string, Monaco.languages.TokensProvider>();
  const completionProviders = new Map<string, Monaco.languages.CompletionItemProvider>();
  const languages = {
    getLanguages: () => registered.map((id) => ({ id })),
    register: (language: { id: string }) => registered.push(language.id),
    setTokensProvider: (id: string, provider: Monaco.languages.TokensProvider) => tokenProviders.set(id, provider),
    setMonarchTokensProvider: () => ({ dispose: () => {} }),
    setLanguageConfiguration: () => ({ dispose: () => {} }),
    registerCompletionItemProvider: (id: string, provider: Monaco.languages.CompletionItemProvider) => {
      completionProviders.set(id, provider);
      return { dispose: () => {} };
    },
    CompletionItemKind: new Proxy({}, { get: () => 1 }),
    CompletionItemInsertTextRule: new Proxy({}, { get: () => 4 }),
  };
  const tokens = (id: string, text: string): string[] => {
    const provider = tokenProviders.get(id);
    if (provider === undefined) throw new Error(`no tokens provider for ${id}`);
    let state = provider.getInitialState();
    return text.split("\n").map((line) => {
      const result = provider.tokenize(line, state);
      state = result.endState;
      return result.tokens.map((token) => `${token.startIndex}:${token.scopes}`).join(" ");
    });
  };
  const completions = (id: string, line: string): { label: unknown; insertText: unknown }[] => {
    const provider = completionProviders.get(id);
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
  return { monaco: { languages } as unknown as typeof Monaco, registered, tokens, completions };
}

/** The keys of `record` in ascending code-unit order. */
function sortedKeys(record: object): string[] {
  return Object.keys(record).sort((a, b) => (a < b ? -1 : 1));
}

describe("the formatters", () => {
  test("only SQL, JSON and the languages whose census states a formatter have one", () => {
    const formatted = Object.entries(EDITOR_LANGUAGES)
      .filter(([, language]) => language.format !== undefined)
      .map(([key]) => key);
    // No language Studio states holds a formatter now that the last console engine moved into its provider package,
    // whose console formats through its composed row (the stated console's test below), so only SQL and JSON do.
    expect(formatted.sort()).toEqual(["sql", "json", ...statedIds((language) => language.formats)].sort());
  });

  test("SQL formats with the options QueryEditor always passed sql-formatter", () => {
    expect(formatterForLanguage("sql")?.("select id, name from users where id = 1 and name = 'a'")).toBe(
      "SELECT    id,\n          name\nFROM      users\nWHERE     id = 1\nAND       name = 'a'",
    );
  });

  test("the SQL formatter refuses, by name, a formatter language sql-formatter does not format", () => {
    const sql = formatterForLanguage("sql");
    const typed = "select a from t";
    // The grammar under the overridden language is the compatibility one: LibreDB's legacy row, read here until its move
    // into its provider package (#3182), has no by-type reading left (backlog PP398).
    const grammar = resolveSqlGrammar(undefined);

    for (const language of ["exampleformat", "constructor"]) {
      expect(() => sql?.(typed, { ...grammar, formatterLanguage: language })).toThrow(
        `The SQL formatter language "${language}" is not one sql-formatter formats.`,
      );
    }
    expect(sql?.(typed, { ...grammar, formatterLanguage: "postgresql" })).toBe(sql?.(typed));
  });

  test("every bundled dialect formats SQL exactly as before", () => {
    const typed = "select a, b from t where a = 1 group by 1 qualify x = 1 order by 2";
    const sql = formatterForLanguage("sql");
    const before = sql?.(typed);
    for (const type of SHIPPED_DATABASE_TYPES) {
      expect(sql?.(typed, resolveSqlGrammar(type)), type).toBe(before);
    }
  });

  test("a MongoDB query and a JSON read request format as two-space JSON", () => {
    const typed = '{"topic":"orders","partition":0,"from":"earliest","limit":50}';
    const expected = '{\n  "topic": "orders",\n  "partition": 0,\n  "from": "earliest",\n  "limit": 50\n}';
    expect(formatterForLanguage("json")?.(typed)).toBe(expected);
  });

  test("text that is not JSON throws, so the editor leaves it as written", () => {
    expect(() => formatterForLanguage("json")?.("{ not json")).toThrow(SyntaxError);
  });

  test("a console stated as data formats with the console formatter where a route takes a body, and has no formatter where none does", () => {
    const spec = { ...GET_POST_STAND_IN, maxTextBytes: 1_048_576 };
    const bodied = consoleDataOf(spec, GET_POST_STAND_IN_ROUTES);
    const bodiless = { ...bodied, routes: bodied.routes.filter((route) => route.body === "none") };
    expect(bodied.routes.some((route) => route.body !== "none")).toBe(true);
    expect(bodiless.routes.length).toBeGreaterThan(0);

    const composed = composeEditorLanguages(
      {
        bodied: { accent: "border-hue-teal/40", console: true, consoleData: bodied },
        bodiless: { accent: "border-hue-blue/40", console: true, consoleData: bodiless },
      },
      {},
    );
    const text =
      'POST /collections/docs/points/scroll\n{"limit":1,"filter":{"must":[{"key":"a","match":{"value":2}}]}}';
    expect(composed.bodied.format?.(text)).toBe(formatConsole({ ...spec, id: "bodied" }, text));
    expect(composed.bodied.format?.(text)).not.toBe(text);
    expect(composed.bodiless.format).toBeUndefined();

    const monacoId = "acme-request";
    const { catalog } = plantedEditorEngine({
      console: { monacoId, accent: "border-hue-teal/40", consoleData: bodied },
    });
    const declared = declaredConsoleLanguages(catalog);
    expect(formatterForLanguage(monacoId as EditorLanguage, declared)?.(text)).toBe(
      formatConsole({ ...spec, id: monacoId }, text),
    );
    expect(formatterForLanguage(monacoId as EditorLanguage)).toBeUndefined();
    // A text the grammar refuses is refused by name, so the editor leaves it as written.
    expect(() =>
      formatterForLanguage(monacoId as EditorLanguage, declared)?.('POST /collections/docs/points/scroll\n{"a": 1,}'),
    ).toThrow(ConsoleRefusal);
    // A row Studio holds answers before the catalog's rows.
    expect(formatterForLanguage("json", { json: declared[monacoId] })).toBe(EDITOR_LANGUAGES.json.format);

    const bodilessEngine = plantedEditorEngine({
      console: { monacoId, accent: "border-hue-teal/40", consoleData: bodiless },
    });
    expect(
      formatterForLanguage(monacoId as EditorLanguage, declaredConsoleLanguages(bodilessEngine.catalog)),
    ).toBeUndefined();
  });

  // Every language Studio's registry holds has a formatter since LibreDB's language, the last without one, moved into
  // its provider package (#3182); a declared language without one is held above.
  test("answers none for an id that is no key", () => {
    expect(formatterForLanguage("not-a-language" as EditorLanguage)).toBeUndefined();
    expect(formatterForLanguage("toString" as EditorLanguage)).toBeUndefined();
  });
});

describe("the console field", () => {
  test("the rows whose census states a console carry their console languages, and no other row carries one", () => {
    const carrying = Object.entries(EDITOR_LANGUAGES)
      .filter(([, language]) => language.console !== undefined)
      .map(([key]) => key);
    // No language Studio states holds a console now that the last console engine moved into its provider package,
    // whose console is stated as data (the stated console's tests above), so no row carries one.
    expect(carrying.sort()).toEqual(statedIds((language) => language.console));
  });
});

describe("registerEditorLanguages", () => {
  test("registers each row's language and console once, and skips a row that carries neither", () => {
    const { monaco, registered } = recordingMonaco();
    const rows: Record<string, EditorLanguageContribution> = {
      first: {
        monacoId: "first",
        console: { spec: { ...GET_POST_STAND_IN, id: "first-console" }, routes: GET_POST_STAND_IN_ROUTES },
        accent: "a",
      },
      plain: { monacoId: "plain", accent: "b" },
      custom: {
        monacoId: "custom",
        register: (m) => {
          if (!m.languages.getLanguages().some((language) => language.id === "custom")) {
            m.languages.register({ id: "custom" });
          }
        },
        accent: "c",
      },
    };
    registerEditorLanguages(monaco, rows);
    registerEditorLanguages(monaco, rows);
    expect(registered.map((language) => language.id)).toEqual(["first-console", "custom"]);
  });

  test("registers the shipped languages Monaco does not ship, in the registry's order, once each, every console language after every other", () => {
    const { monaco, registered } = recordingMonaco();
    registerEditorLanguages(monaco);
    registerEditorLanguages(monaco);
    const ids = registered.map((language) => language.id);
    expect(ids).toEqual(Object.keys(EDITOR_LANGUAGES).filter((key) => key !== "sql" && key !== "json"));
    expect([...ids].sort()).toEqual(statedIds());
    // The order is held over the console languages the census states, none since the last console engine moved into
    // its provider package.
    const consoles = new Set(statedIds((language) => language.console));
    expect(ids).toEqual([...ids.filter((id) => !consoles.has(id)), ...ids.filter((id) => consoles.has(id))]);
  });
});

describe("the json row", () => {
  test("is declared in the shared layer with the accent Studio holds json with, and holds no completion source", async () => {
    const { JSON_EDITOR_LANGUAGE } = await import("@/lib/db/editor-language/json");
    // Format is the shared row's: every JSON request (Kafka's, MQTT's, the industrial engines') formats through it, so
    // no engine's module may change it. The accent is the one Studio holds for json, which no bundled declaration
    // needs to state.
    expect(EDITOR_LANGUAGES.json.format).toBe(JSON_EDITOR_LANGUAGE.format);
    expect(Object.hasOwn(JSON_EDITOR_LANGUAGE, "accent")).toBe(false);
    expect(EDITOR_LANGUAGES.json.accent).toBe(HELD_EDITOR_LANGUAGES.json.accent);
    expect(JSON_EDITOR_LANGUAGE.completions).toBeUndefined();
    expect(EDITOR_LANGUAGES.json.completions).toBeUndefined();
  });

  test("the shared json row imports no provider module", () => {
    const text = readFileSync(join(import.meta.dir, "..", "..", "..", "src/lib/db/editor-language/json.ts"), "utf8");
    expect(text).not.toMatch(/providers\//);
  });
});

describe("registerEditorCompletions", () => {
  const PLAIN_JSON: ProviderCapabilities = { queryLanguage: "json" } as ProviderCapabilities;
  const KAFKA: ProviderCapabilities = { queryLanguage: "json", queryDialect: "kafka" } as ProviderCapabilities;

  test("registers each completing language's source for that language alone", () => {
    for (const language of ["sql"] as const) {
      const { monaco, completions } = recordingMonaco();
      const disposable = registerEditorCompletions(monaco, language, {
        ...EMPTY_CONTEXT,
        sqlText: NO_CONNECTION_SQL_GRAMMAR,
      });
      expect(disposable, language).toBeDefined();
      expect(completions).toEqual([language]);
    }
  });

  test("registers no JSON source of Studio's, whether or not a dialect is declared", () => {
    const plain = recordingMonaco();
    expect(
      registerEditorCompletions(plain.monaco, "json", { ...EMPTY_CONTEXT, capabilities: PLAIN_JSON }),
    ).toBeUndefined();
    expect(plain.completions).toEqual([]);

    const bare = recordingMonaco();
    expect(registerEditorCompletions(bare.monaco, "json", EMPTY_CONTEXT)).toBeUndefined();
    expect(bare.completions).toEqual([]);

    const kafka = recordingMonaco();
    expect(registerEditorCompletions(kafka.monaco, "json", { ...EMPTY_CONTEXT, capabilities: KAFKA })).toBeUndefined();
    expect(kafka.completions).toEqual([]);
  });

  test("the SQL language registers no completion source for a context that hands it no SQL text row", () => {
    const none = recordingMonaco();
    expect(registerEditorCompletions(none.monaco, "sql", EMPTY_CONTEXT)).toBeUndefined();
    expect(none.completions).toEqual([]);
    const row = recordingMonaco();
    expect(
      registerEditorCompletions(row.monaco, "sql", { ...EMPTY_CONTEXT, sqlText: NO_CONNECTION_SQL_GRAMMAR }),
    ).toBeDefined();
    expect(row.completions).toEqual(["sql"]);
  });

  test("registers nothing for a language without a source, nor for an id that is no key", () => {
    const { monaco, completions } = recordingMonaco();
    for (const language of ["json"] as const) {
      expect(registerEditorCompletions(monaco, language, EMPTY_CONTEXT)).toBeUndefined();
    }
    expect(registerEditorCompletions(monaco, "toString" as EditorLanguage, EMPTY_CONTEXT)).toBeUndefined();
    expect(completions).toEqual([]);
  });
});
