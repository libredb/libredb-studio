/**
 * The tree click and Generate Query for a Prometheus metric (#1085, sections 5.1 and 6.4): the dialect row's two
 * request functions, which the manifest names at `editor.dialect.requestFunctions` and the function table serves.
 *
 * The PromQL titles of Studio's tests/unit/lib/query-generators.test.ts at the parent of the move (177f9e83a) are
 * ported here over the package's functions, called as Studio's host calls them (`dialectRequestArguments`).
 * tests/fixtures/legacy-generators.json is Studio's own `generateTableQuery` and `generateSelectQuery` for the bundled
 * prometheus engine over the generator corpus's paths, column sets and scopes plus the metric names below, written by
 * the lane's generator from Studio's tree, never typed; the legacy row read neither the columns nor the scope, so the
 * fixture holds one text per path and form, and every character past ASCII is written as an escape.
 */
import { describe, expect, test } from "bun:test";
import {
  type ColumnSchema,
  checkFunctionAnswer,
  type DialectRequestFunction,
  type DialectRequestScope,
  dialectRequestArguments,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { promqlSelectQuery, promqlTableQuery } from "../../src/generators";
import record from "../../src/index";
import { metricSelector } from "../../src/promql";
import legacyGenerators from "../fixtures/legacy-generators.json" with { type: "json" };

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

/** The two request functions in the form Studio's host calls a request function slot. */
const TABLE: DialectRequestFunction = promqlTableQuery;
const SELECT: DialectRequestFunction = promqlSelectQuery;

/** The tree click's text for `path`, as Studio's host calls the function. */
const click = (path: readonly string[], columns: readonly ColumnSchema[] = [], scope?: DialectRequestScope) =>
  TABLE(...dialectRequestArguments(path, columns, scope));

/** Generate Query's text for `path`, as Studio's host calls the function. */
const generate = (path: readonly string[], columns: readonly ColumnSchema[] = [], scope?: DialectRequestScope) =>
  SELECT(...dialectRequestArguments(path, columns, scope));

/**
 * The names #1085 S4 names, each of which a bare selector would misread or break out of: `nan` and `Inf` lex as
 * numbers, `sum` as an aggregator, and the rest carry a quote, a backslash, a line feed, or a text built to close the
 * matcher and open a second selector. Each maps to the one braced selector #1085 S4 gives it, `{__name__=` then the
 * name as a JSON string then `}`, spelled as raw text so every backslash is literal.
 */
const ESCAPED_NAMES: readonly (readonly [label: string, name: string, selector: string])[] = [
  ["nan, which the lexer reads as a number", "nan", '{__name__="nan"}'],
  ["Inf, in any case", "Inf", '{__name__="Inf"}'],
  ["sum, an aggregator", "sum", '{__name__="sum"}'],
  ["a name holding a line feed", "a\nb", String.raw`{__name__="a\nb"}`],
  [
    "a name built to close the matcher and open a second selector",
    'x"} or {__name__=~".+',
    String.raw`{__name__="x\"} or {__name__=~\".+"}`,
  ],
  ["a quote", 'a"b', String.raw`{__name__="a\"b"}`],
  ["a backslash", "a\\b", String.raw`{__name__="a\\b"}`],
];

/**
 * The name a braced selector addresses, read back out of it: a `__name__` matcher holds exactly one JSON-quoted
 * string, and decoding it must give back the name the selector was built for.
 */
const nameInBracedSelector = (selector: string): string | undefined => {
  const match = /^\{__name__=("(?:[^"\\]|\\.)*")\}$/.exec(selector);
  return match === null ? undefined : (JSON.parse(match[1] as string) as string);
};

/** A label name built to leave a selector if anything ever wrote a column into the text. */
const hostileLabelColumns: ColumnSchema[] = [
  { name: 'job"} or vector(1) #\nup', type: "string", nullable: true, isPrimary: false },
];

/**
 * The lines of a PromQL text the engine evaluates. PromQL reads `#` as a comment to the end of the line, and every
 * comment these generators write is a whole line of its own, so what is left once blank lines and `#` lines are
 * dropped is the expression that runs.
 */
const runnableLines = (text: string | null): string[] =>
  (text ?? "").split("\n").filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));

