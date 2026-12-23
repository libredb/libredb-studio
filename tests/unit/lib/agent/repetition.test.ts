import { describe, expect, test } from "bun:test";
import { circlesReader, writesInCircles } from "@/lib/agent/repetition";

const PASSAGE =
  "But without a history table, I cannot determine this. Let me try to run a query to see if there is any table that tracks segment changes. " +
  "I will search for tables with that word in the name before I answer the question. ";
/** Text in which every line is new. */
const NEW = Array.from({ length: 100 }, (_, at) => `Customer ${1000 + at} is new.`).join("\n");

describe("a reply that writes in circles", () => {
  test("is one whose last 4,000 characters hold nothing new", () => {
    expect(writesInCircles(NEW + PASSAGE.repeat(18))).toBe(false);
    expect(writesInCircles(NEW + PASSAGE.repeat(20))).toBe(true);
    // Where the text stops in the middle of a sentence too.
    expect(writesInCircles((NEW + PASSAGE.repeat(20)).slice(0, -7))).toBe(true);
    expect(writesInCircles("")).toBe(false);
  });

  test("is not one that says something new on the way", () => {
    const passages = Array.from({ length: 40 }, () => PASSAGE);
    expect(writesInCircles(passages.join(""))).toBe(true);
    expect(writesInCircles(passages.toSpliced(30, 0, "It is in audit_log. ").join(""))).toBe(false);
  });

  test("is not a script that does the same to many tables", () => {
    const script = Array.from(
      { length: 60 },
      (_, at) =>
        `ALTER TABLE sales.orders_${at}\n  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),\n  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),\n  ADD COLUMN created_by bigint REFERENCES hr.employees (id),\n  ADD COLUMN updated_by bigint REFERENCES hr.employees (id);\n`,
    ).join("\n");
    expect(script.length).toBeGreaterThan(12_000);
    const inCircles = circlesReader();
    expect((script.match(/[^ ]* /g) ?? []).filter((piece) => inCircles(piece))).toEqual([]);
  });

  test("is not a script whose every line names something new, however wide the lines are and however they come in", () => {
    const script = (width: number) =>
      Array.from(
        { length: 300 },
        (_, at) =>
          `${`GRANT SELECT ON ALL TABLES IN SCHEMA tenant_${String(at + 1).padStart(3, "0")} TO app; -- `.padEnd(width - 1, "read only ")}\n`,
      ).join("");
    // Widths at which every line is cut at the same places, and the name can stand on a cut.
    for (const width of [40 * 2, 80 * 2]) {
      const text = script(width);
      expect(text.length).toBe(300 * width);
      const stoppedInPiecesOf = Array.from({ length: 12 }, (_, at) => at + 1).filter((size) => {
        const inCircles = circlesReader();
        for (let at = 0; at < text.length; at += size) if (inCircles(text.slice(at, at + size))) return true;
        return false;
      });
      expect(stoppedInPiecesOf).toEqual([]);
    }
  });

  test("is a list of lines that are all the same, once it is long", () => {
    expect(writesInCircles("| delivered |\n".repeat(280))).toBe(false);
    expect(writesInCircles("| delivered |\n".repeat(300))).toBe(true);
  });

  test("is seen piece by piece soon after it began", () => {
    const pieces = (NEW + PASSAGE.repeat(60)).match(/[^ ]* /g) ?? [];
    const inCircles = circlesReader();
    const at = pieces.findIndex((piece) => inCircles(piece));
    const read = pieces.slice(0, at + 1).join("").length;
    expect(read).toBeGreaterThan(NEW.length + 4_000);
    expect(read).toBeLessThan(NEW.length + PASSAGE.length + 4_000 + 300);
  });
});
