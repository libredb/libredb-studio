/**
 * The If-None-Match reader of a route that answers a strong entity tag (RFC 9110 sections 8.8.3 and 13.1.2), such as
 * `GET /api/engines`: whether a request's header matches the representation the route would send, so it answers 304
 * with no body.
 *
 * The header is `*` or a comma-separated list of entity tags, each `"opaque"` or its weak form `W/"opaque"`, the
 * opaque tag any visible character but a double quote. If-None-Match compares by the weak comparison (section 13.1.2):
 * two tags match when their opaque tags are equal, a `W/` on either side ignored. An element that is not an entity tag
 * matches nothing, so a malformed header answers the whole representation. The list is split on every comma, so a
 * comma inside an opaque tag splits that tag, which is harmless for Studio's tags since they are hex. Pure: it imports
 * nothing.
 */

/** An entity tag, `W/` optional, its opaque tag captured: a quoted run of visible characters other than `"`. */
const ENTITY_TAG = /^(?:W\/)?("[\x21\x23-\x7e\x80-\xff]*")$/;

/** The opaque tag of `value`, quotes included, or null for a value that is not an entity tag. */
function opaqueTag(value: string): string | null {
  return ENTITY_TAG.exec(value)?.[1] ?? null;
}

/**
 * Whether `header`, an If-None-Match value or null when the request sent none, matches `etag`, the entity tag of the
 * representation the route would send.
 *
 * @throws {Error} A host defect: when `etag` is not an entity tag.
 */
export function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  const opaque = opaqueTag(etag);
  if (opaque === null) {
    throw new Error(
      `The entity tag ${JSON.stringify(etag)} a response carries is not an entity tag (RFC 9110 section 8.8.3): a host defect.`,
    );
  }
  if (header === null) return false;
  if (header.trim() === "*") return true;
  return header.split(",").some((element) => opaqueTag(element.trim()) === opaque);
}
