/**
 * A query dialect's tree click and Generate Query requests stated as data (docs/providers/CONTRACT.md, clause M-50):
 * a row's `generators` is a pair of request templates, and Studio writes each as one JSON object holding the object's
 * name where the template names an object member, then the members it fills from the path's segments, then the
 * template's constants, in their order.
 *
 * The committed templates replaced generator functions a provider directory held. Their answers for every path the
 * generator tests used were captured from those functions before they were deleted, into
 * tests/fixtures/dialect-templates/replaced-generator-requests.json, keyed by dialect, so the committed rows are held
 * to the replaced functions' bytes through each served engine's catalog entry and through the dispatcher. A dialect
 * whose switch into its package stated an answer change against those bytes keeps no rows here: its package's tests
 * hold its templates to the legacy requests with the change named, as tests/unit/lib/dialect-request-captures.test.ts's
 * rows leave with such a switch. The served engines are the published catalog's (`publishedClientCatalog`): the
 * bundled engines and the bundled packages, each admitted from its committed manifest, so a package's templates are
 * held as a declaration's are. The dialects and the engines are read from that catalog at run time, so this file names
 * none.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { DialectRequests, RequestTemplate } from "@libredb/provider-sdk/manifest";
import { type AuthoredDeclaration, projectQueryEditorFacts } from "@/lib/db/engine-catalog/projection";
import { composeDialectGenerators, dialectGeneratorsOf } from "@/lib/db/query-generators";
import { templateGenerators, writtenRequest } from "@/lib/db/query-generators/request-template";
import type { DialectGenerators } from "@/lib/db/query-generators/types";
import type { ProviderCapabilities } from "@/lib/db/types";
import { generateSelectQuery, generateTableQuery } from "@/lib/query-generators";
import { admittedManifest, type EditableEngine } from "../../helpers/package-catalog";
import { publishedClientCatalog } from "../../helpers/planted-client-catalog";

const ROOT = path.resolve(import.meta.dir, "../../..");

/** One captured answer of a replaced generator function pair: the path, and what the click and Generate Query wrote. */
interface CapturedRequests {
  readonly path: readonly string[];
  readonly table: string;
  readonly select: string;
}

const CAPTURED = JSON.parse(
  readFileSync(path.join(ROOT, "tests/fixtures/dialect-templates/replaced-generator-requests.json"), "utf8"),
) as Readonly<Record<string, readonly CapturedRequests[]>>;

/** A template naming the object `stream`, with one member of each scalar kind a template value may be. */
const EVERY_KIND: RequestTemplate = {
  objectMember: "stream",
  members: [
    { name: "text", value: "latest" },
    { name: "count", value: 7 },
    { name: "lowest", value: Number.MIN_SAFE_INTEGER },
    { name: "highest", value: Number.MAX_SAFE_INTEGER },
    { name: "on", value: true },
    { name: "off", value: false },
    { name: "none", value: null },
  ],
};

/** The paths whose last segment a template writes: a quote, a backslash, a line feed, a key-shaped text, `__proto__`. */
const SEGMENTS = ["orders", 'or"ders', "or\\ders", "or\nders", '"},{"stream":"other', "__proto__"];

