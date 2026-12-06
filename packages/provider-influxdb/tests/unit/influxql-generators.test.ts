/**
 * InfluxQL generators (SPEC 6.6, I20, E6): the tree-click preview and the Generate Query text of the `influxdb` engine,
 * written by the two request functions its dialect row names (`editor.dialect.requestFunctions`) and the function
 * table serves, called here as Studio's host calls them, through the SDK's `dialectRequestArguments`. Held to the exact
 * SPEC 6.6 texts, and every output, hostile names included, round tripped through the read policy, comment lines and
 * all, as an allowed read that names only the clicked database.
 *
 * tests/fixtures/legacy-generators.json is the legacy generators' answer (Studio's
 * src/lib/db/providers/timeseries/influxdb/influxql-generators.ts at the parent of the move) over every path and column
 * set of its corpus, each text as the first 16 hex characters of its SHA-256 and each throw as its class and the same
 * digest of its message, and Studio's shell preview page size (`PREVIEW_PAGE_SIZE` of src/hooks/use-tab-manager.ts),
 * written by the lane's generator, never typed.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  checkFunctionAnswer,
  type DialectRequestColumn,
  type DialectRequestFunction,
  dialectRequestArguments,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { INFLUXQL_PREVIEW_LIMIT, INFLUXQL_PREVIEW_WINDOW } from "../../src/influxql-generators";
import { InfluxqlQuoteError, quoteInfluxqlIdentifier } from "../../src/influxql-quote";
import record from "../../src/index";
import { evaluateInfluxql } from "../../src/policy";
import legacy from "../fixtures/legacy-generators.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const engine = manifest.engines.find((declared) => declared.id === "influxdb");
if (engine === undefined) throw new Error("The manifest declares no influxdb engine.");
const dialect = engine.editor.dialect;
if (dialect === null || dialect.requestFunctions === undefined)
  throw new Error("The influxdb engine states no dialect.");
const functions = record.functions?.influxdb as Record<string, DialectRequestFunction>;

/** The tree click's request, as the host writes it: the function the dialect row names, with what the host hands it. */
const influxqlTableQuery = (path: readonly string[]): string | null =>
  (functions[dialect.requestFunctions?.table as string] as DialectRequestFunction)(
    ...dialectRequestArguments(path, []),
  );

/** Generate Query's request, as the host writes it. */
const influxqlSelectQuery = (path: readonly string[], columns: readonly DialectRequestColumn[]): string | null =>
  (functions[dialect.requestFunctions?.select as string] as DialectRequestFunction)(
    ...dialectRequestArguments(path, columns),
  );

function column(name: string, type: string): DialectRequestColumn {
  return { name, type };
}

/**
 * The columns of the seeded `home` measurement (tests/fixtures/docker/influxdb/home.lp) in the server's field-key order,
 * which is by name, so the first numeric field is the integer `co`, not the `temp` of the SPEC 6.6 example.
 */
const HOME_COLUMNS: readonly DialectRequestColumn[] = [
  column("time", "time"),
  column("co", "integer"),
  column("hum", "float"),
  column("room", "tag"),
  column("temp", "float"),
];

const PREVIEW =
  "-- Newest points of the last hour, LIMIT 50 per series. No row means no point is newer: widen 1h below.\n" +
  'SELECT * FROM "home".."home" WHERE time > now() - 1h ORDER BY time DESC LIMIT 50';

const HOSTILE_NAMES = ['we"ird name;x', "line\nbreak", "a*/b", "a--b", "a/b/", "back\\slash", "'; DROP DATABASE x"];

/** The databases an allowed text names; fails with the refusal when the policy refuses it. */
function allowedDatabases(text: string | null): readonly string[] {
  if (text === null) throw new Error("the function wrote no request");
  const verdict = evaluateInfluxql(text);
  if (!verdict.allowed) throw new Error(`refused (${verdict.reason}): ${verdict.message}\n${text}`);
  expect(verdict.statement).toBe("SELECT");
  return verdict.namedDatabases;
}

describe("the preview constants", () => {
  test("the text's LIMIT is the shell's preview page size, and the window is one hour (K1)", () => {
    expect(INFLUXQL_PREVIEW_LIMIT).toBe(legacy.previewPageSize);
    expect(INFLUXQL_PREVIEW_WINDOW).toBe("1h");
  });
});

