/**
 * Percent-decode a component, keeping it verbatim when it is not a valid escape
 * sequence. A container name of some engines may legally contain a literal "%".
 */
export function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
