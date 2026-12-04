/**
 * The texts fsquery's two readers are checked over, the agent's request reader and the confirmation reader: the seeds,
 * which the SDK's corpus generator reads as written, pumps and mutates, and the tokens it pumps and joins
 * (`requestReaderCorpus`, `confirmationReaderCorpus`).
 *
 * The seeds are the statements of tests/fixtures/legacy-language.json's samples that fit the request form's bound,
 * then the texts below, one or more for each rule either reader refuses by, admitted forms beside them, written here
 * with every character past ASCII as an escape.
 */
import type { ConfirmationReaderCorpusOptions, RequestReaderCorpusOptions } from "@libredb/provider-sdk/testing";
import legacy from "../fixtures/legacy-language.json" with { type: "json" };

/** One text or more for each rule, admitted forms beside them. */
const RULE_SEEDS: readonly string[] = [
  // admitted
  "db.listCollections()",
  'db.doc("users/alice").listCollections()',
  'db.collection("users").count()',
  'db.collectionGroup("orders").count().get()',
  'await db.doc("users/alice").get()',
  'db.collection("users").doc("alice").collection("orders").count()',
  // narrowed, one count, value oracle
  'db.collection("users").where("age", ">", 3).count()',
  'db.collection("users").orderBy("a").startAt(1).count()',
  'db.collection("users").aggregate({ a: AggregateField.count(), b: AggregateField.count() })',
  'db.collection("users").aggregate({ total: AggregateField.average("amount") })',
  // documents, document ids, explain
  'db.collection("users").limit(1)',
  'db.collection("users").listDocuments()',
  'db.getAll(db.doc("users/a"), db.doc("users/b"))',
  'db.collection("users").explain({ analyze: true })',
  // colon, control
  'db.doc("a/b:c").listCollections()',
  'db.doc("users/a\\u0001b").get()',
  // the console parser's refusals
  'db.collection("users").add({})',
  'db.collection("users").doc("a").delete()',
  'db.doc("a/b").get(); db.doc("a/c").get()',
  "collection(db, 'users')",
  "db.collection(`a${b}`)",
  "db.collection('never closed",
  "/* never closed",
  'db.collection("\u00e9").count()',
  'db.collection("a\u202eb").count()',
  'db.collection("a\u2028b").count()',
  'db.collection("x\u200by").count()',
];

/** The pieces of an Admin SDK chain a request is built from. */
const TOKENS: readonly string[] = [
  "db",
  ".",
  "collection(",
  "collectionGroup(",
  "doc(",
  "listCollections()",
  "listDocuments()",
  "count()",
  "get()",
  "where(",
  "orderBy(",
  "limit(1)",
  "offset(1)",
  "startAt(",
  "select(",
  "aggregate(",
  "AggregateField.sum(",
  "explain(",
  "findNearest(",
  "add(",
  "await",
  '"users"',
  '"users/alice"',
  "'a:b'",
  "`t`",
  "${",
  "(",
  ")",
  "{",
  "}",
  ",",
  ";",
  "//",
  "/*",
  "*/",
  "\n",
  "\r",
  "\\",
  "\u0000",
  "\u00e9",
  "\u202e",
];

const SAMPLE_SEEDS = legacy.admission.samples
  .map((sample) => sample.statement)
  .filter((statement) => statement.length >= 1 && statement.length <= 4096);

export const READER_CORPUS: Omit<RequestReaderCorpusOptions, "maxCharacters"> & { readonly maxCharacters: 4096 } = {
  seeds: [...SAMPLE_SEEDS, ...RULE_SEEDS],
  tokens: TOKENS,
  maxCharacters: 4096,
  seed: 1,
};

/** The confirmation reader's corpus options, bound by the language's 65,536 bytes, the console's own. */
export const CONFIRMATION_CORPUS: ConfirmationReaderCorpusOptions & { readonly maxTextBytes: 65_536 } = {
  seeds: [...SAMPLE_SEEDS, ...RULE_SEEDS],
  tokens: TOKENS,
  maxTextBytes: 65_536,
  seed: 1,
};