describe("influxqlTableQuery (SPEC 6.6)", () => {
  test("the exact preview text for home", () => {
    expect(influxqlTableQuery(["home", "home"])).toBe(PREVIEW);
  });

  test("the preview is an allowed read naming only its database", () => {
    expect(allowedDatabases(influxqlTableQuery(["home", "home"]))).toEqual(["home"]);
  });

  test.each(HOSTILE_NAMES.map((name) => [name]))("a hostile name %p round trips through the policy", (name) => {
    expect(allowedDatabases(influxqlTableQuery([name, name]))).toEqual([name]);
    expect(allowedDatabases(influxqlTableQuery(["home", name]))).toEqual(["home"]);
  });

  test.each([[[]], [["home"]], [["home", "home", "extra"]]])("a path of the wrong length %p is refused", (path) => {
    expect(() => influxqlTableQuery(path)).toThrow(
      `An InfluxQL preview path is [database, measurement]; received ${path.length} segment(s)`,
    );
  });

  test("a name holding a control character the scanner cannot escape writes no request", () => {
    // G5, a stage 3 parity row: the legacy generator threw the quoter's error, which Studio's host now logs as a
    // package defect; the name is the server's data, not a defect, so the function answers null and Studio says it
    // writes no request for this object.
    for (const path of [
      ["home", "tab\there"],
      ["nul\u0000", "home"],
    ]) {
      expect(() => quoteInfluxqlIdentifier(path.find((name) => name !== "home") as string)).toThrow(InfluxqlQuoteError);
      expect(influxqlTableQuery(path)).toBeNull();
      expect(checkFunctionAnswer("/editor/dialect/requestFunctions/table", null, [path, [], {}])).toEqual({
        kind: "read",
        answer: null,
      });
    }
  });
});

describe("influxqlSelectQuery (SPEC 6.6)", () => {
  test("the exact Generate Query text for home with the seeded columns", () => {
    expect(influxqlSelectQuery(["home", "home"], HOME_COLUMNS)).toBe(
      `${PREVIEW}\n` +
        "-- A wider window: WHERE time > now() - 1d\n" +
        '-- One point per minute: SELECT mean("co") FROM "home".."home" WHERE time > now() - 1h GROUP BY time(1m)\n' +
        '-- Another retention policy: SELECT * FROM "home"."<rp>"."home" (SHOW RETENTION POLICIES ON "home" lists them)\n' +
        '-- Tag values: SHOW TAG VALUES ON "home" FROM "home" WITH KEY = "room" (on InfluxDB 3 add WHERE time > 0)\n' +
        "-- For the Charts tab: ORDER BY time ASC, and choose time as the x axis.",
    );
  });

  test("the SPEC 6.6 example names temp when it is the first numeric field", () => {
    const columns = [column("time", "time"), column("room", "tag"), column("temp", "float"), column("co", "integer")];
    expect(influxqlSelectQuery(["home", "home"], columns)).toBe(
      `${PREVIEW}\n` +
        "-- A wider window: WHERE time > now() - 1d\n" +
        '-- One point per minute: SELECT mean("temp") FROM "home".."home" WHERE time > now() - 1h GROUP BY time(1m)\n' +
        '-- Another retention policy: SELECT * FROM "home"."<rp>"."home" (SHOW RETENTION POLICIES ON "home" lists them)\n' +
        '-- Tag values: SHOW TAG VALUES ON "home" FROM "home" WITH KEY = "room" (on InfluxDB 3 add WHERE time > 0)\n' +
        "-- For the Charts tab: ORDER BY time ASC, and choose time as the x axis.",
    );
  });

  test("an integer field counts as numeric, and a string, boolean or unsigned field does not", () => {
    const columns = [
      column("s", "string"),
      column("b", "boolean"),
      column("u", "unsigned"),
      column("n", "integer"),
      column("kind", "tag"),
    ];
    const text = influxqlSelectQuery(["edge", "edge"], columns);
    expect(text).toContain('SELECT mean("n") FROM "edge".."edge"');
    expect(text).toContain('WITH KEY = "kind"');
  });

  test('with no columns the examples name "value" and "tag"', () => {
    const text = influxqlSelectQuery(["home", "home"], []);
    expect(text).toContain('-- One point per minute: SELECT mean("value") FROM "home".."home"');
    expect(text).toContain('-- Tag values: SHOW TAG VALUES ON "home" FROM "home" WITH KEY = "tag" (on InfluxDB 3');
  });

  test("the whole text, comment lines included, is an allowed read naming only its database", () => {
    expect(allowedDatabases(influxqlSelectQuery(["home", "home"], HOME_COLUMNS))).toEqual(["home"]);
    expect(allowedDatabases(influxqlSelectQuery(["home", "home"], []))).toEqual(["home"]);
  });

  test.each(HOSTILE_NAMES.map((name) => [name]))("hostile names %p in every position round trip", (name) => {
    const columns = [column(name, "float"), column(name, "tag")];
    const text = influxqlSelectQuery([name, name], columns);
    expect(allowedDatabases(text)).toEqual([name]);
    expect(text?.split("\n")).toHaveLength(7);
  });

  test("a hostile field or tag name fails the quoter rather than reaching the text", () => {
    // The function then writes no request (G5): the name is the server's data, as a measurement's is.
    expect(influxqlSelectQuery(["home", "home"], [column("f\rx", "float")])).toBeNull();
    expect(influxqlSelectQuery(["home", "home"], [column("t\u007f", "tag")])).toBeNull();
    expect(influxqlSelectQuery(["home", "bad\u0001name"], HOME_COLUMNS)).toBeNull();
  });

  test("a path of the wrong length is refused", () => {
    expect(() => influxqlSelectQuery(["home"], HOME_COLUMNS)).toThrow(
      "An InfluxQL preview path is [database, measurement]; received 1 segment(s)",
    );
  });
});

