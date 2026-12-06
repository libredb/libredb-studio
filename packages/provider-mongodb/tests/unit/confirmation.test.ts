/**
 * mongo's confirmation reader, the package's own: Studio calls it on its server with the statement alone, and its
 * answer does not decide alone, so Studio's SQL keyword reading stays in front of it.
 *
 * It is MongoDB's row of Studio's confirmation vocabulary (src/lib/languages/mongo/destructive.ts at 99045ca7a, its
 * operations and its reader ported verbatim) served as a package's reader, by the rule Studio's tests serve a legacy
 * row with (`fromLegacyRow`, tests/helpers/planted-confirmation-readers.ts): `unreadable` where the row's reader answers
 * none, else the names it answers that the row declares, in the order it answers them, once each. The row refuses no
 * text.
 *
 * The row named its two writing pipeline stages `$out` and `$merge`; an operation a reader names begins with a letter,
 * so the reader names them `out` and `merge`, and each case that pins a stage's name pins the new spelling.
 *
 * The cases are the MongoDB rows of Studio's tests/unit/db/destructive-commands.test.ts at that commit, their titles
 * kept: the shared gate asked where the row's reading was unreadable or named a declared operation, which `asks`
 * restates over the reader's answer.
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, type ConfirmationReading } from "@libredb/provider-sdk/calls";
import { MONGO_CONFIRMATION, mongoConfirmation } from "../../src/confirmation";

const SLOT = "/statementLanguageData/confirmation/function";

/** The reader's answer to `text`, held to the slot's form as Studio's host holds it. */
function reading(text: string): ConfirmationReading {
  const held = checkFunctionAnswer(SLOT, mongoConfirmation(text), [text]);
  if (held.kind !== "read") throw new Error(`The answer to ${JSON.stringify(text)} was refused: ${held.refusal}`);
  return held.answer;
}

/** Whether the gate asks before `text`: an unreadable text, or one naming a declared operation. */
function asks(text: string): boolean {
  const read = reading(text);
  return read.kind === "unreadable" || (read.kind === "operations" && read.operations.length > 0);
}

describe("mongo's confirmation reader", () => {
  test("states the legacy row's six operations, the stages without their $, and does not decide alone", () => {
    expect(MONGO_CONFIRMATION).toEqual({
      operations: ["deleteOne", "deleteMany", "updateOne", "updateMany", "out", "merge"],
      decidesAlone: false,
      safetyAnalysis: true,
      maxTextBytes: null,
    });
    expect(Object.isFrozen(MONGO_CONFIRMATION) && Object.isFrozen(MONGO_CONFIRMATION.operations)).toBe(true);
  });

  test.each<[string, string]>([
    ["deleteMany", '{"collection":"users","operation":"deleteMany","filter":{}}'],
    ["deleteOne", '{"collection":"users","operation":"deleteOne","filter":{"_id":1}}'],
    ["updateMany", '{"collection":"users","operation":"updateMany","filter":{},"update":{"$unset":{"email":""}}}'],
    ["updateOne", '{"collection":"users","operation":"updateOne","filter":{"_id":1},"update":{"$set":{"a":1}}}'],
  ])("asks before a MongoDB %s", (label, query) => {
    expect(asks(query)).toBe(true);
    expect(reading(query)).toEqual({ kind: "operations", operations: [label] });
  });

  test.each<[string, string]>([
    ["find", '{"collection":"users","operation":"find","filter":{"age":{"$gt":18}}}'],
    ["findOne", '{"collection":"users","operation":"findOne","filter":{}}'],
    ["count", '{"collection":"users","operation":"count","filter":{}}'],
    ["distinct", '{"collection":"products","operation":"distinct","field":"category"}'],
    ["insertOne", '{"collection":"users","operation":"insertOne","documents":[{"name":"J"}]}'],
    ["insertMany", '{"collection":"users","operation":"insertMany","documents":[{"name":"J"}]}'],
    ["aggregate", '{"collection":"orders","operation":"aggregate","pipeline":[{"$group":{"_id":"$status"}}]}'],
  ])("does not ask before a MongoDB %s", (_label, query) => {
    expect(asks(query)).toBe(false);
  });

  test.each<[string, string]>([
    ["out", '{"collection":"orders","operation":"aggregate","pipeline":[{"$match":{}},{"$out":"orders_copy"}]}'],
    [
      "merge",
      '{"collection":"orders","operation":"aggregate","pipeline":[{"$merge":{"into":"totals","whenMatched":"replace"}}]}',
    ],
  ])("asks before an aggregate whose pipeline carries $%s", (label, query) => {
    expect(asks(query)).toBe(true);
    expect(reading(query)).toEqual({ kind: "operations", operations: [label] });
  });

  test.each<[string, string]>([
    ["a pipeline that is not an array", '{"collection":"o","operation":"aggregate","pipeline":{"$out":"x"}}'],
    ["a stage that is not an object", '{"collection":"o","operation":"aggregate","pipeline":[1,null,"$out"]}'],
    ["no pipeline at all", '{"collection":"o","operation":"aggregate"}'],
  ])("does not ask for an aggregate with %s", (_label, query) => {
    expect(asks(query)).toBe(false);
  });

  test.each<[string, string]>([
    ["a document that never closes", '{"collection":"users","operation":"deleteMany"'],
    ["a trailing comma", '{"operation":"find",}'],
    ["mongosh shell syntax", "db.users.deleteMany({})"],
    ["a bare word", "deleteMany"],
    ["a JSON array", '[{"operation":"find"}]'],
    ["a JSON null", "null"],
    ["a JSON number", "5"],
    ["an operation that is not a string", '{"collection":"users","operation":7}'],
    ["no operation key", '{"collection":"users"}'],
  ])("asks when the payload cannot be read as a command document: %s", (_label, query) => {
    expect(asks(query)).toBe(true);
    expect(reading(query)).toEqual({ kind: "unreadable" });
  });

  test.each<[string, string]>([
    ["nothing", ""],
    ["whitespace", "  \n "],
  ])("does not ask for %s, which is not a command", (_label, query) => {
    expect(asks(query)).toBe(false);
  });

  test("matches the operation spelling the provider dispatches on", () => {
    // `SUPPORTED_OPERATIONS` is checked case-sensitively, so `DELETEMANY` is refused
    // before any collection is touched: prompting for it would be a prompt about text
    // that cannot run.
    expect(asks('{"collection":"users","operation":"DELETEMANY"}')).toBe(false);
  });

  test("names no MongoDB operation the provider cannot dispatch", () => {
    // The gate's vocabulary may not invent operations: `drop`, `dropDatabase` and
    // `createIndex` are absent from `SUPPORTED_OPERATIONS`, so this editor cannot run
    // them and a row for them would be a prompt about something unreachable.
    for (const absent of [
      "drop",
      "dropCollection",
      "dropDatabase",
      "createIndex",
      "renameCollection",
      "$out",
      "$merge",
    ]) {
      expect(MONGO_CONFIRMATION.operations.includes(absent)).toBe(false);
    }
  });

  test("names each declared operation once, in the order the pipeline first names it", () => {
    const text =
      '{"collection":"o","operation":"aggregate","pipeline":[{"$merge":{"into":"a"}},{"$out":"b"},{"$merge":{"into":"c"}}]}';
    expect(reading(text)).toEqual({ kind: "operations", operations: ["merge", "out"] });
  });
});
