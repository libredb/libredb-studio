/**
 * A console stated as data and the `console-route` reader kind that reads its route classes for the confirmation
 * gate: each rule the manifest schema states, and each the validator adds, refused by its rule at its own pointer.
 *
 * Each case starts from the minimal fixture stating a console of one read route and three routes of the other classes,
 * and a statement language whose confirmation reader is `console-route`, changes one thing, and asserts the exact
 * refusal list. No file but the fixture is read, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  compileManifestValidator,
  type ManifestRefusal,
  refusalSentence,
  type SchemaRefusal,
  type SchemaRefusalRule,
} from "@libredb/provider-sdk/manifest";

const SCHEMA_BYTES = readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"));
const validator = compileManifestValidator(SCHEMA_BYTES);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest each case bends into a shape the schema refuses.
type Json = Record<string, any>;

const LANGUAGE = "/engines/0/editor/language";
const CONSOLE_DATA = `${LANGUAGE}/consoleData`;
const ROUTES = `${CONSOLE_DATA}/routes`;
const CONFIRMATION = "/engines/0/statementLanguageData/confirmation";

function refusal(rule: SchemaRefusalRule, pointer: string): SchemaRefusal {
  return { code: "PROVIDER_SCHEMA_INVALID", rule, pointer };
}

function refusalsFor(value: unknown): readonly ManifestRefusal[] {
  const verdict = validator.validate(value);
  return verdict.admitted ? [] : verdict.refusals;
}

/** One route of `klass`, its params the placeholders its template writes, each a name, left out where it writes none. */
const route = (method: string, template: string, klass: string, body = "none"): Json => {
  const params = [...template.matchAll(/\{([^}]*)\}/g)].map((match) => ({ name: match[1] ?? "", kind: "name" }));
  return { method, template, op: `op/${klass}`, class: klass, ...(params.length > 0 ? { params } : {}), body };
};

/** A console of two methods: a read, and one route of each class that is not a read. */
function consoleData(): Json {
  return {
    dialect: {
      methods: ["GET", "POST", "DELETE"],
      pathPrefix: "/v1/",
      shortForm: true,
      commentMarkers: ["#"],
      maxTextBytes: 65_536,
      maxDepth: 32,
      maxNodes: 4096,
      maxNumericLeaves: 262_144,
      maxScalarLeaves: 32_768,
    },
    routes: [
      route("GET", "items/{item}", "read"),
      route("POST", "items/{item}", "write", "required"),
      route("DELETE", "items/{item}", "destructive"),
      route("POST", "admin/reset", "admin"),
    ],
  };
}

/** The minimal fixture stating `consoleData()` and a `console-route` language asking about every class but read. */
function manifest(change: (draft: Json) => void = () => {}): Json {
  const draft = JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/minimal-manifest.json"), "utf8"));
  const engine = draft.engines[0];
  Object.assign(engine.editor.language, {
    queryLanguage: "json",
    monacoId: "exampleconsole",
    consoleData: consoleData(),
  });
  engine.statementLanguageData = {
    name: "examplerest",
    confirmation: {
      operations: ["write", "destructive", "admin"],
      reader: "console-route",
      decidesAlone: true,
      maxTextBytes: 65_536,
    },
    agent: null,
  };
  change(draft);
  return draft;
}

const languageOf = (m: Json): Json => m.engines[0].editor.language;
const confirmationOf = (m: Json): Json => m.engines[0].statementLanguageData.confirmation;