describe("the request functions", () => {
  const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);
  /** One answer as the fixture holds it: the text's digest, or the throw's class and its message's digest; null as null. */
  const answer = (write: () => string | null): string | readonly [string, string] | null => {
    try {
      const text = write();
      return text === null ? null : digest(text);
    } catch (error) {
      return [(error as Error).constructor.name, digest((error as Error).message)];
    }
  };
  /** The legacy answer as the package gives it: where the legacy quoter threw, no request (G5); else the same. */
  const ported = (one: string | readonly string[]): string | readonly string[] | null =>
    Array.isArray(one) && one[0] === "InfluxqlQuoteError" ? null : one;

  test("every answer is the legacy generators' answer, over every path and column set of the fixture, a quoter refusal as no request", () => {
    const differing = legacy.cases.flatMap(({ path, table, select }) => {
      const found = {
        table: answer(() => influxqlTableQuery(path)),
        select: legacy.columnSets.map((columns) => answer(() => influxqlSelectQuery(path, columns))),
      };
      const expected = { table: ported(table), select: select.map(ported) };
      return JSON.stringify(found) === JSON.stringify(expected) ? [] : [{ path, found, expected }];
    });
    expect(differing).toEqual([]);
    // Non-vacuous: texts, quoter refusals and path refusals are all in the corpus.
    const answers = legacy.cases.flatMap(({ table, select }) => [table, ...select]);
    expect(answers.filter((one) => typeof one === "string").length).toBeGreaterThan(1000);
    expect(answers.filter((one) => Array.isArray(one) && one[0] === "InfluxqlQuoteError").length).toBeGreaterThan(1000);
    expect(answers.filter((one) => Array.isArray(one) && one[0] === "RangeError").length).toBeGreaterThan(10);
  });

  test("the functions read no scope: a key's path and a read-only connection are written as a tree click is", () => {
    const columns = dialectRequestArguments(["home", "home"], HOME_COLUMNS)[1];
    for (const scope of [
      { namesKey: true, readOnly: false },
      { namesKey: false, readOnly: true },
      { namesKey: false, readOnly: false, readRanges: [] },
    ]) {
      expect(functions.influxqlTableQuery?.(["home", "home"], [], scope)).toBe(PREVIEW);
      expect(functions.influxqlSelectQuery?.(["home", "home"], columns, scope)).toBe(
        influxqlSelectQuery(["home", "home"], HOME_COLUMNS),
      );
    }
  });

  test("every text either function writes passes the SDK's check at its slot", () => {
    const refused = legacy.cases.flatMap(({ path }) =>
      (["table", "select"] as const).flatMap((form) => {
        let text: string | null;
        try {
          text = form === "table" ? influxqlTableQuery(path) : influxqlSelectQuery(path, HOME_COLUMNS);
        } catch {
          return [];
        }
        const held = checkFunctionAnswer(`/editor/dialect/requestFunctions/${form}`, text, [path, [], {}]);
        return held.kind === "read" ? [] : [{ path, form, refusal: held.refusal }];
      }),
    );
    expect(refused).toEqual([]);
  });
});

