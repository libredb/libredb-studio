/**
 * The names an engine declaration states that Studio must hold (src/lib/provider-host/held-names.ts): its explain
 * format, its query language, its Monaco language and its formatter language; its query dialect is its own name. The
 * check is pure and reads only the tables it is handed, so these cases hand it small tables of made-up names, and each
 * engine states a dialect, which no case's answer reads.
 */
import { describe, expect, test } from "bun:test";
import type { ConsoleData, EditorCompletion, EditorTokenizer } from "@libredb/provider-sdk/manifest";
import { type HeldNames, type NamingEngine, unheldNamePointers } from "@/lib/provider-host/held-names";

const HELD: HeldNames = Object.freeze({
  explainFormats: Object.freeze(["example-plan"]),
  queryLanguages: Object.freeze(["exampleql"]),
  monacoLanguages: Object.freeze(["example-editor", "example-shipped"]),
  editorOwnLanguages: Object.freeze(["example-shipped"]),
  formatterLanguages: Object.freeze(["exampleformat"]),
});

/** An engine stating every held name and a dialect, with `change` applied. */
function engine(change: (draft: Draft) => void = () => {}): NamingEngine {
  const draft: Draft = {
    explainFormat: "example-plan",
    dialect: "exampledialect",
    queryLanguage: "exampleql",
    monacoId: "example-editor",
    formatterLanguage: "exampleformat",
  };
  change(draft);
  // Built into a local first: a dialect is a member of the declaration `NamingEngine` does not read.
  const stated = {
    editor: {
      explainFormat: draft.explainFormat,
      dialect:
        draft.dialect === null
          ? null
          : {
              name: draft.dialect,
              offersColumnProfiling: false,
              offersCodeGeneration: false,
              offersCountQuery: false,
              offersSqlExport: false,
              historyMask: null,
              generators: null,
            },
      language: { queryLanguage: draft.queryLanguage, monacoId: draft.monacoId },
    },
    sqlText: { grammar: { formatterLanguage: draft.formatterLanguage } },
  };
  return stated;
}

interface Draft {
  explainFormat: string | null;
  dialect: string | null;
  queryLanguage: string;
  monacoId: string;
  formatterLanguage: string;
}

