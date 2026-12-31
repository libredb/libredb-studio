/**
 * The day a question is asked on, as the model is told it.
 *
 * A model knows no date, and takes "this year" for a year of its training data. The hour is left out, so that the text
 * stays the same all day and a model server can reuse what it has read. Naming this month and last month beside the
 * day was measured too, and no more questions were answered right.
 *
 * @param timeZone The zone the day is read in. The server's own when it is left out.
 */
export function calendarNote(nowMs: number, timeZone?: string): string {
  const read = (form: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat("en", { ...form, timeZone }).format(nowMs).padStart(2, "0");
  const day = [read({ year: "numeric" }), read({ month: "numeric" }), read({ day: "numeric" })].join("-");
  return `Today is ${read({ weekday: "long" })}, ${day}.`;
}
