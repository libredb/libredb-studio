/**
 * src/lib/yaml/parse.ts parses through the parser entry Studio has reviewed, and answers what the `yaml` package's Node
 * entry answers with the same log level: the same errors, warnings and value for every seed fixture and for a table of
 * texts at the parser's edges, a binary scalar included (a Buffer, as the Node entry answers it).
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseDocument, YAMLError as PackageYAMLError } from "yaml";
import { parseYamlDocument, YAMLError } from "@/lib/yaml/parse";

const SEED_FIXTURES = resolve(import.meta.dir, "..", "..", "..", "fixtures", "seed-connections");

const EDGE_TEXTS: Record<string, string> = {
  "an unresolved tag": "label: !UNRESOLVED\n",
  "a duplicate key": "a: 1\na: 2\n",
  "a bad indentation": "a:\n  - b\n c: 1\n",
  "a tab in indentation": "a:\n\t- b\n",
  "aliases, one unresolved": "a: &x {p: 1}\nb: *x\nc: *missing\n",
  "a merge key": "base: &b {p: 1}\nd:\n  <<: *b\n",
  "two documents": "a: 1\n---\nb: 2\n",
  "a binary scalar": "data: !!binary aGVsbG8=\n",
  "a binary scalar under YAML 1.1": "%YAML 1.1\n---\ndata: !!binary aGVsbG8=\n",
  "YAML 1.1 booleans and numbers": "%YAML 1.1\n---\na: yes\nb: 0o17\nc: 1_000\n",
  "an empty text": "",
  "a comment only": "# only\n",
  "an unterminated quoted scalar": 'a: "abc\n',
  "an unterminated flow sequence": "a: [1, 2\n",
  "a byte order mark": "\ufeffa: 1\n",
  "big numbers, infinity and a timestamp": "n: 12345678901234567890\nf: .inf\nt: 2001-12-14t21:59:43.10-05:00\n",
  nulls: "a: ~\nb: null\n",
};

/** What a caller reads from a document: its errors and warnings as the seed reader reads them, and its value. */
function answerOf(doc: ReturnType<typeof parseDocument>) {
  const problem = (error: PackageYAMLError) => ({
    name: error.name,
    code: error.code,
    message: error.message,
    linePos: error.linePos,
    pos: error.pos,
  });
  let value: unknown;
  let failure: string | undefined;
  try {
    value = doc.toJS();
  } catch (err) {
    failure = String(err);
  }
  return { errors: doc.errors.map(problem), warnings: doc.warnings.map(problem), value, failure };
}

const texts: Array<[string, string]> = [
  ...readdirSync(SEED_FIXTURES)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name): [string, string] => [name, readFileSync(join(SEED_FIXTURES, name), "utf8")]),
  ...Object.entries(EDGE_TEXTS),
];

describe("parseYamlDocument", () => {
  test.each(texts)("answers what the package's Node entry answers for %s", (_name, text) => {
    expect(answerOf(parseYamlDocument(text))).toEqual(answerOf(parseDocument(text, { logLevel: "error" })));
  });

  test("answers a binary scalar as a Buffer, as the Node entry does", () => {
    const value = parseYamlDocument("data: !!binary aGVsbG8=\n").toJS() as { data: unknown };
    expect(Buffer.isBuffer(value.data)).toBe(true);
    expect(String(value.data)).toBe("hello");
  });

  test("its YAMLError is the class its failures are instances of", () => {
    const doc = parseYamlDocument('a: "abc\n');
    expect(doc.errors.length).toBeGreaterThan(0);
    for (const error of doc.errors) expect(error).toBeInstanceOf(YAMLError);
    // The package's Node entry is another class: a check against it would never match the entry's failures.
    expect(doc.errors[0] instanceof PackageYAMLError).toBe(false);
  });
});
