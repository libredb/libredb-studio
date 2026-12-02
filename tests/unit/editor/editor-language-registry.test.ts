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
import type { ConsoleData } from "@libredb/provider-sdk/manifest";
import { ConsoleRefusal, parseConsole } from "@/lib/db/console/parser";
import {
  composeEditorLanguages,
  declaredConsoleLanguages,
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
} from "@/lib/db/editor-language/types";
import { BUNDLED_EDITOR_LANGUAGES } from "@/lib/db/engine-catalog/query-editor.generated";
import { MTC_CONSOLE_DIALECT, MTC_CONSOLE_ROUTES } from "@/lib/db/providers/industrial/mtconnect/routes";
import { MILVUS_CONSOLE, MILVUS_ROUTES } from "@/lib/db/providers/vector/milvus/routes";
import { QDRANT_CONSOLE, QDRANT_ROUTES as QDRANT_ROUTES_REAL } from "@/lib/db/providers/vector/qdrant/routes";
import type { ProviderCapabilities } from "@/lib/db/types";
import type { EditorLanguage as TabEditorLanguage } from "@/lib/editor/tab-language";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { NO_CONNECTION_SQL_GRAMMAR } from "@/lib/db/sql-grammar/no-connection";
import {
  consoleDataOf,
  QDRANT_ROUTES,
  QDRANT_STAND_IN,
  type RouteTableJson,
  standInRoutes,
} from "../../helpers/console-stand-ins";
import { censusOf } from "../../helpers/engine-census";
import { legacyEngineIds } from "../../helpers/shipped-engines";
import { craftedCatalog, engineIn, plantedEditorEngine } from "../../helpers/planted-editor-engine";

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
    expect(STATED_LANGUAGES.length).toBeGreaterThan(0);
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
  const milvusConsole = EDITOR_LANGUAGES.milvus.console;
  if (milvusConsole === undefined) throw new Error("the milvus editor language is no console dialect");
  const consoleOf = (id: string) => ({ ...milvusConsole, spec: { ...milvusConsole.spec, id } });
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
    // The registry is Studio's code composed with the generated record: each accent the declarations', in the code's
    // order, which is not the record's ascending one.
    for (const [key, row] of Object.entries(EDITOR_LANGUAGES)) {
      expect(row.accent, key).toBe(BUNDLED_EDITOR_LANGUAGES[key as EditorLanguage].accent);
      expect(row.console !== undefined, key).toBe(BUNDLED_EDITOR_LANGUAGES[key as EditorLanguage].console);
    }
    expect(Object.keys(EDITOR_LANGUAGES)).not.toEqual(Object.keys(BUNDLED_EDITOR_LANGUAGES));
    expect(sortedKeys(EDITOR_LANGUAGES)).toEqual(sortedKeys(BUNDLED_EDITOR_LANGUAGES));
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

    // MTConnect's row is composed from its declaration's data, equal to the table its guard derives.
    expect(JSON.stringify(EDITOR_LANGUAGES.mtconnect.console)).toBe(
      JSON.stringify({ spec: MTC_CONSOLE_DIALECT, routes: MTC_CONSOLE_ROUTES }),
    );
  });

  test("composeEditorLanguages refuses by name a console stated both as data and in Studio's code", () => {
    const facts = { gamma: { accent, console: true, consoleData: data } };
    const consoleCode = EDITOR_LANGUAGES.milvus.console;
    if (consoleCode === undefined) throw new Error("the milvus editor language is no console dialect");

    expect(() =>
      composeEditorLanguages(facts, {
        gamma: { monacoId: "gamma", console: { ...consoleCode, spec: { ...consoleCode.spec, id: "gamma" } } },
      }),
    ).toThrow('The editor language "gamma" is stated as console data, and Studio\'s code holds a row for it too.');
  });

  test("a package engine's console stated as data registers from its catalog entry, and draws, completes and refuses as the legacy row with the same data", () => {
    const legacy = EDITOR_LANGUAGES.mtconnect;
    const stated = BUNDLED_EDITOR_LANGUAGES.mtconnect.consoleData;
    if (legacy.console === undefined || stated === undefined) throw new Error("MTConnect states no console data");
    const monacoId = "acme-console";
    const { catalog } = plantedEditorEngine({ console: { monacoId, accent: legacy.accent, consoleData: stated } });

    const declared = declaredConsoleLanguages(catalog);
    expect(Object.keys(declared)).toEqual([monacoId]);
    expect(declared[monacoId]).toEqual({
      monacoId,
      console: { spec: { ...legacy.console.spec, id: monacoId }, routes: legacy.console.routes },
      accent: legacy.accent,
    });
    // The bundled catalog states no console its registry does not already hold.
    expect(
      declaredConsoleLanguages({
        ...catalog,
        engines: catalog.engines.filter((engine) => engine.id !== "acmeeditorjson"),
      }),
    ).toEqual({});

    const providers = providingMonaco();
    registerEditorLanguages(providers.monaco);
    registerEditorLanguages(providers.monaco, declared);
    expect(providers.registered.at(-1)).toBe(monacoId);
    expect(providers.registered.filter((id) => id === monacoId)).toHaveLength(1);

    const texts = [
      "GET /probe",
      "GET /Mazak/probe?deviceType=Machine",
      `GET /current?path=${encodeURIComponent('//DataItem[@category="CONDITION"]')}&at=12`,
      "GET /Mazak/current",
      "GET /sample?count=-3&from=18446744073709551615",
      "GET /Mazak/sample?to=9",
      "GET /assets?type=CuttingTool&removed=true",
      "GET /Mazak/assets?count=2",
      "GET /asset/OKUMA.1",
      "# a comment\nGET /probe",
      "GET /sample?count=",
      "GET /probe?count=5",
      "GET /sample?interval=100",
      'GET /current\n{"a":1}',
      "POST /probe",
      "GET /nowhere",
      "GET /{device}/probe",
      `GET /current?path=${"x".repeat(4096)}`,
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
    for (const text of texts) expect(answer(monacoId, text), text).toEqual(answer("mtconnect", text));
    for (const line of ["GET ", "POST ", "GET /cu"]) {
      expect(providers.completions(monacoId, line), line).toEqual(providers.completions("mtconnect", line));
    }
    expect(providers.completions(monacoId, "GET ").length).toBeGreaterThan(0);
  });

  test("two served engines stating one console id with different data are refused by name", () => {
    const stated = BUNDLED_EDITOR_LANGUAGES.mtconnect.consoleData;
    if (stated === undefined) throw new Error("MTConnect states no console data");
    const monacoId = "acme-console";
    const { catalog } = plantedEditorEngine({
      console: { monacoId, accent: "border-hue-teal/40", consoleData: stated },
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
    expect(statedIds((language) => language.formats).length).toBeGreaterThan(0);
    expect(formatted.sort()).toEqual(["sql", "json", ...statedIds((language) => language.formats)].sort());
  });

  test("SQL formats with the options QueryEditor always passed sql-formatter", () => {
    expect(formatterForLanguage("sql")?.("select id, name from users where id = 1 and name = 'a'")).toBe(
      "SELECT    id,\n          name\nFROM      users\nWHERE     id = 1\nAND       name = 'a'",
    );
  });

  // SF-041: formatted as PostgreSQL, QUALIFY was lower-cased and joined to the GROUP BY list.
  test("SQL on Snowflake's grammar formats QUALIFY as a clause of its own", () => {
    const typed =
      "select p.pid,p.name,count(*) from d_parent p join d_child c on c.pid=p.pid where p.pid>1 group by 1,2 qualify row_number() over (order by p.pid)<=5 order by 1";
    const formatted = formatterForLanguage("sql")?.(typed, resolveSqlGrammar("snowflake")) ?? "";
    expect(formatted).toContain("GROUP BY  1,\n          2\nQUALIFY   row_number()");
    expect(formatted).not.toContain(" qualify ");
    // A stage reference the PostgreSQL language broke into `@ stage` is refused instead, so the text stays as written.
    expect(() => formatterForLanguage("sql")?.("SELECT $1 FROM @stage t", resolveSqlGrammar("snowflake"))).toThrow();
  });

  test("the SQL formatter refuses, by name, a formatter language sql-formatter does not format", () => {
    const sql = formatterForLanguage("sql");
    const typed = "select a from t";
    const grammar = resolveSqlGrammar("postgres");

    for (const language of ["exampleformat", "constructor"]) {
      expect(() => sql?.(typed, { ...grammar, formatterLanguage: language })).toThrow(
        `The SQL formatter language "${language}" is not one sql-formatter formats.`,
      );
    }
    expect(sql?.(typed, { ...grammar, formatterLanguage: "postgresql" })).toBe(sql?.(typed));
  });

  test("every dialect but Snowflake formats SQL exactly as before", () => {
    const typed = "select a, b from t where a = 1 group by 1 qualify x = 1 order by 2";
    const sql = formatterForLanguage("sql");
    const before = sql?.(typed);
    for (const type of SHIPPED_DATABASE_TYPES.filter((t) => t !== "snowflake")) {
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

  test("a console request formats through formatConsole bound to its own dialect", () => {
    const milvus = 'POST /v2/vectordb/entities/query\n{"collectionName":"docs_int64","limit":10}';
    expect(formatterForLanguage("milvus")?.(milvus)).toBe(formatConsole(MILVUS_CONSOLE, milvus));
    const qdrant = 'POST /collections/docs/points/scroll\n{"limit":1,"with_payload":true}';
    expect(formatterForLanguage("qdrant")?.(qdrant)).toBe(formatConsole(QDRANT_CONSOLE, qdrant));
  });

  test("a console stated as data formats with the console formatter where a route takes a body, and has no formatter where none does", () => {
    const qdrantV1 = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "..", "fixtures", "vector", "routes", "qdrant-v1.json"), "utf8"),
    ) as RouteTableJson;
    const spec = { ...QDRANT_STAND_IN, maxTextBytes: 1_048_576 };
    const bodied = consoleDataOf(
      spec,
      standInRoutes(qdrantV1, () => "read"),
    );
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
    expect(formatterForLanguage("qdrant", { qdrant: declared[monacoId] })).toBe(EDITOR_LANGUAGES.qdrant.format);

    const stated = BUNDLED_EDITOR_LANGUAGES.mtconnect.consoleData;
    if (stated === undefined) throw new Error("MTConnect states no console data");
    const bodilessEngine = plantedEditorEngine({
      console: { monacoId, accent: "border-hue-teal/40", consoleData: stated },
    });
    expect(
      formatterForLanguage(monacoId as EditorLanguage, declaredConsoleLanguages(bodilessEngine.catalog)),
    ).toBeUndefined();
  });

  test("answers none for a language without one, and for an id that is no key", () => {
    for (const language of ["libredb", "redis", "promql", "etcd", "graph-cypher", "influxql", "mtconnect"] as const) {
      expect(formatterForLanguage(language)).toBeUndefined();
    }
    expect(formatterForLanguage("not-a-language" as EditorLanguage)).toBeUndefined();
    expect(formatterForLanguage("toString" as EditorLanguage)).toBeUndefined();
  });
});

describe("the console field", () => {
  test("the rows whose census states a console carry their console languages, and no other row carries one", () => {
    const carrying = Object.entries(EDITOR_LANGUAGES)
      .filter(([, language]) => language.console !== undefined)
      .map(([key]) => key);
    expect(statedIds((language) => language.console).length).toBeGreaterThan(0);
    expect(carrying.sort()).toEqual(statedIds((language) => language.console));
    // MTConnect's row is composed from the console its declaration states as data, which a test holds equal to the
    // table derived from the one its guard runs (#1722), so the row equals that table rather than being it.
    expect(EDITOR_LANGUAGES.mtconnect.console?.spec).toEqual(MTC_CONSOLE_DIALECT);
    expect(EDITOR_LANGUAGES.mtconnect.console?.routes).toEqual(MTC_CONSOLE_ROUTES);
    expect(EDITOR_LANGUAGES.milvus.console?.spec).toBe(MILVUS_CONSOLE);
    expect(EDITOR_LANGUAGES.milvus.console?.routes).toBe(MILVUS_ROUTES);
    expect(EDITOR_LANGUAGES.qdrant.console?.spec).toBe(QDRANT_CONSOLE);
    expect(EDITOR_LANGUAGES.qdrant.console?.routes).toBe(QDRANT_ROUTES_REAL);
  });
});

describe("registerEditorLanguages", () => {
  test("registers each row's language and console once, and skips a row that carries neither", () => {
    const { monaco, registered } = recordingMonaco();
    const rows: Record<string, EditorLanguageContribution> = {
      first: {
        monacoId: "first",
        console: { spec: { ...QDRANT_STAND_IN, id: "first-console" }, routes: QDRANT_ROUTES },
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
    const consoles = new Set(statedIds((language) => language.console));
    expect(consoles.size).toBeGreaterThan(0);
    expect(ids.findIndex((id) => consoles.has(id))).toBe(ids.length - consoles.size);
  });
});

describe("the json row", () => {
  test("is declared in the shared layer, and MongoDB contributes its completion source alone", async () => {
    const { JSON_EDITOR_LANGUAGE } = await import("@/lib/db/editor-language/json");
    const { MONGODB_JSON_COMPLETIONS } = await import("@/lib/db/providers/document/mongodb/editor-language");
    // Format is the shared row's: every JSON read request (Kafka's, MQTT's, the industrial engines') formats through
    // it, so no engine's module may change it. The accent is the one the declarations state for json.
    expect(EDITOR_LANGUAGES.json.format).toBe(JSON_EDITOR_LANGUAGE.format);
    expect(Object.hasOwn(JSON_EDITOR_LANGUAGE, "accent")).toBe(false);
    expect(EDITOR_LANGUAGES.json.accent).toBe(BUNDLED_EDITOR_LANGUAGES.json.accent);
    expect(JSON_EDITOR_LANGUAGE.completions).toBeUndefined();
    expect(EDITOR_LANGUAGES.json.completions).toBe(MONGODB_JSON_COMPLETIONS);
  });

  test("the shared json row imports no provider module", () => {
    const text = readFileSync(join(import.meta.dir, "..", "..", "..", "src/lib/db/editor-language/json.ts"), "utf8");
    expect(text).not.toMatch(/providers\//);
  });
});

describe("registerEditorCompletions", () => {
  const MONGO: ProviderCapabilities = { queryLanguage: "json" } as ProviderCapabilities;
  const KAFKA: ProviderCapabilities = { queryLanguage: "json", queryDialect: "kafka" } as ProviderCapabilities;

  test("registers each completing language's source for that language alone", () => {
    for (const language of ["sql", "graph-cypher", "influxql", "s3", "firestore"] as const) {
      const { monaco, completions } = recordingMonaco();
      const disposable = registerEditorCompletions(monaco, language, {
        ...EMPTY_CONTEXT,
        databaseType: "neo4j",
        sqlText: NO_CONNECTION_SQL_GRAMMAR,
      });
      expect(disposable, language).toBeDefined();
      expect(completions).toEqual([language]);
    }
  });

  test("registers MongoDB's JSON source where no dialect is declared, and none for a JSON read request", () => {
    const mongo = recordingMonaco();
    expect(registerEditorCompletions(mongo.monaco, "json", { ...EMPTY_CONTEXT, capabilities: MONGO })).toBeDefined();
    expect(mongo.completions).toEqual(["json"]);

    const bare = recordingMonaco();
    expect(registerEditorCompletions(bare.monaco, "json", EMPTY_CONTEXT)).toBeDefined();
    expect(bare.completions).toEqual(["json"]);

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
    for (const language of ["libredb", "redis", "promql", "etcd", "oxia", "kubectl", "milvus", "mtconnect"] as const) {
      expect(registerEditorCompletions(monaco, language, EMPTY_CONTEXT)).toBeUndefined();
    }
    expect(registerEditorCompletions(monaco, "toString" as EditorLanguage, EMPTY_CONTEXT)).toBeUndefined();
    expect(completions).toEqual([]);
  });
});
