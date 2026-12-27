import { describe, expect, test } from "bun:test";
import { chosenNote } from "@/lib/agent/chosen-note";

/** What the model is told a question covers and what it does not. */

const SCHEMA = { label: "Schema", labelPlural: "Schemas" };
const DATABASE = { label: "Database", labelPlural: "Databases" };
const many = (count: number, prefix: string) => Array.from({ length: count }, (_, at) => [`${prefix}${at}`]);

describe("the note of a limited question", () => {
  test.each([
    [
      "names both sides and counts the rest",
      { containers: [["erp"], ["ods"]], others: [["crm"], ["hr"], ["public"], ...many(3, "x")], othersNotNamed: 11 },
      3,
      'This question is limited to the Schemas "erp" and "ods". Not part of it: "crm", "hr", "public" and 14 more Schemas.',
    ],
    [
      "one of each",
      { containers: [["erp"]], others: [["crm"]] },
      30,
      'This question is limited to the Schema "erp". Not part of it: "crm".',
    ],
    [
      "without a name of the others",
      { containers: [["erp"]], others: [["crm"]] },
      0,
      'This question is limited to the Schema "erp". Not part of it: 1 Schema.',
    ],
    ["where nothing else was listed", { containers: [["erp"]] }, 30, 'This question is limited to the Schema "erp".'],
    [
      "a name that would end the quotes or the line",
      { containers: [['a"b\nc']] },
      30,
      'This question is limited to the Schema "a\\"b\\nc".',
    ],
  ])("%s", (_, chosen, named, note) => {
    expect(chosenNote(chosen, [SCHEMA], named)).toBe(note);
  });

  test("what it covers is named in every form, thirty at most", () => {
    const note = chosenNote({ containers: many(32, "s") }, [SCHEMA], 0);
    expect(note).toEndWith('"s29" and 2 more.');
    expect(note).not.toContain('"s30"');
  });

  test("on two levels each stands with the word of its own", () => {
    const chosen = {
      containers: [["Sales"], ["Ops", "dbo"]],
      others: [["HR"], ["Ops", "x"], ["Ops", "y"], ["Ops", "z"]],
      othersNotNamed: 4,
    };
    const start = 'This question is limited to the Database "Sales" and the Schema "Ops.dbo". Not part of it: ';
    const note = (named: number) => chosenNote(chosen, [DATABASE, SCHEMA], named);
    expect(note(3)).toBe(`${start}the Database "HR"; the Schemas "Ops.x", "Ops.y" and 1 more; 4 more.`);
    expect(note(0)).toBe(`${start}1 Database; 3 Schemas; 4 more.`);
  });
});
