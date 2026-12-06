/**
 * The Cypher generators (spec 6.5, E11, SR5): the exact statements a tree click writes, the limit
 * bound, the segment arm, a round trip of every output through the lexer and the read policy, and the
 * quoting and the policy agreeing on which names hold a unicode escape (#1295).
 */
import { describe, expect, test } from "bun:test";
import { type DialectRequestFunction, dialectRequestArguments } from "@libredb/provider-sdk/calls";
import {
  GRAPH_SAMPLE_LIMIT,
  cypherForSegment,
  cypherSelectLabel,
  cypherSelectQuery,
  cypherSelectRelationship,
  cypherTableQuery,
} from "../../src/generators";
import { CypherNameError, quoteCypherName } from "../../src/quote";
import { checkCypherRead } from "../../src/read-policy";
import { graphObjectSegment } from "../../src/objects-model";
import type { GraphPolicyProfile } from "../../src/policy-profile";
import { NEO4J_POLICY_PROFILE } from "../../src/profile";

const TEST_PROFILE: GraphPolicyProfile = {
  engineLabel: "Neo4j",
  readPolicy: {
    deniedWords: [
      ["CREATE"],
      ["MERGE"],
      ["SET"],
      ["DELETE"],
      ["DETACH"],
      ["REMOVE"],
      ["DROP"],
      ["LOAD"],
      ["FOREACH"],
      ["USE"],
      ["IN", "TRANSACTIONS"],
    ],
    deniedNamespaces: ["apoc.", "gds."],
    allowedProcedures: ["db.labels", "db.relationshipTypes"],
    allowedQualifiedFunctions: [],
    allowedShowForms: [["INDEXES"], ["CONSTRAINTS"]],
    refusedPrefixes: ["EXPLAIN", "PROFILE"],
  },
  dialect: { supportsVersionPrefix: true, offsetKeyword: "SKIP" },
};

const NAMES = ["Person", "Weird Label", "Back`tick", "Kişi"];

describe("cypherSelectLabel and cypherSelectRelationship", () => {
  test("write the sample reads with the default limit", () => {
    expect(GRAPH_SAMPLE_LIMIT).toBe(100);
    expect(cypherSelectLabel("Person")).toBe("MATCH (n:`Person`) RETURN n LIMIT 100");
    expect(cypherSelectRelationship("KNOWS")).toBe("MATCH (a)-[r:`KNOWS`]->(b) RETURN a, r, b LIMIT 100");
  });

  test("quote awkward names and honour an explicit limit", () => {
    expect(cypherSelectLabel("Back`tick", 5)).toBe("MATCH (n:`Back``tick`) RETURN n LIMIT 5");
    expect(cypherSelectRelationship("Weird Label", 1)).toBe("MATCH (a)-[r:`Weird Label`]->(b) RETURN a, r, b LIMIT 1");
  });

  test("refuse a limit that is not a positive safe integer", () => {
    for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => cypherSelectLabel("Person", limit)).toThrow(RangeError);
      expect(() => cypherSelectRelationship("KNOWS", limit)).toThrow(RangeError);
    }
  });

  test("every output passes the read policy", () => {
    for (const name of NAMES) {
      for (const text of [cypherSelectLabel(name), cypherSelectRelationship(name)]) {
        const verdict = checkCypherRead(text, TEST_PROFILE);
        expect(verdict.allowed).toBe(true);
        if (!verdict.allowed) continue;
        // The whole generated text is the one statement the lexer read, so nothing was split off.
        expect(verdict.statement.text).toBe(text);
      }
    }
  });
});

/**
 * Every spelling of a backslash run before a u or a U, bare and inside a name, with and without the hex
 * digits that complete an escape.
 */
const ESCAPE_NAMES: readonly string[] = [0, 1, 2, 3, 4].flatMap((run) =>
  ["u", "U"].flatMap((letter) =>
    ["0060", "0061", "00e9", "006", ""].flatMap((digits) => {
      const spelled = `${"\\".repeat(run)}${letter}${digits}`;
      return [spelled, `a${spelled}b`, `Back\`tick ${spelled}`];
    }),
  ),
);

describe("the quoting and the read policy agree on unicode escapes (#1295)", () => {
  test("quoteCypherName refuses a name exactly when the policy refuses it backticked as a unicode escape", () => {
    expect(ESCAPE_NAMES.length).toBe(150);
    let refused = 0;
    for (const name of [...ESCAPE_NAMES, ...NAMES]) {
      // The name backticked by hand, as quoteCypherName would write it were it accepted.
      const text = `MATCH (n:\`${name.replaceAll("`", "``")}\`) RETURN n LIMIT 1`;
      const verdict = checkCypherRead(text, TEST_PROFILE);
      const policyRefuses = !verdict.allowed && verdict.refusal.code === "unicode-escape";
      let quotingRefuses = false;
      try {
        quoteCypherName(name);
      } catch (error) {
        if (!(error instanceof CypherNameError)) throw error;
        quotingRefuses = true;
      }
      expect([name, quotingRefuses]).toEqual([name, policyRefuses]);
      if (quotingRefuses) refused += 1;
    }
    // Both arms are exercised: odd runs before a lower-case u are refused, everything else is accepted.
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThan(ESCAPE_NAMES.length);
  });

  test("a tree click on a name holding an escape raises the name refusal, not a statement the policy refuses", () => {
    for (const name of ["\\u0061", "x\\u0060y", "Caf\\u00e9"]) {
      expect(() => cypherSelectLabel(name)).toThrow(CypherNameError);
      expect(() => cypherSelectRelationship(name)).toThrow(CypherNameError);
      expect(() => cypherForSegment(graphObjectSegment("label", name))).toThrow(CypherNameError);
    }
    for (const name of ["\\\\u0061", "\\U0061"]) {
      const text = cypherSelectLabel(name);
      expect(checkCypherRead(text, TEST_PROFILE).allowed).toBe(true);
    }
  });
});

