/**
 * The texts InfluxQL's two readers are checked over, the agent's request reader and the confirmation reader: the seeds,
 * which the SDK's corpus generator reads as written, pumps and mutates, and the tokens it pumps and joins
 * (`requestReaderCorpus`, `confirmationReaderCorpus`).
 *
 * The seeds are tests/fixtures/reader-seeds.json, written by the lane's generator from the package's own files, never
 * typed: every statement a capture under tests/fixtures/influxdb/ sent (the differential and agent-boundary sets
 * included), and every string literal of the policy, agent-statement and lexer tests (the policy corpus), each of 1 to
 * 4,096 code units; then the texts below, one or more for each rule either reader refuses by, written here with every
 * character past ASCII as an escape. tests/fixtures/legacy-fingerprints.json and legacy-confirmation.json hold the
 * legacy readers' verdicts over the corpora these options build.
 *
 * The confirmation reader's corpus pumps each seed to the language's 65,536 bytes and to half of that, so it takes the
 * capture statements and the rule texts as seeds and leaves out the policy tests' texts, which would make it over 100
 * million characters; those texts reach the confirmation reader through the request corpus, which its parity test
 * reads too (`confirmation.test.ts`).
 */
import type { ConfirmationReaderCorpusOptions, RequestReaderCorpusOptions } from "@libredb/provider-sdk/testing";
import seeds from "../fixtures/reader-seeds.json" with { type: "json" };

/** One text or more for each rule, admitted forms beside them. */
const RULE_SEEDS: readonly string[] = [
  // admitted
  'SELECT * FROM "home" WHERE time > now() - 1h LIMIT 10',
  'select *  from "home"',
  'SELECT mean("temp") FROM "home".."home" WHERE time > now() - 1d GROUP BY time(1m) SLIMIT 2',
  "SHOW DATABASES",
  'SHOW TAG VALUES FROM "home" WITH KEY = "room"',
  "SHOW FIELD KEYS",
  'EXPLAIN ANALYZE VERBOSE SELECT * FROM "home"',
  'SELECT * FROM (SELECT * FROM "home") WHERE time > 0',
  "SELECT * FROM /^ho/",
  "SELECT 1;",
  // empty
  "-- only a comment",
  "/* only a comment */",
  // flux
  'from(bucket: "home") |> range(start: -1h)',
  'import "csv"',
  // lexical
  "SELECT 'never closed",
  'SELECT "a\nb" FROM "home"',
  'SELECT * FROM "home" WHERE time > now() - 10\u00b5s',
  "SELECT \u0001 FROM m",
  "SELECT 'bad \\q escape'",
  // bound-parameter
  "SELECT * FROM m WHERE a = $x",
  // multiple-statements
  "SELECT 1; SELECT 2",
  "SHOW DATABASES SHOW DATABASES",
  // not-a-read
  "DROP DATABASE home",
  "EXPLAIN DROP DATABASE home",
  "SELECT * FROM m WHERE delete = 1",
  '"home"',
  // into
  'SELECT * INTO "copy" FROM "home"',
  // carriage-return
  "SELECT 1\r",
  "SELECT * FROM m -- x\rDROP DATABASE home",
  // comment
  'SELECT * FROM "home" -- why',
  "SELECT /* why */ 1",
  // show-kind
  "SHOW QUERIES",
  "SHOW USERS",
  'SHOW "x"',
  "SHOW",
  // show-database
  'SHOW MEASUREMENTS ON "home"',
  'SHOW TAG KEYS FROM "db".."m"',
  // explain-target
  "EXPLAIN SHOW DATABASES",
  "EXPLAIN",
  // past ASCII inside quotes, which a statement may hold
  'SELECT * FROM "h\u00f6me" WHERE "room" = \'k\u00fcche\'',
  'SELECT * FROM "a\u202eb"',
  'SELECT * FROM "a\u2028b"',
  "SELECT * FROM m WHERE t = 'x\u200by'",
];

/** The pieces of InfluxQL a request is built from. */
const TOKENS: readonly string[] = [
  "SELECT",
  "SHOW",
  "EXPLAIN",
  "ANALYZE",
  "VERBOSE",
  "FROM",
  "WHERE",
  "INTO",
  "ON",
  "WITH KEY =",
  "DATABASES",
  "MEASUREMENTS",
  "TAG KEYS",
  "FIELD KEYS",
  "RETENTION POLICIES",
  "SERIES",
  "QUERIES",
  "USERS",
  "DROP",
  "DELETE",
  "LIMIT 1",
  "SLIMIT 1",
  "GROUP BY time(1m)",
  "time > now() - 1h",
  "*",
  '"home"',
  '"db".."m"',
  "'text'",
  "/re/",
  "=~",
  ";",
  "\r",
  "\n",
  "--",
  "/*",
  "*/",
  "$x",
  "|>",
  "(",
  ")",
  ",",
  ".",
  "\\",
  "\u00b5",
  "\u0000",
  "\u202e",
];

export const READER_CORPUS: Omit<RequestReaderCorpusOptions, "maxCharacters"> & { readonly maxCharacters: 4096 } = {
  seeds: [...seeds.captures, ...seeds.policyTests, ...RULE_SEEDS],
  tokens: TOKENS,
  maxCharacters: 4096,
  seed: 1,
};

/** The confirmation reader's corpus options, bound by the language's 65,536 bytes. */
export const CONFIRMATION_CORPUS: ConfirmationReaderCorpusOptions & { readonly maxTextBytes: 65_536 } = {
  seeds: [...seeds.captures, ...RULE_SEEDS],
  tokens: TOKENS,
  maxTextBytes: 65_536,
  seed: 1,
};
