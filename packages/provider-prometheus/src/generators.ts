/**
 * What a tree click and Generate Query write for a Prometheus metric (#1085, sections 5.1 and 6.4): the dialect's two
 * request functions, which the manifest names at `editor.dialect.requestFunctions` and the function table serves
 * (`functions.ts`). Studio calls each on its server with the object's path, its columns and the request's scope, and
 * holds the answer to the request form; neither function reads the columns or the scope.
 *
 * A metric is addressed by a SELECTOR, never by a quoted path: the bare name where the lexer reads it as one and a
 * `__name__` matcher for every other name, both written by `metricSelector`, the one PromQL builder (#1085 S4).
 *
 * A tree click writes the instant selector, which evaluates at now and answers one row per series; the record caps
 * the series (#1085, section 5.4), so no bound is written, and PromQL has no statement terminator to append.
 *
 * Generate Query writes exactly ONE runnable expression, the metric's selector on the last line, and the two range
 * forms #1085 section 5.1 teaches as `#` comments above it. PromQL reads `#` as a comment to the end of the line, so
 * the whole buffer, run as it stands, is that one expression. The name reaches its comment JSON-quoted, which escapes
 * CR and LF; the selector reaches its comments already escaped, because `metricSelector` writes any name that is not
 * a bare identifier as a JSON-quoted `__name__` matcher. So neither can end a comment line early and turn its
 * remainder into a second expression. The label columns are not read: a label name is server text too, and nothing
 * here needs one. The rate form is written whatever the metric's type, because nothing a request function receives
 * says it, so its comment says it is the form for a counter. Pure.
 *
 * Ported from Studio's PromQL row of its query generators (`PROMQL_GENERATORS`), with its shared `objectSegment` and
 * `commentName` (the path's last segment, refused when there is none, and `JSON.stringify`) written here.
 */
import { metricSelector } from "./promql";

/**
 * The metric a path addresses: its last segment. Studio refuses an empty address before it calls a request function,
 * so an empty path here is a defect of the caller, refused in the legacy row's words.
 */
function metricOf(path: readonly string[]): string {
  const segment = path[path.length - 1];
  if (segment === undefined) throw new Error("Cannot generate a query: the object address has no segments.");
  return segment;
}

/** The tree click: the metric's instant selector. */
export function promqlTableQuery(path: readonly string[]): string {
  return metricSelector(metricOf(path));
}

/** Generate Query: the metric's selector on the last line, its two range forms as comments above it. */
export function promqlSelectQuery(path: readonly string[]): string {
  const metric = metricOf(path);
  const selector = metricSelector(metric);
  return [
    `# PromQL for the metric ${JSON.stringify(metric)}. Only the last line runs: a line starting with # is a comment.`,
    "# To try a form below, select it after its # and use Run Selected.",
    "#",
    "# Every raw sample from the last five minutes, one column per series:",
    `#   ${selector}[5m]`,
    "# For a counter: its per-second rate over the last hour, one row a minute:",
    `#   rate(${selector}[5m])[1h:1m]`,
    "#",
    "# Every series of the metric as of now, one row per series:",
    selector,
  ].join("\n");
}