describe("cypherForSegment", () => {
  test("reads kind and name from the segment", () => {
    for (const name of NAMES) {
      expect(cypherForSegment(graphObjectSegment("label", name))).toBe(cypherSelectLabel(name));
      expect(cypherForSegment(graphObjectSegment("relationship_type", name), 7)).toBe(
        cypherSelectRelationship(name, 7),
      );
    }
  });

  test("answers undefined for an index, a constraint and an unknown segment", () => {
    expect(cypherForSegment(graphObjectSegment("index", "person_name"))).toBeUndefined();
    expect(cypherForSegment(graphObjectSegment("constraint", "person_id"))).toBeUndefined();
    expect(cypherForSegment("foo")).toBeUndefined();
  });
});

/**
 * The dialect's two request functions, `editor.dialect.requestFunctions` (table and select), called as Studio's host
 * calls a request function slot (`dialectRequestArguments`). The titles of Studio's legacy Cypher row of its query
 * generators (tests/unit/lib/query-generators.test.ts, describe "Cypher tree click and Generate Query", at 99045ca7a)
 * are ported here over the package's functions; the path's first segment is the database, as the tree addresses it.
 * Two answers changed: an index or a constraint writes no request (null, where the legacy row wrote an empty text,
 * which no click could reach since neither kind has a click action), and a name the quoting refuses writes none
 * either (null, where the legacy row threw the quoting's refusal into the browser's tab manager).
 */
describe("the dialect's request functions", () => {
  const graphPath = (kind: Parameters<typeof graphObjectSegment>[0], name: string): string[] => [
    "neo4j",
    graphObjectSegment(kind, name),
  ];
  const SAMPLE_COLUMNS = [
    { name: "name", type: "STRING" },
    { name: "age", type: "INTEGER" },
  ];
  const click = (path: readonly string[], columns: readonly { name: string; type: string }[] = []) =>
    (cypherTableQuery as DialectRequestFunction)(...dialectRequestArguments(path, columns));
  const generate = (path: readonly string[], columns: readonly { name: string; type: string }[] = []) =>
    (cypherSelectQuery as DialectRequestFunction)(...dialectRequestArguments(path, columns));

  test("a node label's click reads a bounded sample of its nodes, and never writes SQL", () => {
    const text = click(graphPath("label", "Person"), SAMPLE_COLUMNS);
    expect(text).toBe("MATCH (n:`Person`) RETURN n LIMIT 100");
    expect(text?.startsWith("SELECT")).toBe(false);
  });

  test("a relationship type's click reads its relationships with their ends", () => {
    expect(click(graphPath("relationship_type", "ACTED_IN"))).toBe(
      "MATCH (a)-[r:`ACTED_IN`]->(b) RETURN a, r, b LIMIT 100",
    );
  });

  test("a label and a relationship type of one name are read as what they are (SR5)", () => {
    expect(click(graphPath("label", "KNOWS"))).toBe("MATCH (n:`KNOWS`) RETURN n LIMIT 100");
    expect(click(graphPath("relationship_type", "KNOWS"))).toBe("MATCH (a)-[r:`KNOWS`]->(b) RETURN a, r, b LIMIT 100");
  });

  test("a name with a space, a backtick or non-ASCII letters generates a read the read policy allows (Review focus 2)", () => {
    for (const name of ["Weird Label", "Back`tick", "\u015eehir", "set"]) {
      for (const kind of ["label", "relationship_type"] as const) {
        const text = click(graphPath(kind, name)) ?? "";
        expect({ name, kind, allowed: checkCypherRead(text, NEO4J_POLICY_PROFILE).allowed }).toEqual({
          name,
          kind,
          allowed: true,
        });
      }
    }
  });

  test("an index or a constraint has no generator in v1, so neither writes a request (SR5)", () => {
    expect(click(graphPath("index", "person_name"))).toBeNull();
    expect(click(graphPath("constraint", "person_key"))).toBeNull();
    expect(generate(graphPath("index", "person_name"))).toBeNull();
  });

  test("Generate Query writes the click's read, the columns not spelled", () => {
    for (const path of [graphPath("label", "Person"), graphPath("relationship_type", "ACTED_IN")]) {
      expect(generate(path, SAMPLE_COLUMNS)).toBe(click(path));
    }
  });

  test("a name the quoting refuses writes no request, where the legacy row threw the quoting's refusal", () => {
    for (const name of ["\\u0061", "x\\u0060y", "a\nb"]) {
      for (const kind of ["label", "relationship_type"] as const) {
        expect(() => quoteCypherName(name)).toThrow(CypherNameError);
        expect({ name, kind, table: click(graphPath(kind, name)), select: generate(graphPath(kind, name)) }).toEqual({
          name,
          kind,
          table: null,
          select: null,
        });
      }
    }
  });

  test("an address with no segment is refused in the legacy row's words", () => {
    expect(() => click([])).toThrow("Cannot generate a query: the object address has no segments.");
    expect(() => generate([])).toThrow("Cannot generate a query: the object address has no segments.");
  });
});