/** A metric's columns as the inventory reports them: its label names, then timestamp and value (#1085, section 4.2). */
const metricColumns: ColumnSchema[] = [
  { name: "job", type: "string", nullable: true, isPrimary: false },
  { name: "instance", type: "string", nullable: true, isPrimary: false },
  { name: "timestamp", type: "timestamp", nullable: false, isPrimary: false },
  { name: "value", type: "float", nullable: false, isPrimary: false },
];

/** Every scope Studio's host can hand: none named, read-only, a key, readable pieces, an empty list of pieces. */
const SCOPES: readonly (DialectRequestScope | undefined)[] = [
  undefined,
  { namesKey: false, readOnly: true },
  { namesKey: true, readOnly: false },
  {
    namesKey: false,
    readOnly: false,
    readRanges: [{ prefix: "/app/config/" }, { key: "k1" }, { start: "a", end: "b" }],
  },
  { namesKey: false, readOnly: false, readRanges: [] },
];

/** A function's answer for `path`, or the sentence it throws, as the fixture records a legacy refusal. */
function attempt(write: () => string | null): string | null {
  try {
    return write();
  } catch (error) {
    return `THROWS ${(error as Error).message}`;
  }
}

/**
 * The names whose text Studio's host refuses to hand on (A9): a separator, a format or a C1 control character in a
 * metric name reaches the text as written, inside the selector's JSON string and the header's quoted name, as the
 * legacy row wrote it, and the request form holds no such character.
 */
const REFUSED_BY_THE_FORM = new Map([
  // In the fixture's order.
  ["x\u2028y", "format-character"],
  ["x\u202ey", "format-character"],
  ["x\u0085y", "control-character"],
  ["x\u200by", "format-character"],
]);

describe("PromQL tree click (#1085)", () => {
  test("a tree click on a metric runs its bare selector, and nothing else", () => {
    expect(click(["http_requests_total"])).toBe("http_requests_total");
  });

  test("a legacy name with colons, a recording rule's output, stays bare", () => {
    expect(click(["job:http_requests:rate5m"])).toBe("job:http_requests:rate5m");
  });

  test.each(ESCAPED_NAMES)(
    "a tree click on %s runs one braced selector that decodes to the name",
    (_label, name, selector) => {
      const text = click([name]) as string;
      expect(text).toBe(selector);
      expect(text.split("\n")).toHaveLength(1);
      expect(nameInBracedSelector(text)).toBe(name);
      // One builder: the text is metricSelector's answer, never a second escaper's.
      expect(text).toBe(metricSelector(name));
    },
  );

  test("the metric's columns never reach the click's text", () => {
    expect(click(["up"], hostileLabelColumns)).toBe("up");
  });
});

describe("PromQL Generate Query (#1085)", () => {
  test("writes one runnable selector, with the range forms of #1085 section 5.1 as comments above it", () => {
    const text = generate(["http_requests_total"], metricColumns);

    expect(text).toBe(
      [
        '# PromQL for the metric "http_requests_total". Only the last line runs: a line starting with # is a comment.',
        "# To try a form below, select it after its # and use Run Selected.",
        "#",
        "# Every raw sample from the last five minutes, one column per series:",
        "#   http_requests_total[5m]",
        "# For a counter: its per-second rate over the last hour, one row a minute:",
        "#   rate(http_requests_total[5m])[1h:1m]",
        "#",
        "# Every series of the metric as of now, one row per series:",
        "http_requests_total",
      ].join("\n"),
    );
    // Run as it stands, the buffer is exactly one expression: every other line is a # comment.
    expect(runnableLines(text)).toEqual(["http_requests_total"]);
  });

  test.each(ESCAPED_NAMES)(
    "Generate Query on %s keeps exactly one runnable line, the braced selector",
    (_label, name, selector) => {
      const text = generate([name], metricColumns) as string;

      expect(runnableLines(text)).toEqual([selector]);
      // Every other line is a whole comment, so no part of the name ended one early.
      for (const line of text.split("\n")) {
        if (line !== selector) expect(line.startsWith("#"), JSON.stringify(line)).toBe(true);
      }
      // The name reaches the header JSON-quoted, and the forms carry the selector.
      expect(text).toContain(`# PromQL for the metric ${JSON.stringify(name)}.`);
      expect(text).toContain(`#   ${selector}[5m]`);
      expect(text).toContain(`#   rate(${selector}[5m])[1h:1m]`);
    },
  );

  test("no bound, no terminator and no label name reach the Generate Query text", () => {
    const text = generate(["up"], hostileLabelColumns);

    expect(runnableLines(text)).toEqual(["up"]);
    expect(text).not.toContain("vector(1)");
    expect(text).not.toContain("LIMIT");
    expect(text).not.toContain(";");
  });
});

