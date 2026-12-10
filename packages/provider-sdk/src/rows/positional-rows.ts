/**
 * Key each row a driver read positionally by the result's column names, one value per name, in order.
 *
 * `fields` are the names `uniqueFieldNames` gave the declared columns, so a repeated or unnamed column lands under a
 * name of its own instead of overwriting another column's value, which is what reading the rows keyed by the declared
 * names did.
 *
 * `Object.fromEntries` rather than assignment into a literal, because a column name is arbitrary SQL output and
 * `row["__proto__"] = v` replaces the prototype instead of adding a key.
 *
 * A row whose value count is not the column count is refused: padding or cutting it would show a value under another
 * column's name, and nothing downstream could tell. The refusal is the caller's own error: `refusal` builds it from the
 * sentence that names the row and both counts, so a provider package raises its own error kind (for example
 * `providerError("query", { message })`) and Studio its own error class, under one rule.
 *
 * It names no engine.
 *
 * @throws The error `refusal` answers, for the first row whose value count is not the column count.
 */
export function keyRowsByPosition(
  fields: readonly string[],
  valueRows: readonly (readonly unknown[])[],
  refusal: (message: string) => Error,
): Record<string, unknown>[] {
  return valueRows.map((values, index) => {
    if (values.length !== fields.length) {
      throw refusal(`Row ${index + 1} carries ${values.length} values for ${fields.length} result columns`);
    }
    return Object.fromEntries(fields.map((field, position) => [field, values[position]]));
  });
}
