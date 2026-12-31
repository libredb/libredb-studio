import { describe, expect, test } from "bun:test";
import {
  announcesACall,
  holdsNothing,
  isOnlyBrackets,
  lookedOnlyInText,
  markerText,
  OUT_OF_TIME,
  POINT_AT_RESULT,
  TEXT_ANSWER_NOTICES,
  TEXT_ANSWER_RULES,
} from "@/lib/agent/text-ending";
import { readAnswerText } from "@/lib/agent/answer-markers";

/** The words of a run that ends in text (#3889). */

describe("what the run is told", () => {
  test("the four instructions, as they were measured", () => {
    for (const sentence of [
      "Answer in one to four short sentences, the answer first. No tables and no lists of rows: Studio shows the rows itself.",
      "Answer in the language of the question.",
      "Every number you state must be in a result of this conversation.",
      "For a change to data, write the statement in a fenced block and say that the person has to run it.",
    ]) {
      expect(TEXT_ANSWER_RULES).toContain(sentence);
    }
  });

  test("the marker only where there is a result to choose, and then the one the server reads", () => {
    expect(TEXT_ANSWER_RULES).not.toMatch(/\[r\d/);
    const first = "This is result r1. The person sees its rows in a table below your answer";
    const later = "This is result r12. The person sees the rows of one result in a table below your answer";
    const point = "If it is this result, end the answer with [r12] alone on a last line.";
    const long = 'call them "the rows below" and do not write them out.';
    for (const [rows, alone, amongOthers] of [
      [0, "This is result r1.", `${later}. ${point}`],
      [1, `${first}.`, `${later}. ${point}`],
      [10, `${first}.`, `${later}. ${point}`],
      [
        11,
        `This is result r1. The person sees all 11 of its rows in a table below your answer: ${long}`,
        `This is result r12. The person sees all rows of one result in a table below your answer: ${long} ${point}`,
      ],
    ] as const) {
      expect(markerText("r1", false, rows)).toBe(alone);
      expect(markerText("r12", true, rows)).toBe(amongOthers);
    }
    expect(readAnswerText(markerText("r1", false, 11)).named).toEqual([]);
    expect(readAnswerText(markerText("r12", true, 11)).named).toEqual(["r12"]);
  });

  test.each([
    ["no row", [], true],
    ["a count of nothing", [{ count: 0 }], true],
    ["the same as an engine writes a large number", [{ count: "0" }], true],
    ["the same as a bigint", [{ count: BigInt(0) }], true],
    ["a sum of nothing beside its count", [{ count: "0", total: null, average: "0.00" }], true],
    ["a test for a row", [{ exists: false }], true],
    ["a count", [{ count: 3 }], false],
    ["a count beside a sum of nothing", [{ count: 3, total: null }], false],
    ["an empty text, which is a value somebody stored", [{ note: "" }], false],
    ["a name", [{ name: "0-9" }], false],
    ["two rows", [{ count: 0 }, { count: 0 }], false],
    ["a list that holds a zero", [{ counts: [0] }], false],
    ["a stored object whose text cannot be asked for", [{ settings: { toString: "x" } }], false],
  ] as const)("a result holds nothing: %s", (_, rows, nothing) => {
    expect(holdsNothing(rows)).toBe(nothing);
  });

  test("what a limited question says of a result that holds nothing, as it was measured", () => {
    expect(lookedOnlyInText("erp and ods")).toBe(
      "If your answer is that there is none, say that you looked only in erp and ods and that another part of the database can hold it.",
    );
  });

  test("the marker alone on the last line leaves the sentences before it whole", () => {
    expect(readAnswerText("Sales has the most people, 74.\n\n[r2]")).toEqual({
      text: "Sales has the most people, 74.",
      named: ["r2"],
    });
  });

  test("nothing sends it to a report", () => {
    const said = [
      TEXT_ANSWER_RULES,
      ...Object.values(TEXT_ANSWER_NOTICES),
      ...Object.values(OUT_OF_TIME),
      POINT_AT_RESULT,
    ];
    for (const text of said) expect(text).not.toMatch(/report|compose|cite|claim/i);
  });
});

describe("a turn that announces a call and stops", () => {
  const holds = (name: string) => name === "run_read_query";

  test("is recognised by its last sentence", () => {
    for (const text of [
      "Let me look at the salaries.",
      "The schema has an employee table. Now I'll count them.",
      "I\u2019ll check the plan next",
      "Bir sonraki adım run_read_query ile saymak.",
      "Önce tabloları okuyorum:",
      "First, I need to read the table.",
    ]) {
      expect({ text, announces: announcesACall(text, holds) }).toEqual({ text, announces: true });
    }
  });

  test("is no answer, no closing courtesy, no question and no suggested query", () => {
    for (const text of [
      "Sales has the most people, 74.",
      "Sales leads. Let me know if you want the names.",
      "Which query do you mean?",
      "Let me see first. Sales leads.",
      "You have to run this:\n```sql\nUPDATE t SET a = 1\n```",
      "The column first_name is empty in 3 rows.",
      "",
    ]) {
      expect({ text, announces: announcesACall(text, holds) }).toEqual({ text, announces: false });
    }
  });
});

describe("a reply that is only a pair of brackets", () => {
  test("is one pair on one line, and nothing beside it", () => {
    for (const text of ["[2026-11-01]", " [Ankara, Bursa]\n", "[]"]) {
      expect({ text, only: isOnlyBrackets(text) }).toEqual({ text, only: true });
    }
    for (const text of [
      "[2026-11-01] was the best month.",
      "[Anka](https://example.org)",
      "[a] [b]",
      "[2026-01-01,2026-02-01)",
      "[a\nb]",
      "",
    ]) {
      expect({ text, only: isOnlyBrackets(text) }).toEqual({ text, only: false });
    }
  });
});
