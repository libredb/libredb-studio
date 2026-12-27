/**
 * The comparable spelling of an object ADDRESS every reader of one needs (#789), and the
 * address as a query string and as a label.
 *
 * The other operation every reader needs, the order over paths, is the SDK's
 * `comparePaths` (`@libredb/provider-sdk/objects`), and every reader imports it from there: this
 * module is in the VS Code extension's host bundle, whose only package is vscode-jsonrpc
 * (vscode-extension/scripts/bundle-checks.mjs, `hostViolations`), so it states no order and
 * re-exports none.
 *
 * One home, beside `object-kinds.ts` and `object-address.ts`, because every copy of a spelling is
 * one more chance for two readers to disagree about where a row goes. Every caller joins a listing
 * to a bulk detail read on the path, so the two answers have to be ordered and keyed by the same
 * rule or the join is by accident.
 *
 * It lives here rather than in `object-kinds.ts`, which standing ruling 5h named while there
 * were still four copies: that file's own docblock scopes it to "pure derivations over an
 * engine's object model", and no function below reads a model. The move
 * ruling 5h asked for is the one that happened; only the file name is different, and this
 * sentence is the record of that.
 */

/**
 * The separator that turns a path into one comparable, collision-free string.
 *
 * A control character (US, 0x1F), because it cannot occur inside an identifier on any engine
 * this product serves, so two different paths cannot produce one key. A dot or a slash can:
 * `["a.b"]` and `["a", "b"]` would collide, and a collision here silently joins one object's
 * columns onto another's.
 */
const SEGMENT_SEPARATOR = String.fromCharCode(31);

/**
 * One comparable spelling of a path, for EQUALITY and for map keys. Never for ordering:
 * `comparePaths` is the order, and a joined string orders the separator rather than the
 * segments.
 *
 * `JSON.stringify` is deliberately not used, for the reason standing ruling 5g gives: JSON
 * escaping rewrites a quote, a backslash and every control character, so a key built that way
 * here and another way in the object browser would agree on ordinary names and drift on
 * exotic ones. That is how two joins came to disagree before.
 */
export function pathKey(path: readonly string[]): string {
  return path.join(SEGMENT_SEPARATOR);
}

/** Whether `path` is `above` or lies in it, part by part. A part that is not known, undefined, equals no name. */
export const isWithin = (path: readonly (string | undefined)[], above: readonly string[]): boolean =>
  above.every((part, at) => part === path[at]);

/**
 * The query parameter an object ADDRESS travels under, repeated once per segment.
 *
 * Module-private on purpose: the writer (`objectPathQuery`, called by the maintenance deep
 * link) and the reader (`readObjectPathParam`, called by the admin Operations page) are both
 * below, so no caller outside this file ever spells the name - two spellings of a parameter
 * name is the same class of disagreement as two spellings of a path (#789).
 */
const OBJECT_PATH_PARAM = "path";

/**
 * An address as a query string, one `path=` parameter per SEGMENT.
 *
 * There is no separator, deliberately, and that is the whole of the design. Every
 * defect this epic has paid for came from a reader splitting a string back into segments by
 * a character the writer never escaped: a table named `a.b` read as `a`.`b`. Here the URL
 * grammar does the escaping - `URLSearchParams` percent-encodes each value - so a segment
 * containing a dot, a space, a `/`, an `&` or a `#` survives byte for byte, the ORDER and the
 * COUNT of the segments come from the parameter list rather than from a scheme of our own,
 * and an empty segment stays a segment. A JSON array in one parameter would also round-trip,
 * and was refused for the reason standing ruling 5g refuses `JSON.stringify` as a path key:
 * it introduces a second escaping rule that a reader can implement differently.
 */
export function objectPathQuery(path: readonly string[]): string {
  const params = new URLSearchParams();
  for (const segment of path) params.append(OBJECT_PATH_PARAM, segment);
  return params.toString();
}

/**
 * The same address read back. `null` is a link that named no object, which is a different
 * fact from a link that named one: the destination says so rather than filtering by nothing.
 */
export function readObjectPathParam(params: Pick<URLSearchParams, "getAll">): readonly string[] | null {
  const segments = params.getAll(OBJECT_PATH_PARAM);
  return segments.length === 0 ? null : segments;
}

/**
 * An address for a HUMAN to read, and never for a machine to split again: the dotted
 * spelling every engine here accepts, so a modal header names the object the operator
 * clicked rather than a label two objects can share. `pathKey` is the machine's spelling.
 */
export function objectPathLabel(path: readonly string[]): string {
  return path.join(".");
}
