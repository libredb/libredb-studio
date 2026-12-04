/**
 * Cypher's editor completions stated as data: the neo4j engine's `editor.language.completionData`, which the SDK's
 * completion entry reads through the language's tokenizer (tokenizer.test.ts) at every cursor, with the schema objects
 * Studio's editor holds.
 *
 * The oracle is Studio's legacy completion provider itself, moved with its Monaco registration removed
 * (tests/helpers/legacy-completions.ts, src/lib/db/providers/graph/neo4j/editor-completions.ts at 99045ca7a). The SDK's
 * `checkDeclaredCompletions` compares the table's answer with the legacy answer at every cursor offset of the corpus,
 * item by item; every cursor it finds a difference at is of a class below, counted: each an answer change of the
 * neo4j/completionOffers parity row, or a legacy offer the data cannot state yet, which closes at the parity sweep.
 *
 * The titles of Studio's legacy completion test (tests/unit/editor/cypher-completions.test.ts at 99045ca7a) are kept:
 * the titles of the legacy context and schema readers hold the oracle, and the titles of its registered provider are
 * restated over the SDK's completion entry with that test's schema, each answer change named where the data answers
 * otherwise. How Studio registers the completion under the language's id, and disposes of it, is Studio's to hold.
 */
import { describe, expect, test } from "bun:test";
import {
  type CompletionAnswer,
  type CompletionItem,
  type CompletionSchemaObject,
  compileCompletions,
  completionItemsAt,
} from "@libredb/provider-sdk/completion";
import type { EditorCompletion, EditorTokenizer, ProviderManifest } from "@libredb/provider-sdk/manifest";
import { type CompletionFinding, checkDeclaredCompletions, completionCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { CYPHER_KEYWORDS, lexCypher } from "../../src/lexer";
import { graphObjectSegment, parseGraphObjectSegment } from "../../src/objects-model";
import { NEO4J_POLICY_PROFILE } from "../../src/profile";
import { checkCypherRead } from "../../src/read-policy";
import { CYPHER_CORPUS } from "../fixtures/cypher-corpus";
import {
  type CypherCompletionSchema,
  cypherCompletionContext,
  cypherCompletionSchemaOf,
  legacyCypherCompletions,
} from "../helpers/legacy-completions";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const tokenizerData = engine?.editor.language.tokenizerData;
const completionData = engine?.editor.language.completionData;
if (tokenizerData === undefined || completionData === undefined) {
  throw new Error("The neo4j engine states no editor.language.tokenizerData or completionData.");
}
const TOKENIZER: EditorTokenizer = tokenizerData;
const TABLE: EditorCompletion = completionData;
const COMPILED = compileCompletions(TABLE, TOKENIZER);

/** The legacy test's schema objects, each with the path the tree gives it. */
const SCHEMA_OBJECTS = [
  {
    name: "Person",
    path: ["neo4j", graphObjectSegment("label", "Person")],
    columns: [{ name: "name" }, { name: "born" }],
  },
  { name: "Weird Label", path: ["neo4j", graphObjectSegment("label", "Weird Label")], columns: [{ name: "x y" }] },
  {
    name: "ACTED_IN",
    path: ["neo4j", graphObjectSegment("relationship_type", "ACTED_IN")],
    columns: [{ name: "roles" }],
  },
  // A label and a relationship type of one name (SR5): each lands in its own list.
  { name: "KNOWS", path: ["neo4j", graphObjectSegment("label", "KNOWS")] },
  { name: "KNOWS", path: ["neo4j", graphObjectSegment("relationship_type", "KNOWS")], columns: [{ name: "since" }] },
  // Listed, never offered: an index, a constraint, and a path no graph kind produced.
  { name: "person_name", path: ["neo4j", graphObjectSegment("index", "person_name")], columns: [{ name: "ix" }] },
  { name: "c", path: ["neo4j", graphObjectSegment("constraint", "c")] },
  { name: "users", path: ["public", "users"], columns: [{ name: "email" }] },
  { name: "pathless", columns: [{ name: "nope" }] },
  // A name no quoting can write safely is not offered rather than offered broken.
  { name: "bad", path: ["neo4j", graphObjectSegment("label", "bad\u0001name")] },
];

/**
 * The same objects as Studio's editor hands them to the completion entry: each by its plain name and the object kind
 * the tree listed it under (the kind its segment states), in the tree's order, each kind's objects sorted by name as
 * the catalog sorts them; a column's type is the tree's, which no offer reads.
 */
function editorObjects(objects: typeof SCHEMA_OBJECTS): CompletionSchemaObject[] {
  const listed = objects.flatMap((object): CompletionSchemaObject[] => {
    const segment = object.path?.[object.path.length - 1];
    const parsed = segment === undefined ? undefined : parseGraphObjectSegment(segment);
    if (parsed === undefined) return [{ name: object.name }];
    const columns = (object.columns ?? []).map(({ name }) => ({ name, type: "STRING" }));
    return [{ name: parsed.name, kind: parsed.kind, columns }];
  });
  const order = ["label", "relationship_type", "index", "constraint"];
  return listed.sort(
    (a, b) =>
      (order.indexOf(a.kind ?? "") + 1 || order.length + 1) - (order.indexOf(b.kind ?? "") + 1 || order.length + 1) ||
      a.name.localeCompare(b.name, "en"),
  );
}
const OBJECTS = editorObjects(SCHEMA_OBJECTS);

/** The data's answer with `|` marking the cursor in `withCursor`. */
function declaredAt(withCursor: string, objects: readonly CompletionSchemaObject[] = OBJECTS): CompletionAnswer {
  const cursor = withCursor.indexOf("|");
  const text = withCursor.slice(0, cursor) + withCursor.slice(cursor + 1);
  return completionItemsAt(COMPILED, text, cursor, objects);
}

/** The legacy provider's answer with `|` marking the cursor in `withCursor`. */
function legacyAt(
  withCursor: string,
  schema: CypherCompletionSchema = cypherCompletionSchemaOf(SCHEMA_OBJECTS),
): CompletionAnswer {
  const cursor = withCursor.indexOf("|");
  const text = withCursor.slice(0, cursor) + withCursor.slice(cursor + 1);
  return legacyCypherCompletions(text, cursor, schema, NEO4J_POLICY_PROFILE);
}

const labelsOf = (answer: CompletionAnswer) => answer.items.map((item) => item.label);

describe("cypherCompletionSchemaOf", () => {
  // Alphabetical as a person reads it (localeCompare), not by UTF-16 code unit, which put every capital
  // before every lower-case letter: "bad..." now sorts before "KNOWS".
  test("reads label and relationship-type names through their kind-qualified segment, and properties from their columns", () => {
    expect(cypherCompletionSchemaOf(SCHEMA_OBJECTS)).toEqual({
      labels: ["bad\u0001name", "KNOWS", "Person", "Weird Label"],
      relationshipTypes: ["ACTED_IN", "KNOWS"],
      properties: ["born", "name", "roles", "since", "x y"],
    });
  });

  test("an empty schema completes nothing from it", () => {
    expect(cypherCompletionSchemaOf([])).toEqual({ labels: [], relationshipTypes: [], properties: [] });
  });
});

describe("cypherCompletionContext", () => {
  const forms = NEO4J_POLICY_PROFILE.readPolicy.allowedShowForms;
  const at = (text: string) => cypherCompletionContext(text, forms);

  test("after a colon inside a node pattern, labels; inside a relationship pattern, relationship types", () => {
    expect(at("MATCH (n:")).toEqual({ kind: "label", start: 9 });
    expect(at("MATCH (n:Pe")).toEqual({ kind: "label", start: 9 });
    expect(at("MATCH (n:Person:")).toEqual({ kind: "label", start: 16 });
    expect(at("MATCH (a)-[r:")).toEqual({ kind: "relationship-type", start: 13 });
    expect(at("MATCH (a)-[:ACTED_IN|KN")).toEqual({ kind: "relationship-type", start: 21 });
    // A label predicate outside any pattern is still a label.
    expect(at("MATCH (n) WHERE n:")).toEqual({ kind: "label", start: 18 });
  });

  test("a colon inside a map is a key's separator, not a label, and so is a bar outside a relationship", () => {
    expect(at("MATCH (n {name:")).toEqual({ kind: "keyword", start: 15 });
    expect(at("RETURN 1 |")).toEqual({ kind: "keyword", start: 10 });
  });

  test("after an identifier and a dot, properties; after a number and a dot, not", () => {
    expect(at("MATCH (n) RETURN n.")).toEqual({ kind: "property", start: 19 });
    expect(at("MATCH (n) RETURN n.na")).toEqual({ kind: "property", start: 19 });
    expect(at("MATCH (`a b`) RETURN `a b`.")).toEqual({ kind: "property", start: 27 });
    expect(at("RETURN 1.")).toEqual({ kind: "keyword", start: 9 });
  });

  test("after CALL, procedures, replacing the whole dotted name typed so far", () => {
    expect(at("CALL ")).toEqual({ kind: "procedure", start: 5 });
    expect(at("CALL db")).toEqual({ kind: "procedure", start: 5 });
    expect(at("CALL db.")).toEqual({ kind: "procedure", start: 5 });
    expect(at("call db.schema.vi")).toEqual({ kind: "procedure", start: 5 });
  });

  test("after SHOW, the forms whose words the text has begun; only the word being typed is replaced", () => {
    expect(at("SHOW ")).toEqual({ kind: "show", start: 5, showWords: [] });
    expect(at("SHOW IN")).toEqual({ kind: "show", start: 5, showWords: [] });
    expect(at("SHOW RANGE ")).toEqual({ kind: "show", start: 11, showWords: ["RANGE"] });
    expect(at("show range in")).toEqual({ kind: "show", start: 11, showWords: ["RANGE"] });
    // A form's words on two lines: the replaced text is still on the cursor's line.
    expect(at("SHOW NODE\nUNIQUENESS CON")).toEqual({ kind: "show", start: 21, showWords: ["NODE", "UNIQUENESS"] });
    // Words no form begins with leave the SHOW context.
    expect(at("SHOW INDEXES YIELD ")).toEqual({ kind: "keyword", start: 19 });
  });

  test("elsewhere, keywords, replacing the word being typed", () => {
    expect(at("")).toEqual({ kind: "keyword", start: 0 });
    expect(at("MATCH (n) RET")).toEqual({ kind: "keyword", start: 10 });
    expect(at("MATCH (n)\nRET")).toEqual({ kind: "keyword", start: 10 });
  });

  test("inside a string, a comment or an open backtick name, nothing", () => {
    expect(at("RETURN 'abc")).toBeUndefined();
    expect(at("RETURN 1 // note")).toBeUndefined();
    expect(at("RETURN 1 /* open")).toBeUndefined();
    expect(at("MATCH (n:`Wei")).toBeUndefined();
  });

  /**
   * Each `(` is a token, and the text's list once took a line's tokens as the arguments of one call, which overflows
   * the stack past the arguments a runtime takes: measured on 2026-11-04, 700,000 overflowed under Bun 1.4.4 (600,000
   * did not) and 130,000 under Node 24.22.1, whose V8 is the engine of Chrome and Edge. A million is past both.
   */
  test("a line of 1,000,000 tokens reads to the context its end is in, as a short line does", () => {
    expect(at("(((")).toEqual({ kind: "keyword", start: 3 });
    expect(at("(".repeat(1_000_000))).toEqual({ kind: "keyword", start: 1_000_000 });
    expect(at(`MATCH ${"(".repeat(1_000_000)}n:`)).toEqual({ kind: "label", start: 1_000_008 });
  });
});

describe("the declared completion table", () => {
  test("the table's trigger characters are the legacy provider's: the colon, the dot and the bar that open a context", () => {
    // Registering the table under the language's id and disposing of it is Studio's.
    expect(TABLE.triggerCharacters).toEqual([":", ".", "|"]);
  });

  test("labels after a node pattern's colon, every name backticked", () => {
    // Answer change: the legacy provider wrote a name bare where it reads back as itself (`KNOWS`, `Person`); the
    // data writes every name in backticks, which the read policy reads as the same name.
    const answer = declaredAt("MATCH (n:|");
    expect(labelsOf(answer)).toEqual(["KNOWS", "Person", "Weird Label"]);
    expect(answer.items.map((item) => item.insertText)).toEqual(["`KNOWS`", "`Person`", "`Weird Label`"]);
    expect(labelsOf(legacyAt("MATCH (n:|"))).toEqual(labelsOf(answer));
    expect(legacyAt("MATCH (n:|").items.map((item) => item.insertText)).toEqual(["KNOWS", "Person", "`Weird Label`"]);
    expect(answer.items.every((item) => item.kind === "class" && item.detail === "Node label")).toBe(true);
    expect(answer.start).toBe(9);
  });

  test("relationship types inside a relationship pattern, never the labels", () => {
    // Answer change: the legacy provider drew a relationship type as Monaco's `Struct`, a kind the SDK's closed list
    // does not hold; the data draws it as a class, as a label is drawn.
    const answer = declaredAt("MATCH (a)-[r:AC|]->(b)");
    expect(labelsOf(answer)).toEqual(["ACTED_IN", "KNOWS"]);
    expect(answer.items.every((item) => item.kind === "class" && item.detail === "Relationship type")).toBe(true);
    expect(legacyAt("MATCH (a)-[r:AC|]->(b)").items.every((item) => (item.kind as string) === "struct")).toBe(true);
    expect(answer.start).toBe(13);
  });

  test("property names after a dot, across lines", () => {
    // Answer change: the legacy provider sorted every property name; the data offers each column once in the schema's
    // order, the tree's order of the labels and relationship types that hold it.
    const answer = declaredAt("MATCH (n:Person)\nRETURN n.|");
    expect(labelsOf(answer)).toEqual(["name", "born", "x y", "roles", "since"]);
    expect(labelsOf(legacyAt("MATCH (n:Person)\nRETURN n.|"))).toEqual(["born", "name", "roles", "since", "x y"]);
    expect(answer.items.find((item) => item.label === "x y")?.insertText).toBe("`x y`");
    expect(answer.items.every((item) => item.kind === "field" && item.detail === "Property")).toBe(true);
    expect(answer.start).toBe(26);
  });

  test("a name that is a keyword or a word the read policy refuses is backticked, so the read it completes is allowed", () => {
    // `n.set` is refused with the backtick advice (Review focus 1); `n.\`set\`` runs. The data backticks every name, so
    // a keyword and a refused word are written as the legacy provider wrote them, and a plain word in backticks too.
    const objects: CompletionSchemaObject[] = [
      {
        name: "Match",
        kind: "label",
        columns: [
          { name: "set", type: "STRING" },
          { name: "alter", type: "STRING" },
          { name: "ok", type: "STRING" },
        ],
      },
    ];
    const answer = declaredAt("MATCH (n) RETURN n.|", objects);
    expect(answer.items.map((item) => item.insertText)).toEqual(["`set`", "`alter`", "`ok`"]);
    expect(declaredAt("MATCH (n:|", objects).items.map((item) => item.insertText)).toEqual(["`Match`"]);
    for (const item of answer.items) {
      expect(checkCypherRead(`MATCH (n) RETURN n.${item.insertText}`, NEO4J_POLICY_PROFILE).allowed).toBe(true);
    }
  });

  test("after CALL, exactly the profile's allowed procedures", () => {
    // Answer change: the legacy provider drew a procedure as Monaco's `Function`; the data draws it as a value of a
    // closed set, the nearest kind the SDK's closed list holds.
    const answer = declaredAt("CALL db.|");
    expect(labelsOf(answer)).toEqual([...NEO4J_POLICY_PROFILE.readPolicy.allowedProcedures]);
    expect(answer.items.every((item) => item.kind === "value" && item.detail === "Procedure")).toBe(true);
    expect(answer.start).toBe(5);
  });

  test("after SHOW, the profile's allowed forms, a name placeholder dropped", () => {
    // The first word after SHOW: every form, inserted whole. Answer change: no filter text, where the legacy provider
    // filtered on the words still to come, the same words at that cursor.
    const all = declaredAt("SHOW |");
    expect(labelsOf(all)).toContain("INDEXES");
    expect(labelsOf(all)).toContain("DATABASE");
    expect(labelsOf(all)).not.toContain("DATABASE *");
    expect(labelsOf(all)).not.toContain("TRANSACTIONS");
    expect(new Set(labelsOf(all)).size).toBe(all.items.length);
    expect(labelsOf(all)).toEqual(labelsOf(legacyAt("SHOW |")));
    expect(all.items.every((item) => item.insertText === item.label && item.filterText === undefined)).toBe(true);
    expect(all.items.every((item) => item.kind === "keyword" && item.detail === "SHOW form")).toBe(true);
    // A legacy offer the data cannot state yet: after a form's first word, the legacy provider offered the rest of each
    // form it begins; the data has left the SHOW form there and offers the keywords.
    expect(legacyAt("SHOW RANGE |").items.map((item) => item.insertText)).toEqual(["INDEXES"]);
    expect(labelsOf(declaredAt("SHOW RANGE |"))).toEqual([...CYPHER_KEYWORDS].sort());
  });

  test("the procedures and the SHOW forms the table offers are the policy profile's own lists", () => {
    // The legacy provider read them from the connected engine's profile, and offered nothing without one; the data
    // states the one profile's lists.
    const words = (name: string) => TABLE.wordLists.find((list) => list.name === name)?.words;
    expect(words("procedures")).toEqual([...NEO4J_POLICY_PROFILE.readPolicy.allowedProcedures]);
    const forms: string[] = [];
    for (const form of NEO4J_POLICY_PROFILE.readPolicy.allowedShowForms) {
      const label = form.filter((word) => word !== "*").join(" ");
      if (!forms.includes(label)) forms.push(label);
    }
    expect(words("showForms")).toEqual(forms);
    expect(legacyCypherCompletions("CALL ", 5, cypherCompletionSchemaOf([]), undefined).items).toEqual([]);
  });

  test("keywords elsewhere, the lexer's own table", () => {
    const answer = declaredAt("MATCH (n) RET|");
    expect(labelsOf(answer)).toEqual([...CYPHER_KEYWORDS].sort());
    expect(answer.items.every((item) => item.kind === "keyword" && item.detail === "Keyword")).toBe(true);
    expect(answer.start).toBe(10);
  });

  test("nothing inside a string", () => {
    expect(declaredAt("RETURN 'a|").items).toEqual([]);
  });

  test("a name holding a unicode escape is offered, where the legacy provider left it out", () => {
    // Answer change: the legacy quoting refused a name holding a backslash-u escape, so it was not offered; the data
    // writes it in backticks, and the read policy refuses the statement it completes before anything is sent.
    const objects: CompletionSchemaObject[] = [{ name: "x\\u0060y", kind: "label" }];
    expect(declaredAt("MATCH (n:|", objects).items.map((item) => item.insertText)).toEqual(["`x\\u0060y`"]);
    expect(
      legacyAt("MATCH (n:|", cypherCompletionSchemaOf([{ path: [graphObjectSegment("label", "x\\u0060y")] }])).items,
    ).toEqual([]);
    const verdict = checkCypherRead("MATCH (n:`x\\u0060y`) RETURN n", NEO4J_POLICY_PROFILE);
    expect(verdict.allowed ? null : verdict.refusal.code).toBe("unicode-escape");
  });
});

/** The texts the declared table is held to the legacy provider over: every cursor of each. */
const SEEDS: readonly string[] = [
  ...new Set([
    "MATCH (n:",
    "MATCH (n:Pe",
    "MATCH (n:Person:",
    "MATCH (a)-[r:",
    "MATCH (a)-[:ACTED_IN|KN",
    "MATCH (n) WHERE n:",
    "MATCH (n {name:",
    "RETURN 1 |",
    "MATCH (n) RETURN n.",
    "MATCH (n) RETURN n.na",
    "MATCH (`a b`) RETURN `a b`.",
    "RETURN 1.",
    "CALL ",
    "CALL db",
    "CALL db.",
    "call db.schema.vi",
    "SHOW ",
    "SHOW IN",
    "SHOW RANGE ",
    "show range in",
    "SHOW NODE\nUNIQUENESS CON",
    "SHOW INDEXES YIELD ",
    "",
    "MATCH (n) RET",
    "MATCH (n)\nRET",
    "RETURN 'abc",
    "RETURN 1 // note",
    "RETURN 1 /* open",
    "MATCH (n:`Wei",
    "MATCH (n:Person)\nRETURN n.",
    "MATCH (a)-[r:AC]->(b)",
    ...CYPHER_CORPUS.map((entry) => entry.text),
  ]),
];
const CORPUS = completionCorpus(SEEDS);
const LEGACY_SCHEMA = cypherCompletionSchemaOf(SCHEMA_OBJECTS);
const FINDINGS: readonly CompletionFinding[] = checkDeclaredCompletions({
  completionData: TABLE,
  tokenizerData: TOKENIZER,
  corpus: CORPUS,
  objects: OBJECTS,
  legacy: (text, offset) => legacyCypherCompletions(text, offset, LEGACY_SCHEMA, NEO4J_POLICY_PROFILE),
});

/** The last significant lexer token of `before`, read as the legacy provider read it, or undefined. */
function lastSignificant(before: string) {
  try {
    return lexCypher(before)
      .filter((token) => token.kind !== "whitespace" && token.kind !== "comment")
      .at(-1);
  } catch {
    return undefined;
  }
}

/** A class of the cursors the table answers otherwise than the legacy provider, and why. */
interface CursorClass {
  readonly id: string;
  readonly row: "answer change" | "gap";
  readonly why: string;
  readonly owns: (finding: CompletionFinding, before: string) => boolean;
  readonly cursors: number;
}

const legacyContext = (before: string) =>
  cypherCompletionContext(before, NEO4J_POLICY_PROFILE.readPolicy.allowedShowForms);

const CLASSES: readonly CursorClass[] = [
  {
    id: "procedure-kind",
    row: "answer change",
    why: "A procedure is drawn as a value of a closed set, where the legacy provider drew it as Monaco's Function, a kind the SDK's closed list does not hold.",
    owns: (finding) => finding.field === "kind" && finding.legacy === "function" && finding.declared === "value",
    cursors: 140,
  },
  {
    id: "names-backticked",
    row: "answer change",
    why: "Every label and relationship type name is written in backticks, where the legacy provider wrote a name bare when it reads back as itself and as no word the lexer or the read policy treats specially.",
    owns: (finding) =>
      finding.field === "insertText" &&
      typeof finding.legacy === "string" &&
      finding.declared === `\`${finding.legacy}\``,
    cursors: 61,
  },
  {
    id: "show-filter-text",
    row: "answer change",
    why: "A SHOW form offered at the first word after SHOW has no filter text, where the legacy provider filtered on the words still to come, which at that word are the form's own words.",
    owns: (finding) => finding.field === "filterText" && finding.declared === undefined && finding.legacy !== undefined,
    cursors: 105,
  },
  {
    id: "property-order",
    row: "answer change",
    why: "Property names are offered each once in the schema's order, where the legacy provider sorted them.",
    owns: (finding, before) => finding.field === "label" && legacyContext(before)?.kind === "property",
    cursors: 49,
  },
  {
    id: "show-form-tail",
    row: "gap",
    why: "After a form's first word, the legacy provider offered the rest of each allowed form the words typed begin; the data leaves the SHOW form after its first word and offers the keywords, since a state for each word of a form would pass the tokenizer's twelve states.",
    owns: (finding, before) => {
      const context = legacyContext(before);
      return context?.kind === "show" && (context.showWords?.length ?? 0) > 0;
    },
    cursors: 37,
  },
  {
    id: "map-colon",
    row: "answer change",
    why: "A colon inside a map's braces opens a label in the data, where the legacy provider read the innermost open bracket and offered the keywords: the tokenizer's main states follow the last bracket opened, not a stack of them.",
    owns: (finding, before) =>
      finding.field === "label" && legacyContext(before)?.kind === "keyword" && before.lastIndexOf("{") > -1,
    cursors: 7,
  },
  {
    id: "typed-quoted-name",
    row: "answer change",
    why: "Right after a backtick name or a parameter, the data replaces it as the word being typed, since both are drawn as identifiers, where the legacy provider replaced nothing there and offered the keywords at the cursor.",
    owns: (finding, before) => {
      const last = lastSignificant(before);
      return (
        (finding.field === "start" || finding.field === "item") &&
        (last?.kind === "backtick" || last?.kind === "parameter") &&
        last.end === before.length
      );
    },
    cursors: 27,
  },
  {
    id: "word-before-line-break",
    row: "answer change",
    why: "At the start of a line after one that ends in a word, the legacy provider read that word as the one being typed and replaced it across the line break; the data replaces nothing there.",
    owns: (finding, before) =>
      finding.field === "start" &&
      typeof finding.legacy === "number" &&
      finding.legacy < before.length - (before.split(/\r\n|\r|\n/).at(-1)?.length ?? 0),
    cursors: 1,
  },
  {
    id: "comment-keywords",
    row: "answer change",
    why: "In a line comment, and right after a closed block comment, the data offers the keywords, since a line comment is drawn in the main state it stands in (the tokenizer's twelve states hold no state of its own for it), where the legacy provider offered nothing after a comment. The editor makes no quick suggestion in a comment, so the keywords appear only when asked for.",
    owns: (finding, before) =>
      finding.field === "item" && finding.legacy === undefined && legacyContext(before) === undefined,
    cursors: 66,
  },
  {
    id: "dot-after-number",
    row: "answer change",
    why: "After a dot that follows a number or a bracket, the data offers the properties, where the legacy provider offered them only after a name and offered the keywords there.",
    owns: (finding, before) =>
      finding.field === "label" && legacyContext(before)?.kind === "keyword" && /\.\s*$/.test(before),
    cursors: 5,
  },
  {
    id: "bar-after-bracket",
    row: "answer change",
    why: "A bar inside a parenthesis that a closed list or pattern bracket comes before, as in FOREACH (x IN [1] |, is read in the main state the closing bracket left, so the data offers the keywords, where the legacy provider read the innermost open bracket, the parenthesis, and offered the labels.",
    owns: (finding, before) => finding.field === "label" && legacyContext(before)?.kind === "label",
    cursors: 8,
  },
  {
    id: "backticked-procedure-part",
    row: "answer change",
    why: "A procedure name written with a backticked part after CALL is replaced whole by the data, which offers the procedures there, where the legacy provider joined only plain words into the name, read the dot after a backticked part as a property's and replaced from the cursor.",
    owns: (finding, before) =>
      finding.field === "start" &&
      /\bcall\b/i.test(before) &&
      typeof finding.declared === "number" &&
      before.slice(finding.declared).includes("`"),
    cursors: 3,
  },
];

/** Every finding with the first class that owns it, or none. */
const CLASSIFIED = FINDINGS.map((finding) => ({
  finding,
  owner: CLASSES.find((entry) => entry.owns(finding, finding.text.slice(0, finding.offset)))?.id,
}));

describe("the declared table against the legacy provider", () => {
  test("the table answers the legacy provider's items at every cursor of the corpus, but for the listed classes", () => {
    expect(CORPUS.length).toBeGreaterThan(3000);
    expect(CLASSIFIED.filter(({ owner }) => owner === undefined).map(({ finding }) => finding)).toEqual([]);
  });

  test("every class is named, explained and counted, and the corpus holds a cursor of each", () => {
    const counted = CLASSES.map(({ id }) => ({ id, cursors: CLASSIFIED.filter(({ owner }) => owner === id).length }));
    expect(counted).toEqual(CLASSES.map(({ id, cursors }) => ({ id, cursors })));
    for (const entry of CLASSES) {
      expect(entry.why.length).toBeGreaterThan(0);
      expect(entry.cursors).toBeGreaterThan(0);
    }
  });

  test("an item the legacy provider offered is never answered with an item of another kind of name", () => {
    // A guard on the classes above: where both answers offer names, they are the same names but for the order.
    const names = (items: readonly CompletionItem[]) => items.map((item) => item.label).sort();
    for (const withCursor of ["MATCH (n:|", "MATCH (a)-[r:|", "MATCH (n) RETURN n.|", "CALL |", "SHOW |"]) {
      expect(names(declaredAt(withCursor).items)).toEqual(names(legacyAt(withCursor).items));
    }
  });
});