describe("the dialect row and its request functions", () => {
  test("the tree click and Generate Query are the legacy generators' texts for every corpus path, whatever the columns and the scope", () => {
    const columnSets: readonly (readonly ColumnSchema[])[] = [[], metricColumns, hostileLabelColumns];
    let compared = 0;
    for (const { path, table, select } of legacyGenerators.requests) {
      for (const columns of columnSets) {
        for (const scope of SCOPES) {
          expect([path, attempt(() => click(path, columns, scope))]).toEqual([path, table]);
          expect([path, attempt(() => generate(path, columns, scope))]).toEqual([path, select]);
          compared += 2;
        }
      }
    }
    // Non-vacuous: the corpus's paths, the legacy tests' names and the empty address, which Studio refuses first.
    expect(legacyGenerators.requests.length).toBeGreaterThan(30);
    expect(compared).toBe(legacyGenerators.requests.length * columnSets.length * SCOPES.length * 2);
    expect(legacyGenerators.requests[0]).toEqual({
      path: [],
      table: "THROWS Cannot generate a query: the object address has no segments.",
      select: "THROWS Cannot generate a query: the object address has no segments.",
    });
  });

  test("every text is one the request form holds, but a name holding a separator, a format or a C1 control character", () => {
    const refused: [string, string, string][] = [];
    for (const { path } of legacyGenerators.requests) {
      if (path.length === 0) continue;
      for (const [slot, write] of [
        ["/editor/dialect/requestFunctions/table", TABLE],
        ["/editor/dialect/requestFunctions/select", SELECT],
      ] as const) {
        const args = dialectRequestArguments(path, metricColumns);
        const held = checkFunctionAnswer(slot, write(...args), args);
        if (held.kind !== "read") refused.push([path.join("."), slot, held.refusal]);
      }
    }
    expect(refused).toEqual(
      [...REFUSED_BY_THE_FORM].flatMap(([name, refusal]) => [
        [name, "/editor/dialect/requestFunctions/table", refusal],
        [name, "/editor/dialect/requestFunctions/select", refusal],
      ]),
    );
  });

  test("the dialect row restates legacy's offers, and names the two request functions of the function table", () => {
    // M10: the legacy editor offered no Profile, no code generator and no Generate Count Query for the promql language,
    // and the SQL export of a result, as it does for an engine with no dialect row; the tab stays a promql tab.
    expect(engine?.editor.dialect).toEqual({
      name: "promql",
      offersColumnProfiling: false,
      offersCodeGeneration: false,
      offersCountQuery: false,
      offersSqlExport: true,
      historyMask: null,
      generators: null,
      requestFunctions: { table: "promqlTableQuery", select: "promqlSelectQuery" },
    });
    expect(engine?.editor.language.queryLanguage).toBe("promql");
    expect(record.functions?.prometheus?.promqlTableQuery).toBe(promqlTableQuery);
    expect(record.functions?.prometheus?.promqlSelectQuery).toBe(promqlSelectQuery);
  });
});
