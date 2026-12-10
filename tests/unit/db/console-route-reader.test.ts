/**
 * The `console-route` reader (src/lib/db/console-route-reader.ts): the confirmation gate's reader of a console an
 * engine states as data, which names the class of the one route a text matches, read with the SDK's console grammar,
 * and the row a statement language naming it compiles to (`statementLanguageRow`).
 *
 * The planted console (tests/helpers/console-route-engine.ts) is the GET and POST stand-in over its eight read routes
 * and three routes stated as `write`, `destructive` and `admin`. The planted package
 * engine states it with a statement language naming the reader, served through the server's composer and the
 * browser's catalog copy (tests/helpers/planted-editor-engine.ts), so the verdicts below are read through
 * `confirmationVerdict` over the record's reading, as the run routes read it, and over the entry's, as the web editor
 * reads it. No file is read, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import { parseConsole, RequestRefusal } from "@libredb/provider-sdk/console";
import {
  type ConsoleData,
  composeStatementLanguageData,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { consoleRouteReader } from "@/lib/db/console-route-reader";
import { declaredConsoleLanguage } from "@/lib/db/declared-console-table";
import { engineStatementLanguageRow } from "@/lib/db/destructive-commands";
import { engineLanguageSha256 } from "@/lib/db/language-digest";
import { rowRefusal, statedConsole, statementLanguageRow } from "@/lib/db/statement-language-row";
import { confirmationVerdict } from "@/lib/editor/statement-analysis";
import { readingOfEngine, readingOfRecord } from "@/lib/sql/dangerous-query";
import {
  CONSOLE_ROUTE_DATA,
  CONSOLE_ROUTE_MONACO_ID,
  CONSOLE_ROUTE_ROUTES,
  CONSOLE_ROUTE_SPEC,
  CONSOLE_ROUTE_TEXT_BYTES,
  consoleRouteLanguageData,
} from "../../helpers/console-route-engine";
import { consoleDataOf } from "../../helpers/console-stand-ins";
import { plantedEditorEngine } from "../../helpers/planted-editor-engine";

const ENGINE = "acmeconsoleroute";

/** One text of each class the planted table states. */
const CLASSED: readonly (readonly [string, string])[] = [
  ["GET /collections", "read"],
  ["GET /collections/docs/points/42", "read"],
  ['POST /collections/docs/points/query\n{"limit": 1}', "read"],
  ['POST /collections/docs/points/payload\n{"payload": {"a": 1}, "points": [1]}', "write"],
  ['POST /collections/docs/points/delete\n{"points": [1]}', "destructive"],
  ["POST /cluster/recover", "admin"],
];

/** Texts the grammar refuses: an unknown method and route, a fragment, a query key no route takes, a broken body. */
const GRAMMAR_REFUSED: readonly string[] = [
  "DELETE /collections/docs",
  "GET /nowhere",
  "GET /collections/docs#points",
  "GET /collections?wait=true",
  'POST /collections/docs/points/query\n{"limit": 1,}',
  "",
];

/** Texts whose path parameter, decoded, is not one plain segment, each matched to a read route by the grammar. */
const NOT_PLAIN: readonly string[] = [
  "GET /collections/..",
  "GET /collections/.",
  "GET /collections/%2e%2e",
  "GET /collections/a%2Fb",
  "GET /collections/a%23b",
  "GET /collections/a%3Fb",
  "GET /collections/a%5Cb",
  "GET /collections/a%00b",
  "GET /collections/a%0Ab",
  "GET /collections/a%7Fb",
  "GET /collections/a%C2%85b",
  "GET /collections/a%25b",
  'POST /collections/a%23/points/query\n{"limit": 1}',
];

/** The SDK grammar's own sentence for `text`, or undefined where it reads it. */
function grammarSentence(text: string): string | undefined {
  try {
    parseConsole(CONSOLE_ROUTE_SPEC, declaredConsoleLanguage(CONSOLE_ROUTE_MONACO_ID, CONSOLE_ROUTE_DATA).routes, text);
    return undefined;
  } catch (error) {
    if (error instanceof RequestRefusal) return error.message;
    throw error;
  }
}

/** The planted engine stating the console and `data`, its register row granting the language under `digest`. */
function planted(data: NonNullable<StatementLanguageData> = consoleRouteLanguageData(), digest?: string) {
  return plantedEditorEngine({
    console: { monacoId: CONSOLE_ROUTE_MONACO_ID, accent: "border-hue-teal/40", consoleData: CONSOLE_ROUTE_DATA },
    grantedLanguage: true,
    languageData: data,
    ...(digest === undefined ? {} : { grantedLanguageSha256: digest }),
  });
}

/**
 * A crafted corpus over the planted table: one request per route, each path parameter filled and an empty body where
 * the route takes one, then the texts the grammar refuses and the texts that name no plain segment.
 */