describe("a dialect's request templates", () => {
  test("a dialect row's generators write the object's name first and the listed members after it", () => {
    for (const segment of SEGMENTS) {
      for (const at of [[segment], ["c0", segment]]) {
        const text = writtenRequest(EVERY_KIND, at);
        const expected = {
          stream: segment,
          text: "latest",
          count: 7,
          lowest: Number.MIN_SAFE_INTEGER,
          highest: Number.MAX_SAFE_INTEGER,
          on: true,
          off: false,
          none: null,
        };

        expect(text).toBe(JSON.stringify(expected, null, 2));
        expect(Object.keys(JSON.parse(text))).toEqual([
          "stream",
          "text",
          "count",
          "lowest",
          "highest",
          "on",
          "off",
          "none",
        ]);
        expect(Object.hasOwn(JSON.parse(text), "stream")).toBe(true);
        expect(JSON.parse(text).stream).toBe(segment);
      }
    }
    expect(writtenRequest({ objectMember: "stream", members: [] }, ["orders"])).toBe('{\n  "stream": "orders"\n}');
    expect(() => writtenRequest(EVERY_KIND, [])).toThrow(
      "Cannot generate a query: the object address has no segments.",
    );
  });

  test("a segment member is written where its segment is present and not empty, and left out otherwise", () => {
    const segmented: RequestTemplate = {
      objectMember: null,
      segments: [
        { name: "a", segment: 0 },
        { name: "b", segment: 1 },
        { name: "c", segment: 2 },
      ],
      members: [{ name: "limit", value: 50 }],
    };
    const written = (template: RequestTemplate, at: readonly string[]) => JSON.parse(writtenRequest(template, at));

    expect(writtenRequest(segmented, ["x"])).toBe(JSON.stringify({ a: "x", limit: 50 }, null, 2));
    expect(written(segmented, ["x", "", "z"])).toEqual({ a: "x", c: "z", limit: 50 });
    expect(Object.keys(written(segmented, ["x", "", "z"]))).toEqual(["a", "c", "limit"]);
    expect(Object.keys(written(segmented, ["x", "y", "z", "w"]))).toEqual(["a", "b", "c", "limit"]);
    expect(written(segmented, ["x", "y", "z", "w"])).toEqual({ a: "x", b: "y", c: "z", limit: 50 });
    expect(written(segmented, [""])).toEqual({ limit: 50 });
    expect(written(segmented, [])).toEqual({ limit: 50 });
    for (const segment of SEGMENTS) {
      expect(written(segmented, ["g", segment])).toEqual({ a: "g", b: segment, limit: 50 });
      expect(Object.keys(written(segmented, ["g", segment]))).toEqual(["a", "b", "limit"]);
    }
    // With an object member, the request holds the object member, then the segments, then the constants.
    const named: RequestTemplate = { ...segmented, objectMember: "stream" };
    expect(Object.keys(written(named, ["x", "y", "z"]))).toEqual(["stream", "a", "b", "c", "limit"]);
    expect(written(named, ["x", "y", "z"])).toEqual({ stream: "z", a: "x", b: "y", c: "z", limit: 50 });
    expect(() => writtenRequest(named, [])).toThrow("Cannot generate a query: the object address has no segments.");
    expect(writtenRequest({ objectMember: null, segments: segmented.segments, members: [] }, [])).toBe("{}");
  });

  test("a template row writes its table form for a tree click and its select form for Generate Query, and nothing else", () => {
    const requests: NonNullable<DialectRequests> = {
      table: { objectMember: "stream", members: [{ name: "from", value: "latest" }] },
      select: EVERY_KIND,
    };
    const row = templateGenerators(requests);

    expect(row.table(["c0", "orders"], undefined, undefined)).toBe(writtenRequest(requests.table, ["orders"]));
    expect(row.select(["c0", "orders"], [], undefined)).toBe(writtenRequest(EVERY_KIND, ["orders"]));
    expect(Object.keys(row)).toEqual(["table", "select"]);
    expect(Object.isFrozen(row)).toBe(true);
  });

  test("each committed dialect template answers what the generator functions it replaced answered", () => {
    const templated = publishedClientCatalog().engines.filter(
      ({ client: { editor } }) => editor.dialect !== null && editor.dialect.generators !== null,
    );
    const dialects = new Set(templated.map(({ client }) => client.editor.queryDialect));

    // Every captured dialect is one a served engine states templates for; a templated dialect with no rows here is one
    // whose switch stated an answer change.
    expect(Object.keys(CAPTURED).length).toBeGreaterThan(0);
    expect(Object.keys(CAPTURED).filter((dialect) => !dialects.has(dialect))).toEqual([]);
    for (const [dialect, captured] of Object.entries(CAPTURED)) {
      const engines = templated.filter(({ client }) => client.editor.queryDialect === dialect);
      const capabilities = { queryLanguage: "json", queryDialect: dialect } as ProviderCapabilities;

      expect(engines.length).toBeGreaterThan(0);
      expect(captured.length).toBeGreaterThan(0);
      for (const { path: at, table, select } of captured) {
        for (const engine of engines) {
          // The engine's served entry writes its row's templates, and the dispatcher reads the same entry.
          const ofEntry = dialectGeneratorsOf(engine);
          expect(ofEntry?.table(at, undefined, undefined)).toBe(table);
          expect(ofEntry?.select(at, [], undefined)).toBe(select);
          expect(generateTableQuery([...at], engine, capabilities)).toBe(table);
          expect(generateSelectQuery([...at], [], engine, capabilities)).toBe(select);
        }
      }
    }
  });

  test("the dialect generators are each row's templates where it states them and Studio's functions otherwise, and a row with both or neither is refused by name", () => {
    const requests: NonNullable<DialectRequests> = { table: EVERY_KIND, select: EVERY_KIND };
    const functions: DialectGenerators = Object.freeze({ table: () => "table", select: () => "select" });
    const composed = composeDialectGenerators(
      { templated: { generators: requests }, written: { generators: null } },
      { written: functions },
    );

    expect(Object.keys(composed)).toEqual(["templated", "written"]);
    expect(composed.templated.table(["orders"], undefined, undefined)).toBe(writtenRequest(EVERY_KIND, ["orders"]));
    expect(composed.templated.select(["orders"], [], undefined)).toBe(writtenRequest(EVERY_KIND, ["orders"]));
    expect(composed.written).toBe(functions);
    expect(Object.isFrozen(composed)).toBe(true);
    expect(() =>
      composeDialectGenerators({ both: { generators: requests } }, { both: functions } as Record<
        string,
        DialectGenerators
      >),
    ).toThrow('The query dialect "both" states request templates in its row and also has generator functions.');
    expect(() => composeDialectGenerators({ neither: { generators: null } }, {})).toThrow(
      'The query dialect "neither" states no request templates in its row and has no generator functions.',
    );
    expect(() => composeDialectGenerators({}, { stray: functions } as Record<string, DialectGenerators>)).toThrow(
      'The query dialect "stray" has generator functions and no row.',
    );
    // Every lookup is an own key: a name of Object.prototype is a dialect only where it is one's own member.
    expect(() => composeDialectGenerators<string>({ toString: { generators: null } }, {})).toThrow(
      'The query dialect "toString" states no request templates in its row and has no generator functions.',
    );
    expect(composeDialectGenerators({ toString: { generators: null } }, { toString: functions }).toString).toBe(
      functions,
    );
    expect(Object.hasOwn(composeDialectGenerators({}, {}), "toString")).toBe(false);
  });

  test("a package engine's dialect row writes its requests through Studio's template reader, which names no engine", () => {
    const id = `acme${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const dialect = `x${randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const generators = {
      table: { objectMember: "channel", members: [{ name: "window", value: 30 }] },
      select: {
        objectMember: "channel",
        members: [
          { name: "window", value: 300 },
          { name: "order", value: "newest" },
        ],
      },
    };
    const manifest = admittedManifest(id, (engine: EditableEngine) => {
      engine.editor = {
        ...engine.editor,
        dialect: {
          name: dialect,
          offersColumnProfiling: false,
          offersCodeGeneration: false,
          offersCountQuery: false,
          offersSqlExport: false,
          historyMask: null,
          generators,
        },
        language: { queryLanguage: "json", monacoId: "json", accent: "border-hue-cyan/40", console: false },
      };
    });
    const row = projectQueryEditorFacts(manifest.engines as readonly AuthoredDeclaration[]).queryDialects[dialect];
    const written = templateGenerators(row?.generators as NonNullable<DialectRequests>);

    expect(written.table(["c0", "orders"], undefined, undefined)).toBe(
      JSON.stringify({ channel: "orders", window: 30 }, null, 2),
    );
    expect(written.select(["orders"], [], undefined)).toBe(
      JSON.stringify({ channel: "orders", window: 300, order: "newest" }, null, 2),
    );
  });
});
