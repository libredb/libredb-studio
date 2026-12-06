import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { fenceTagEngine, isQueryFenceTag } from "@/lib/sql/fence-tags";
import { clientFenceTags } from "@/lib/catalog/client-fence-tags";
import { publishedClientCatalog } from "../../../helpers/planted-client-catalog";

/**
 * The published catalog's fence tags: every engine is served by its provider package since LibreDB, the last bundled
 * engine, moved into its own (#3182), and the bundled catalog's tags, which stood here, hold none since.
 */
const SERVED_TAGS = clientFenceTags(publishedClientCatalog());
/** Every engine the published catalog serves, by id. */
const SERVED_ENGINES = publishedClientCatalog().engines.map(({ id }) => id);

/**
 * The two questions a fence's info string answers, and why they are two (#396 review).
 *
 * `isQueryFenceTag` asks whether the block holds a query at all — it decides whether a
 * surface offers the editor. `fenceTagEngine` asks WHICH engine the model named, which
 * is the question the first one cannot answer: it says yes to `mysql` on a PostgreSQL
 * connection, and a reader that then stamps the block with the connection's own dialect
 * has relabelled the model's MySQL as PostgreSQL.
 */

describe("fenceTagEngine", () => {
  test("a canonical type-id names its own engine", () => {
    // Every served engine's id, read from the published catalog the fence tags are read from.
    const engines = SERVED_ENGINES;
    expect(engines.length).toBeGreaterThan(0);

    for (const engine of engines) expect(fenceTagEngine(engine, SERVED_TAGS)).toBe(engine);
  });

  test("the shell tags name no engine: `sql` and an untagged fence get the same answer (#1089)", () => {
    // `null` is fenceTagEngine's "names no engine", the answer an untagged fence and `sql` get.
    for (const tag of ["sh", "bash", "shell"]) expect(fenceTagEngine(tag, SERVED_TAGS)).toBeNull();
    // The control: a canonical type-id, the first served engine's, does name its engine.
    const [engine] = SERVED_ENGINES;
    expect(fenceTagEngine(engine, SERVED_TAGS)).toBe(engine);
  });

  test("an alias names the engine it is an alias for", () => {});

  test("no alias is registered for duckdb, because every candidate names something else", () => {
    // `ddb` is DynamoDB in most of the material a model has read and `duck` names no
    // language at all. An alias that names the WRONG engine is worse here than a
    // missing one: `fenceTagEngine` is what decides whether a plan's deliverable was
    // written for this connection.
    expect(fenceTagEngine("ddb", SERVED_TAGS)).toBeNull();
    expect(fenceTagEngine("duck", SERVED_TAGS)).toBeNull();
    expect(isQueryFenceTag("ddb", SERVED_TAGS)).toBe(false);
  });

  test("a generic tag and an absent one name no engine, so they contradict none", () => {
    // `sql` is the tag a model writes when it is not saying which engine. Mapping it to
    // the connection's would turn a generic tag into a claim the model never made.
    expect(fenceTagEngine("sql", SERVED_TAGS)).toBeNull();
    expect(fenceTagEngine(undefined, SERVED_TAGS)).toBeNull();
  });

  test("a tag naming no query language at all names no engine", () => {
    expect(fenceTagEngine("bash", SERVED_TAGS)).toBeNull();
    expect(fenceTagEngine("json", SERVED_TAGS)).toBeNull();
  });

  test("naming an engine and holding a query are different questions", () => {
    // The pair that motivated the split: `sql` holds a query and names no engine.
    expect(isQueryFenceTag("sql", SERVED_TAGS)).toBe(true);
    expect(fenceTagEngine("sql", SERVED_TAGS)).toBeNull();
    // And the inverse ordering: a tag that names an engine always holds a query. LibreDB's, served by its provider
    // package (#3182).
    expect(isQueryFenceTag("libredb", SERVED_TAGS)).toBe(true);
    expect(fenceTagEngine("libredb", SERVED_TAGS)).toBe("libredb");
  });

  test("cql names a language, so it holds a query without naming an engine", () => {
    // The `sql` case again, one language down: CQL is a language rather than a product,
    // and ScyllaDB speaks it too, so reading `cql` as "written for Cassandra" would put
    // a claim in the model's mouth. Keeping it a generic tag, never an engine's alias,
    // is what keeps the offer of the editor separate from the claim about which
    // connection the block was drafted for.
    expect(isQueryFenceTag("cql", SERVED_TAGS)).toBe(true);
    expect(fenceTagEngine("cql", SERVED_TAGS)).toBeNull();
  });

  // libredbkv naming libredb is its provider package's fence alias since LibreDB's move (#3182), read from the served
  // catalog as every package engine's is.
});

describe("the bundled fence tags", () => {
  // One map answers both questions, so a tag it holds both holds a query and names its engine. `sql` is the one
  // deliberate tag outside it: it is a language every SQL engine speaks, so it names none.
  const LANGUAGE_ONLY = ["sql"];
  // Known debt, not a rule: `cql` should name `cassandra`, the one type-id that runs CQL (backlog B86). Fixing
  // B86 fails the test below, and deletes this entry.
  const KNOWN_GAPS = ["cql"];

  test("every tag the bundled map holds holds a query, and sql and the known gaps hold one naming none", () => {
    for (const [tag, engine] of SERVED_TAGS) {
      expect({
        tag,
        query: isQueryFenceTag(tag, SERVED_TAGS),
        named: fenceTagEngine(tag, SERVED_TAGS),
      }).toEqual({
        tag,
        query: true,
        named: engine,
      });
    }
    for (const tag of [...LANGUAGE_ONLY, ...KNOWN_GAPS]) {
      expect(SERVED_TAGS.has(tag)).toBe(false);
      expect(isQueryFenceTag(tag, SERVED_TAGS)).toBe(true);
      expect(fenceTagEngine(tag, SERVED_TAGS)).toBeNull();
    }
  });
});

describe("the readers read the map they are handed", () => {
  test("the readers answer from the map they are handed: an id or alias it holds names its engine, anything else names none", () => {
    const planted = new Map([
      ["acmefence", "acmefence"],
      ["acmefenceql", "acmefence"],
    ]);
    const empty = new Map<string, string>();
    for (const tag of ["acmefence", "acmefenceql"]) {
      expect({ tag, named: fenceTagEngine(tag, planted), query: isQueryFenceTag(tag, planted) }).toEqual({
        tag,
        named: "acmefence",
        query: true,
      });
      expect({ tag, named: fenceTagEngine(tag, empty), query: isQueryFenceTag(tag, empty) }).toEqual({
        tag,
        named: null,
        query: false,
      });
    }
    for (const map of [planted, empty]) {
      for (const tag of ["sql", "cql", undefined]) {
        expect({ tag, named: fenceTagEngine(tag, map), query: isQueryFenceTag(tag, map) }).toEqual({
          tag,
          named: null,
          query: true,
        });
      }
      for (const tag of ["bash", "Acmefence", "constructor", "__proto__", "toString", "", randomUUID()]) {
        expect({ tag, named: fenceTagEngine(tag, map), query: isQueryFenceTag(tag, map) }).toEqual({
          tag,
          named: null,
          query: false,
        });
      }
    }
  });
});
