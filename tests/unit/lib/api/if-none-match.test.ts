/**
 * The If-None-Match reader (src/lib/api/if-none-match.ts): whether a request's If-None-Match header matches a response's
 * entity tag, by RFC 9110's weak comparison, which section 13.1.2 requires for If-None-Match.
 */
import { describe, expect, test } from "bun:test";
import { ifNoneMatchMatches } from "@/lib/api/if-none-match";

const ETAG = '"0a1b2c"';

describe("ifNoneMatchMatches", () => {
  test("an If-None-Match value matches by the weak comparison, star matches, and anything else matches nothing", () => {
    // The tag itself, its weak form, and a list holding either among others match.
    expect(ifNoneMatchMatches(ETAG, ETAG)).toBe(true);
    expect(ifNoneMatchMatches(`W/${ETAG}`, ETAG)).toBe(true);
    expect(ifNoneMatchMatches(ETAG, `W/${ETAG}`)).toBe(true);
    expect(ifNoneMatchMatches(`"ffff", ${ETAG}`, ETAG)).toBe(true);
    expect(ifNoneMatchMatches(`"ffff",W/${ETAG} , "eeee"`, ETAG)).toBe(true);
    // Star matches any current representation.
    expect(ifNoneMatchMatches("*", ETAG)).toBe(true);
    expect(ifNoneMatchMatches(" * ", ETAG)).toBe(true);
    // Another tag, an unquoted value, a tag differing only in case, a list of other tags and an empty list match nothing.
    expect(ifNoneMatchMatches('"ffff"', ETAG)).toBe(false);
    expect(ifNoneMatchMatches("0a1b2c", ETAG)).toBe(false);
    expect(ifNoneMatchMatches('"0A1B2C"', ETAG)).toBe(false);
    expect(ifNoneMatchMatches('"ffff", "eeee"', ETAG)).toBe(false);
    expect(ifNoneMatchMatches(" , ", ETAG)).toBe(false);
    // A star inside a list is no entity tag, and a weak prefix with no quoted tag after it is none either.
    expect(ifNoneMatchMatches(`*, "ffff"`, ETAG)).toBe(false);
    expect(ifNoneMatchMatches("W/0a1b2c", ETAG)).toBe(false);
    // Two tags parted by a space rather than a comma are one element, and no entity tag, though it holds the tag.
    expect(ifNoneMatchMatches(`${ETAG} "ffff"`, ETAG)).toBe(false);
    // No header and an empty one match nothing.
    expect(ifNoneMatchMatches(null, ETAG)).toBe(false);
    expect(ifNoneMatchMatches("", ETAG)).toBe(false);
  });

  test("an entity tag the caller passes that is not one is a host defect, refused by name", () => {
    for (const etag of ["0a1b2c", '"0a"1b2c"', "*"]) {
      expect(() => ifNoneMatchMatches("*", etag)).toThrow(
        `The entity tag ${JSON.stringify(etag)} a response carries is not an entity tag (RFC 9110 section 8.8.3): a host defect.`,
      );
    }
  });
});