describe("unheldNamePointers", () => {
  test("an engine stating only held names has no unheld name", () => {
    expect(unheldNamePointers(engine(), HELD)).toEqual([]);
  });

  test("the dialect is not a held name; the Monaco language and the query language are", () => {
    const own = engine((draft) => {
      draft.dialect = "otherdialect";
      draft.queryLanguage = "otherql";
      draft.monacoId = "other-editor";
    });

    expect(unheldNamePointers(own, HELD)).toEqual(["/editor/language/queryLanguage", "/editor/language/monacoId"]);
  });

  test("each member alone that names what Studio does not hold is its one pointer", () => {
    const cases: [(draft: Draft) => void, string][] = [
      [(draft) => (draft.explainFormat = "other-plan"), "/editor/explainFormat"],
      [(draft) => (draft.queryLanguage = "otherql"), "/editor/language/queryLanguage"],
      [(draft) => (draft.monacoId = "other-editor"), "/editor/language/monacoId"],
      [(draft) => (draft.formatterLanguage = "otherformat"), "/sqlText/grammar/formatterLanguage"],
    ];
    for (const [change, pointer] of cases) {
      expect(unheldNamePointers(engine(change), HELD)).toEqual([pointer]);
    }
  });

  test("every unheld name is a pointer, in the manifest's member order", () => {
    const two = engine((draft) => {
      draft.formatterLanguage = "otherformat";
      draft.explainFormat = "other-plan";
    });
    const all = engine((draft) => {
      draft.explainFormat = "other-plan";
      draft.queryLanguage = "otherql";
      draft.monacoId = "other-editor";
      draft.formatterLanguage = "otherformat";
    });

    expect(unheldNamePointers(two, HELD)).toEqual(["/editor/explainFormat", "/sqlText/grammar/formatterLanguage"]);
    expect(unheldNamePointers(all, HELD)).toEqual([
      "/editor/explainFormat",
      "/editor/language/queryLanguage",
      "/editor/language/monacoId",
      "/sqlText/grammar/formatterLanguage",
    ]);
  });

  test("an inherited member of an object is never a held name", () => {
    const inherited = engine((draft) => {
      draft.queryLanguage = "toString";
      draft.monacoId = "constructor";
      draft.formatterLanguage = "valueOf";
      draft.explainFormat = "constructor";
    });

    expect(unheldNamePointers(inherited, HELD)).toHaveLength(4);
  });

  test("a null explain format states no name, so it is no pointer", () => {
    const none = engine((draft) => {
      draft.explainFormat = null;
      draft.dialect = null;
    });

    expect(unheldNamePointers(none, HELD)).toEqual([]);
  });

  test("each other explain format an engine declares is held as its explain format is, each unheld one its own pointer", () => {
    const stated = (alternatives: readonly string[]): NamingEngine => {
      const base = engine();
      return { ...base, editor: { ...base.editor, explainFormatAlternatives: alternatives } };
    };

    expect(
      unheldNamePointers(stated(["example-plan-text"]), {
        ...HELD,
        explainFormats: ["example-plan", "example-plan-text"],
      }),
    ).toEqual([]);
    expect(
      unheldNamePointers(stated(["other-plan", "example-plan-text", "constructor"]), {
        ...HELD,
        explainFormats: ["example-plan", "example-plan-text"],
      }),
    ).toEqual(["/editor/explainFormatAlternatives/0", "/editor/explainFormatAlternatives/2"]);
  });

  test("an engine whose sqlText is null states no formatter language", () => {
    const unheld = engine((draft) => {
      draft.explainFormat = "unheld-plan";
      draft.formatterLanguage = "unheldformat";
    });

    expect(unheldNamePointers({ ...unheld, sqlText: null }, HELD)).toEqual(["/editor/explainFormat"]);
    expect(unheldNamePointers(unheld, HELD)).toEqual(["/editor/explainFormat", "/sqlText/grammar/formatterLanguage"]);
  });

  test("a Monaco id an engine states with its console as data is held by that data, and the same id with no data is not", () => {
    const consoleData: ConsoleData = {
      dialect: {
        methods: ["GET"],
        pathPrefix: "/",
        shortForm: false,
        commentMarkers: ["#"],
        bodyComments: false,
        maxTextBytes: 4096,
        maxDepth: 32,
        maxNodes: 4096,
        maxNumericLeaves: 262_144,
        maxScalarLeaves: 32_768,
      },
      routes: [{ method: "GET", template: "items", op: "items", class: "read", params: [], query: [], body: "none" }],
    };
    const unheldConsole = engine((draft) => (draft.monacoId = "unheld-console"));
    const stating: NamingEngine = {
      ...unheldConsole,
      editor: { ...unheldConsole.editor, language: { ...unheldConsole.editor.language, consoleData } },
    };

    expect(unheldNamePointers(stating, HELD)).toEqual([]);
    expect(unheldNamePointers(unheldConsole, HELD)).toEqual(["/editor/language/monacoId"]);
  });

  test("a Monaco id an engine states with its tokenizer as data is held by that data, and the same id with no data is not", () => {
    const unheldTokenizer = engine((draft) => (draft.monacoId = "unheld-tokenizer"));

    expect(unheldNamePointers(withLanguageData(unheldTokenizer, { tokenizerData: TOKENIZER }), HELD)).toEqual([]);
    expect(unheldNamePointers(unheldTokenizer, HELD)).toEqual(["/editor/language/monacoId"]);
  });

  test("a console or tokenizer stated as data under a Monaco id the installed editor registers itself is unheld, and that id with no data is held where Studio holds it", () => {
    const shipped = engine((draft) => (draft.monacoId = "example-shipped"));

    expect(unheldNamePointers(withLanguageData(shipped, { consoleData: CONSOLE }), HELD)).toEqual([
      "/editor/language/monacoId",
    ]);
    expect(unheldNamePointers(withLanguageData(shipped, { tokenizerData: TOKENIZER }), HELD)).toEqual([
      "/editor/language/monacoId",
    ]);
    expect(unheldNamePointers(shipped, HELD)).toEqual([]);
    expect(unheldNamePointers(shipped, { ...HELD, monacoLanguages: Object.freeze(["example-editor"]) })).toEqual([
      "/editor/language/monacoId",
    ]);
    // An inherited member of an array is never one of the editor's own languages.
    const inherited = engine((draft) => (draft.monacoId = "constructor"));
    expect(unheldNamePointers(withLanguageData(inherited, { tokenizerData: TOKENIZER }), HELD)).toEqual([]);
  });

  test("a tokenizer stated with a completion table beside one of Studio's editor languages is held for completion, and one stated alone there is not", () => {
    const beside = { tokenizerData: TOKENIZER, completionData: COMPLETION };
    // Under a language Studio holds, the installed editor's own included: the tokenizer reads the cursor's position
    // for the table alone, so the language stays Studio's and the editor's own.
    for (const monacoId of ["example-shipped", "example-editor"]) {
      const held = engine((draft) => (draft.monacoId = monacoId));
      expect(unheldNamePointers(withLanguageData(held, beside), HELD)).toEqual([]);
      expect(unheldNamePointers(withLanguageData(held, { tokenizerData: TOKENIZER }), HELD)).toEqual([
        "/editor/language/monacoId",
      ]);
    }
    // Under an id of the installed editor's that Studio does not hold, the editor's own language would draw the tabs.
    const ownUnheld = engine((draft) => (draft.monacoId = "example-shipped"));
    expect(
      unheldNamePointers(withLanguageData(ownUnheld, beside), {
        ...HELD,
        monacoLanguages: Object.freeze(["example-editor"]),
      }),
    ).toEqual(["/editor/language/monacoId"]);
    // Under an id of the engine's own, the tokenizer draws the language, the table beside it or not.
    const own = engine((draft) => (draft.monacoId = "unheld-tokenizer"));
    expect(unheldNamePointers(withLanguageData(own, beside), HELD)).toEqual([]);
  });
});

