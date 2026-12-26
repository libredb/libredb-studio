import { describe, expect, test } from "bun:test";
import { calendarNote } from "@/lib/agent/context/calendar";

describe("the day a question is asked on", () => {
  test("is said with its weekday, and with two digits for a month and a day below ten", () => {
    expect(calendarNote(Date.parse("2026-12-23T12:00:00Z"), "UTC")).toBe("Today is Wednesday, 2026-12-23.");
    expect(calendarNote(Date.parse("2027-03-05T12:00:00Z"), "UTC")).toBe("Today is Friday, 2027-03-05.");
  });

  test("is the day in the given time zone", () => {
    const late = Date.parse("2026-11-30T22:30:00Z");
    expect(calendarNote(late, "UTC")).toBe("Today is Monday, 2026-11-30.");
    expect(calendarNote(late, "Europe/Istanbul")).toBe("Today is Tuesday, 2026-12-01.");
  });

  test("is the day of the server where no time zone is given", () => {
    const zone = process.env.TZ;
    process.env.TZ = "Pacific/Kiritimati";
    try {
      expect(calendarNote(Date.parse("2026-11-30T22:30:00Z"))).toBe("Today is Tuesday, 2026-12-01.");
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  test("is the same text all day, so that a model server can reuse what it has read", () => {
    expect(calendarNote(Date.parse("2026-12-23T01:00:00Z"), "UTC")).toBe(
      calendarNote(Date.parse("2026-12-23T23:00:00Z"), "UTC"),
    );
  });
});
