/**
 * The strict encoders a byte request target is built with: every UTF-8 byte outside the unreserved set as `%XX` with
 * upper-case hex, which is SigV4's UriEncode alphabet, so each encoded segment, name or value is in its canonical form
 * as it stands.
 *
 * An engine-neutral copy of `rfc3986Encode` and `rfc3986Path` in Studio's core (src/lib/db/http/endpoint.ts at
 * d839b9ab4), which the legacy S3 provider imported; the package imports nothing of Studio's core, and the SDK's byte
 * transport checks a target's grammar but writes none. The copy raises the package's own `DatabaseConfigError`.
 */
import { DatabaseConfigError } from "./kinds";

const INVALID_TEXT = "Invalid text: expected well-formed Unicode, so it cannot be percent-encoded";

/**
 * Every UTF-8 byte outside A-Z a-z 0-9 - . _ ~ as %XX with upper-case hex; text with a lone surrogate is refused.
 *
 * It does not make every target valid: an empty first path segment gives "//x" and an empty query name gives "=v",
 * which the byte transport's own check of the target refuses. encodeURIComponent already writes upper-case hex and
 * leaves only `!'()*` outside that alphabet unescaped, and it throws URIError on a lone surrogate.
 */
export function rfc3986Encode(text: string): string {
  let encoded: string;
  try {
    encoded = encodeURIComponent(text);
  } catch {
    throw new DatabaseConfigError(INVALID_TEXT);
  }
  return encoded.replace(/[!'()*]/g, (mark) => `%${mark.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** "/" + each segment rfc3986Encode-d, joined by "/"; empty, "." and ".." segments are kept as given. */
export function rfc3986Path(segments: readonly string[]): string {
  return `/${segments.map(rfc3986Encode).join("/")}`;
}