/** A console stated as data: one route, of the dialect's least bounds. */
const CONSOLE: ConsoleData = {
  dialect: {
    methods: ["GET"],
    pathPrefix: "/",
    shortForm: false,
    commentMarkers: ["#"],
    bodyComments: false,
    maxTextBytes: 4096,
    maxDepth: 32,
    maxNodes: 4096,
    maxNumericLeaves: 262_144,
    maxScalarLeaves: 32_768,
  },
  routes: [{ method: "GET", template: "items", op: "items", class: "read", params: [], query: [], body: "none" }],
};

/** A tokenizer stated as data: one state drawing digits as numbers. */
const TOKENIZER: EditorTokenizer = {
  ignoreCase: false,
  wordLists: [],
  states: [{ name: "root", rules: [{ pattern: "\\d+", token: "number" }] }],
  lineComment: null,
  autoClosingPairs: [],
};

/** A completion table stated as data beside `TOKENIZER`: one word list, offered from its one state. */
const COMPLETION: EditorCompletion = {
  triggerCharacters: [],
  wordLists: [{ name: "digits", kind: "value", words: ["0"] }],
  nameLists: [],
  positions: [{ states: ["root"], typed: { tokens: ["number"], run: false }, offers: [{ words: "digits" }] }],
};

/** `stated` with `data` added to its language. */
function withLanguageData(
  stated: NamingEngine,
  data: {
    readonly consoleData?: ConsoleData;
    readonly tokenizerData?: EditorTokenizer;
    readonly completionData?: EditorCompletion;
  },
): NamingEngine {
  return { ...stated, editor: { ...stated.editor, language: { ...stated.editor.language, ...data } } };
}
