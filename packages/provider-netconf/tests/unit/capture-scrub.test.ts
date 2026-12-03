/**
 * The integration replay's capture (tests/fixtures/session.json, a byte copy of Studio's tests/fixtures/netconf/session.json
 * at the base of the port, afbd39ad6) records what the device sent, and a `<get-config>` of `running` on the fixture
 * answers the read-only account's own password hash. A capture records no credential value: the recorder overwrote
 * every credential element's text before it wrote, keeping each chunk's length. The recorder and its own titles stay
 * with Studio's live scripts until the switch moves them under the package.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

const SESSION = path.resolve(import.meta.dir, "../fixtures/session.json");
const CREDENTIAL_TEXT = /<(hashed-password|cleartext-password|cleartext-private-key|cleartext-symmetric-key)>([^<]*)</g;

describe("the NETCONF evidence capture's credential scrub", () => {
  test("the committed capture carries no credential value", () => {
    const capture = JSON.parse(readFileSync(SESSION, "utf8")) as {
      hello: string[];
      exchanges: { chunks: string[] }[];
    };
    const bodies = [capture.hello.join(""), ...capture.exchanges.map((exchange) => exchange.chunks.join(""))];
    let credentials = 0;
    for (const body of bodies) {
      for (const match of body.matchAll(CREDENTIAL_TEXT)) {
        credentials += 1;
        expect(match[2]).toMatch(/^x*$/);
      }
    }
    // The capture holds the elements the scrub overwrote, so the check is asserting something.
    expect(credentials).toBeGreaterThan(0);
  });
});