describe("a name the editor cannot show", () => {
  /** The measurements of the parity row (#3136): a format character, a separator, a C1 control, each as an escape. */
  const INVISIBLE: readonly (readonly [string, string])[] = [
    ["a\u00adb", "^a\\x{AD}b$"],
    ["a\u200bb", "^a\\x{200B}b$"],
    ["a\u202eb", "^a\\x{202E}b$"],
    ["a\u2028b", "^a\\x{2028}b$"],
    ["a\u2029b", "^a\\x{2029}b$"],
    ["a\u0085b", "^a\\x{85}b$"],
    ["a\u0090b", "^a\\x{90}b$"],
    // Every character outside [A-Za-z0-9_] is written the same way: a regular expression or InfluxQL metacharacter, a
    // newline, a quote and a character beyond the Basic Multilingual Plane included.
    ["x/.$*\u200b\n\"'\u{1F600}", "^x\\x{2F}\\x{2E}\\x{24}\\x{2A}\\x{200B}\\x{A}\\x{22}\\x{27}\\x{1F600}$"],
  ];

  /** The pattern RE2 reads, as JavaScript reads it: each `\x{H}` read as `\u{H}`, under the `u` flag. */
  const asJavaScript = (pattern: string): RegExp =>
    new RegExp(pattern.replaceAll(/\\x\{([0-9A-F]+)\}/g, "\\u{$1}"), "u");

  test("a measurement the editor cannot show is written as an anchored regular expression of visible characters", () => {
    for (const [name, pattern] of INVISIBLE) {
      const table = influxqlTableQuery(["db", name]);
      const select = influxqlSelectQuery(["db", name], HOME_COLUMNS);
      expect([JSON.stringify(name), table]).toEqual([
        JSON.stringify(name),
        "-- Newest points of the last hour, LIMIT 50 per series. No row means no point is newer: widen 1h below.\n" +
          `SELECT * FROM "db"../${pattern}/ WHERE time > now() - 1h ORDER BY time DESC LIMIT 50`,
      ]);
      // Generate Query names the measurement by the same pattern wherever it names it, and never as it stands.
      expect(select).not.toContain(name);
      expect(select?.split(`/${pattern}/`).length).toBe(5);
      expect(select).toContain(`SELECT mean("co") FROM "db"../${pattern}/ WHERE`);
      expect(select).toContain(`SELECT * FROM "db"."<rp>"./${pattern}/ (SHOW`);
      expect(select).toContain(`SHOW TAG VALUES ON "db" FROM /${pattern}/ WITH KEY = "room"`);
      // Studio's request check reads both texts, and the read policy admits them as one read of the database.
      for (const [form, text] of [
        ["table", table],
        ["select", select],
      ] as const) {
        expect(checkFunctionAnswer(`/editor/dialect/requestFunctions/${form}`, text, [["db", name], [], {}])).toEqual({
          kind: "read",
          answer: text,
        });
        expect(allowedDatabases(text)).toEqual(["db"]);
      }
      // The pattern matches the name alone: not with a character added at either end, nor with one removed.
      const matcher = asJavaScript(pattern);
      expect(matcher.test(name)).toBe(true);
      for (const other of [`${name}x`, `x${name}`, `${name}\n`, name.slice(1), [...name].slice(0, -1).join("")]) {
        expect([JSON.stringify(other), matcher.test(other)]).toEqual([JSON.stringify(other), false]);
      }
    }
  });

  test("a measurement the editor shows is quoted as before", () => {
    expect(influxqlTableQuery(["db", "a.b/c$"])).toContain('FROM "db".."a.b/c$" WHERE');
    expect(influxqlTableQuery(["db", "caf\u00e9 \u{1F600}"])).toContain('FROM "db".."caf\u00e9 \u{1F600}" WHERE');
  });

  test("a database the editor cannot show writes no request, since InfluxQL names a database by no pattern", () => {
    for (const database of ["a\u2028b", "a\u200bb", "a\u0085b"]) {
      expect([JSON.stringify(database), influxqlTableQuery([database, "home"])]).toEqual([
        JSON.stringify(database),
        null,
      ]);
      expect(influxqlSelectQuery([database, "home"], HOME_COLUMNS)).toBeNull();
    }
  });
});

describe("the dialect row", () => {
  test("names the two request functions and offers what the legacy language was offered", () => {
    // The legacy engine spoke `influxql` with no dialect row, so Studio's four offer rules answered: no column
    // profiling, no code generation and no count query, which only SQL and JSON engines are offered, and the SQL export
    // menu. The row states those four answers, writes no request template and no history mask.
    expect(dialect).toEqual({
      name: "influxql",
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: true,
      historyMask: null,
      generators: null,
      requestFunctions: { table: "influxqlTableQuery", select: "influxqlSelectQuery" },
    });
    expect(engine.editor.language.queryLanguage).toBe("influxql");
  });
});
