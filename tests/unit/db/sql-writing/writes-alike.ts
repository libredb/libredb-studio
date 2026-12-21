/**
 * Whether two composed SQL writing rows write alike, read by the tests that hold a record against Studio's standard
 * row (`NO_CONNECTION_SQL_WRITING`): each function the same function, each type name set the same list, each type
 * pattern the same source and flags, and each record the same members, a member left undefined read as left out.
 */
export function writesAlike(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left instanceof RegExp || right instanceof RegExp) {
    return (
      left instanceof RegExp && right instanceof RegExp && left.source === right.source && left.flags === right.flags
    );
  }
  if (left instanceof Set || right instanceof Set) {
    return left instanceof Set && right instanceof Set && writesAlike([...left], [...right]);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => writesAlike(item, right[index]))
    );
  }
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  const keys = statedKeys(left);
  return (
    writesAlike(keys, statedKeys(right)) &&
    keys.every((key) => writesAlike((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
  );
}

/** The keys `record` holds a defined value at, sorted. */
function statedKeys(record: object): string[] {
  return Object.entries(record)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
    .sort();
}
