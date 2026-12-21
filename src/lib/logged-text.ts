/**
 * A text as the logger writes it with respect to control characters and line breaks.
 *
 * The logger drops these characters from every value it writes, so a log line cannot be forged with them; the
 * credential scrub of server text reads a text through the same function, so it sees a text as the logger would write
 * it. One home for the set, so the two never differ. The rule that writes a value into one line lives here too, for the
 * logger and for a writer that prints to the console itself. It imports nothing, so any module can read it.
 */

/** The control characters the logger drops from every value it writes: C0 except tab, line feed and carriage return. */
const DROPPED_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f]/g;

/** The text with every control character the logger drops removed, and every other character kept in order. */
export function withoutDroppedControls(value: string): string {
  return value.replace(DROPPED_CONTROLS, "");
}

/**
 * A value as the logger writes it into one line: each line break a space, and every control character the logger drops
 * removed, so a value cannot forge a line of its own. The logger writes every value it logs through it, and a writer
 * that prints a value to the console itself, such as the boot banner, writes it through the same function.
 */
export function sanitizeLogValue(value: string): string {
  return withoutDroppedControls(value.replace(/[\r\n]/g, " "));
}