function corpusTexts(): string[] {
  const requests = CONSOLE_ROUTE_ROUTES.map((route) => {
    const path = Object.entries(route.params).reduce(
      (template, [name, kind]) => template.replace(`{${name}}`, kind === "point-id" ? "42" : "docs"),
      route.template,
    );
    return `${route.method} /${path}${route.body === "none" ? "" : "\n{}"}`;
  });
  return [...requests, ...GRAMMAR_REFUSED, ...NOT_PLAIN];
}

describe("the console-route reader", () => {
  test("a declared console-route reader answers each route's class, and unreadable text asks", () => {
    const reader = consoleRouteReader(CONSOLE_ROUTE_MONACO_ID, CONSOLE_ROUTE_DATA);
    for (const [text, klass] of CLASSED) {
      expect([text, reader.read(text), reader.refuse(text)]).toEqual([text, [klass], undefined]);
    }
    // A text the grammar refuses names nothing, so it asks, and is refused with the grammar's own sentence.
    for (const text of GRAMMAR_REFUSED) {
      const sentence = grammarSentence(text);
      expect(sentence).toBeString();
      expect([text, reader.read(text), reader.refuse(text)]).toEqual([text, undefined, sentence]);
    }
    // A path parameter the grammar reads but that is not one plain segment names nothing, so the gate asks; the
    // grammar refuses none of them, so the package's own rules answer them when the request is sent.
    for (const text of NOT_PLAIN) {
      expect([text, grammarSentence(text), reader.read(text), reader.refuse(text)]).toEqual([
        text,
        undefined,
        undefined,
        undefined,
      ]);
    }
    // A segment that holds dots, percent-free, beside other characters is plain.
    expect(reader.read("GET /collections/a.b..c")).toEqual(["read"]);
    expect(reader.read("GET /collections/...")).toEqual(["read"]);
  });

  test("a path parameter that names a sibling literal route once encoded as a package sends it names nothing", () => {
    // Two routes of one method: a parameter route stated as a read, and a literal sibling stated as destructive. The
    // grammar matches a percent-encoded literal segment to the parameter route, but its decoded value, encoded as a
    // package sends it, names the literal route, so the class the text matched does not vouch for the request sent.
    const data = consoleDataOf(CONSOLE_ROUTE_SPEC, [
      {
        method: "POST",
        template: "items/{id}",
        op: "item",
        class: "read",
        params: { id: "name" },
        query: {},
        body: "none",
      },
      {
        method: "POST",
        template: "items/purge",
        op: "purge",
        class: "destructive",
        params: {},
        query: {},
        body: "none",
      },
    ]);
    const reader = consoleRouteReader(CONSOLE_ROUTE_MONACO_ID, data);
    expect(reader.read("POST /items/purge")).toEqual(["destructive"]);
    expect(reader.read("POST /items/other")).toEqual(["read"]);
    for (const text of ["POST /items/%70urge", "POST /items/%70%75%72%67%65", "POST items/%70urge"]) {
      expect([text, reader.read(text), reader.refuse(text)]).toEqual([text, undefined, undefined]);
    }
    // A name a package sends percent-encoded still reads as its route, written either way.
    expect(reader.read("POST /items/%C3%A9")).toEqual(["read"]);
    expect(reader.read("POST /items/\u00e9")).toEqual(["read"]);
    expect(reader.read("POST /items/a%2Db")).toEqual(["read"]);
  });

  test("a console that leaves shortForm, bodyComments and a route's query out refuses a route written without the prefix, a // after the request line and a query string", () => {
    // One read route under the planted dialect, stating the three facts at their none as the manifests did before #3253,
    // and leaving them out as they do since: the reader of each refuses the same three texts with the same sentences.
    const { shortForm: _short, bodyComments: _comments, ...dialect } = CONSOLE_ROUTE_DATA.dialect;
    const route = { method: "GET", template: "collections", op: "list", class: "read", body: "none" } as const;
    const leftOut: ConsoleData = { dialect, routes: [route] };
    const statingNone = {
      dialect: { ...dialect, shortForm: false, bodyComments: false },
      routes: [{ ...route, params: [], query: [] }],
    } as unknown as ConsoleData;
    const texts = ["GET collections", "GET /collections\n// a note", "GET /collections?wait=true"];
    const refusals = (data: ConsoleData) => {
      const reader = consoleRouteReader(CONSOLE_ROUTE_MONACO_ID, data);
      return texts.map((text) => [text, reader.read(text), reader.refuse(text)]);
    };

    const expected = refusals(statingNone);
    for (const [text, read, refusal] of expected)
      expect([text, read, typeof refusal]).toEqual([text, undefined, "string"]);
    expect(refusals(leftOut)).toEqual(expected);
    expect(consoleRouteReader(CONSOLE_ROUTE_MONACO_ID, leftOut).read("GET /collections")).toEqual(["read"]);
  });

  test("a statement language naming the console-route reader compiles to a row of the reader, its asking classes and the dialect's bound", () => {
    const console = statedConsole(CONSOLE_ROUTE_MONACO_ID, CONSOLE_ROUTE_DATA);
    const row = statementLanguageRow(ENGINE, composeStatementLanguageData(consoleRouteLanguageData()), console, null);
    if (row === null) throw new Error("the console-route language compiled to no row");
    expect(Object.isFrozen(row)).toBe(true);
    expect([...row.operations]).toEqual(["write", "destructive", "admin"]);
    expect(Object.keys(row).sort()).toEqual([
      "decidesAlone",
      "maxTextBytes",
      "operations",
      "read",
      "refuse",
      "safetyAnalysis",
    ]);
    expect([row.decidesAlone, row.safetyAnalysis, row.maxTextBytes]).toEqual([true, false, CONSOLE_ROUTE_TEXT_BYTES]);
    for (const [text, klass] of CLASSED) expect(row.read(text)).toEqual([klass]);
    expect(rowRefusal(row, "DELETE /collections/docs")).toBe(grammarSentence("DELETE /collections/docs"));
    expect(rowRefusal(row, `GET /collections\n${"#".repeat(CONSOLE_ROUTE_TEXT_BYTES)}`)).toStartWith(
      "The statement is ",
    );

    // No console is no stated class: a host defect, since admission refuses the reader without one.
    expect(statedConsole(CONSOLE_ROUTE_MONACO_ID, undefined)).toBeNull();
    expect(() =>
      statementLanguageRow(ENGINE, composeStatementLanguageData(consoleRouteLanguageData()), null, null),
    ).toThrow(/The engine "acmeconsoleroute" declares the console-route reader and states no console as data/);
    // The reader that names no operation reads no console, whether or not one is stated.
    const namesNone = composeStatementLanguageData(consoleRouteLanguageData());
    const none = statementLanguageRow(
      ENGINE,
      { ...namesNone, confirmation: { ...namesNone.confirmation, reader: "names-no-operation", operations: [] } },
      console,
      null,
    );
    expect(none?.read("POST /cluster/recover")).toEqual([]);
    expect(none?.refuse).toBeUndefined();
  });

  test("a package console engine's run is classified by its stated route classes only under the digest that covers them", () => {
    const { engine, record } = planted();
    const server = readingOfRecord(record);
    const browser = readingOfEngine(engine);
    const verdicts = (text: string) => [
      confirmationVerdict(text, server, "conn").decision,
      confirmationVerdict(text, browser, "conn").decision,
    ];
    for (const [text, klass] of CLASSED) {
      const decision = klass === "read" ? "run" : "confirm";
      expect([text, verdicts(text)]).toEqual([text, [decision, decision]]);
    }
    for (const text of [...GRAMMAR_REFUSED, ...NOT_PLAIN]) {
      // Refused or unreadable: asks wherever the row's refusal is not read first, as the server's run gate reads it.
      expect([text, verdicts(text)]).toEqual([text, ["confirm", "confirm"]]);
    }
    for (const text of GRAMMAR_REFUSED) {
      expect([
        text,
        rowRefusal(record.statementLanguageRow, text),
        rowRefusal(engineStatementLanguageRow(engine), text),
      ]).toEqual([text, grammarSentence(text), grammarSentence(text)]);
    }

    // The browser and the server answer alike for every text of the crafted corpus over the planted table.
    const texts = corpusTexts();
    expect(texts.length).toBeGreaterThan(0);
    const answered = new Set<string>();
    for (const text of texts) {
      const fromServer = [rowRefusal(record.statementLanguageRow, text), verdicts(text)[0]];
      const fromBrowser = [rowRefusal(engineStatementLanguageRow(engine), text), verdicts(text)[1]];
      expect(fromBrowser).toEqual(fromServer);
      answered.add(`${fromServer[0] === undefined ? "sent" : "refused"} ${fromServer[1]}`);
    }
    // Vacuity: the corpus holds texts that run, texts of the planted asking routes, and texts the grammar refuses.
    expect([...answered].sort()).toEqual(["refused confirm", "sent confirm", "sent run"]);

    // A register row whose digest is not the one covering this console, the digest of the data alone or of the same
    // data beside a console stating one class otherwise, reviews another language: every statement asks, a read too.
    const reclassed = structuredClone(CONSOLE_ROUTE_DATA) as unknown as { routes: { class: string }[] };
    (reclassed.routes.at(-1) as { class: string }).class = "read";
    const data = consoleRouteLanguageData();
    for (const stale of [
      engineLanguageSha256({ statementLanguageData: data, editor: { language: {} } }),
      engineLanguageSha256({
        statementLanguageData: data,
        editor: { language: { consoleData: reclassed as unknown as typeof CONSOLE_ROUTE_DATA } },
      }),
    ]) {
      const unreviewed = planted(data, stale as string);
      for (const [text] of CLASSED) {
        expect([text, confirmationVerdict(text, readingOfRecord(unreviewed.record), "conn").decision]).toEqual([
          text,
          "confirm",
        ]);
        expect([text, confirmationVerdict(text, readingOfEngine(unreviewed.engine), "conn").decision]).toEqual([
          text,
          "confirm",
        ]);
      }
    }
  });
});
