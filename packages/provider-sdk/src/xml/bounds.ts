/**
 * The bounds the XML reader works inside: six numbers, every one the caller's, passed on every call.
 * The SDK holds no default and no recommended value, since how deep, how many and how long a document may be is a fact
 * of the service that answers it, which only the provider knows.
 */
export interface XmlBounds {
  /** Deepest element nesting; the root is at depth 1. Checked as an element opens, after `maxElements`. */
  readonly maxDepth: number;
  /** Elements in one document, counted as each opens. */
  readonly maxElements: number;
  /** Attributes on one element, `xmlns` and `xmlns:` declarations included. */
  readonly maxAttributes: number;
  /** Characters in one name: an element name, an attribute name or an end tag name, a prefix included. */
  readonly maxNameLength: number;
  /**
   * UTF-16 code units of one element's own character data, after entities resolve, CDATA sections included and summed
   * across its children. Only text the reader holds is counted: the text of an element a walk passes is neither held
   * nor counted.
   */
  readonly maxTextLength: number;
  /** UTF-16 code units of one attribute value as written, before entities resolve. */
  readonly maxAttributeLength: number;
}

/**
 * The caller's bounds, each member read once, in the order of `XmlBounds`, into a frozen copy the reader then works
 * with, so a getter or a proxy is asked once and cannot answer differently later.
 * An error the caller's record throws while it is read leaves as itself.
 *
 * @throws {TypeError} When `bounds` is not an object, or a member is not a non-negative safe integer: missing, NaN,
 * infinite, fractional, negative, past `Number.MAX_SAFE_INTEGER` or not a number. The message names the member and
 * never the value, since a caller's value is not the reader's to repeat.
 */
export function checkedBounds(bounds: XmlBounds): XmlBounds {
  if (typeof bounds !== "object" || bounds === null) {
    throw new TypeError("The XML bounds are not an object of six non-negative safe integers.");
  }
  const read = (member: keyof XmlBounds): number => {
    const value: unknown = bounds[member];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`The XML bound ${member} is not a non-negative safe integer.`);
    }
    return value;
  };
  // An object literal's members are evaluated in source order, which is the order of `XmlBounds`.
  return Object.freeze({
    maxDepth: read("maxDepth"),
    maxElements: read("maxElements"),
    maxAttributes: read("maxAttributes"),
    maxNameLength: read("maxNameLength"),
    maxTextLength: read("maxTextLength"),
    maxAttributeLength: read("maxAttributeLength"),
  });
}
