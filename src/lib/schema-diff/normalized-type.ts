/**
 * A column type as two readings are compared by it: lower-cased outside its quoted values, so `ENUM('open')` equals
 * `enum('open')` and differs from `enum('OPEN')`. For comparison only; a migration writes the type as it was read.
 */
export function normalizedType(type: string): string {
  // A backslash escapes the next character; a doubled quote joins two adjacent quoted spans.
  return type.replace(
    /'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|([^'"]+)/g,
    (part, unquoted: string | undefined) => (unquoted === undefined ? part : unquoted.toLowerCase()),
  );
}