describe("a console's route classes read by the confirmation gate", () => {
  test("a console with an unknown route class, an unbounded route table or a template outside the grammar is refused by pointer", () => {
    expect(refusalsFor(manifest())).toEqual([]);

    const cases: [(m: Json) => void, SchemaRefusal][] = [
      [(m) => (languageOf(m).consoleData.routes[0].class = "audit"), refusal("value-not-allowed", `${ROUTES}/0/class`)],
      [
        (m) =>
          (languageOf(m).consoleData.routes = Array.from({ length: 65 }, (_, index) =>
            route("GET", `r${index}`, "read"),
          )),
        refusal("too-many", ROUTES),
      ],
      [
        (m) => (languageOf(m).consoleData.routes[0].template = "items//{item}"),
        refusal("pattern-mismatch", `${ROUTES}/0/template`),
      ],
      [
        (m) => (languageOf(m).consoleData.routes[0].template = "items/{item"),
        refusal("pattern-mismatch", `${ROUTES}/0/template`),
      ],
    ];
    for (const [change, expected] of cases) expect(refusalsFor(manifest(change))).toContainEqual(expected);
  });

  test("a route template or prefix with a dot segment is refused by pointer", () => {
    for (const template of ["..", ".", "items/..", "../items", "items/./{item}", "./{item}"]) {
      const changed = manifest((m) => {
        languageOf(m).consoleData.routes[0].template = template;
        if (template.includes("{item}")) languageOf(m).consoleData.routes[0].params = [{ name: "item", kind: "name" }];
        else delete languageOf(m).consoleData.routes[0].params;
      });
      expect([template, refusalsFor(changed)]).toEqual([
        template,
        [refusal("pattern-mismatch", `${ROUTES}/0/template`)],
      ]);
    }
    for (const pathPrefix of ["/../", "/./", "/v1/../", "/./v1/"]) {
      const changed = manifest((m) => (languageOf(m).consoleData.dialect.pathPrefix = pathPrefix));
      expect([pathPrefix, refusalsFor(changed)]).toEqual([
        pathPrefix,
        [refusal("pattern-mismatch", `${CONSOLE_DATA}/dialect/pathPrefix`)],
      ]);
    }
    // A segment that holds dots beside other characters is one plain segment, admitted.
    for (const template of ["...", ".well-known/{item}", "items/a.b", "items/..x", "v1.2/{item}"]) {
      const changed = manifest((m) => {
        languageOf(m).consoleData.routes[0].template = template;
        if (template.includes("{item}")) languageOf(m).consoleData.routes[0].params = [{ name: "item", kind: "name" }];
        else delete languageOf(m).consoleData.routes[0].params;
      });
      expect([template, refusalsFor(changed)]).toEqual([template, []]);
    }
    for (const pathPrefix of ["/", "/.well-known/", "/v1.2/", "/.../"]) {
      const changed = manifest((m) => (languageOf(m).consoleData.dialect.pathPrefix = pathPrefix));
      expect([pathPrefix, refusalsFor(changed)]).toEqual([pathPrefix, []]);
    }
  });

  test("a console-route reader is admitted only with the console it reads, its asking classes and its one text bound, each refusal by pointer", () => {
    // The reader reads the console its own engine states, so a language with none is refused at the reader.
    const unconsoled = manifest((m) => {
      delete languageOf(m).consoleData;
    });
    expect(refusalsFor(unconsoled)).toEqual([refusal("console-route-without-console", `${CONFIRMATION}/reader`)]);

    // The operations are exactly the classes that ask: never read, never a word that is no class, and every class
    // other than read that a route of the table states.
    const operations = (...listed: string[]) => manifest((m) => (confirmationOf(m).operations = listed));
    for (const listed of [
      ["read", "write", "destructive", "admin"],
      ["write", "destructive", "admin", "drop"],
      ["write", "destructive"],
      [],
    ]) {
      expect([listed, refusalsFor(operations(...listed))]).toEqual([
        listed,
        [refusal("console-route-operations", `${CONFIRMATION}/operations`)],
      ]);
    }
    expect(refusalsFor(operations("admin", "destructive", "write"))).toEqual([]);
    // A table whose routes all read asks about no class, and may list none, or the classes it states no route of.
    const readsOnly = (...listed: string[]) =>
      manifest((m) => {
        languageOf(m).consoleData.routes = [route("GET", "items/{item}", "read")];
        confirmationOf(m).operations = listed;
      });
    expect(refusalsFor(readsOnly())).toEqual([]);
    expect(refusalsFor(readsOnly("write"))).toEqual([]);
    expect(refusalsFor(readsOnly("read"))).toEqual([refusal("console-route-operations", `${CONFIRMATION}/operations`)]);

    // The gate's text bound is the dialect's, one number for the server's bound, the browser's and the parser's.
    for (const bound of [null, 65_535, 65_537]) {
      const changed = manifest((m) => (confirmationOf(m).maxTextBytes = bound));
      expect([bound, refusalsFor(changed)]).toEqual([
        bound,
        [refusal("console-route-text-bound", `${CONFIRMATION}/maxTextBytes`)],
      ]);
    }

    // The reader that names no operation reads no console, and keeps its own rule.
    const namesNone = manifest((m) => {
      Object.assign(confirmationOf(m), { reader: "names-no-operation", operations: [], maxTextBytes: null });
    });
    expect(refusalsFor(namesNone)).toEqual([]);

    for (const rule of [
      "console-route-without-console",
      "console-route-operations",
      "console-route-text-bound",
    ] as const) {
      expect(refusalSentence(refusal(rule, `${CONFIRMATION}/x`))).toContain(`${CONFIRMATION}/x`);
    }
  });
});
