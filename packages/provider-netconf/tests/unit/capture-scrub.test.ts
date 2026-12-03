/**
 * The integration replay's capture (tests/fixtures/session.json, a byte copy of Studio's tests/fixtures/netconf/session.json
 * at the base of the port, afbd39ad6) records what the device sent, and a `<get-config>` of `running` on the fixture
 * answers the read-only account's own password hash. A capture records no credential value: the recorder overwrote
 * every credential element's text before it wrote, keeping each chunk's length, because the chunked framing counts the
 * bytes it carries. The recorder's scrub is tests/live/capture-scrub.ts, which tests/live/netconf-evidence.ts calls
 * before it writes.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { scrubCredentialValues } from "../live/capture-scrub";

const SESSION = path.resolve(import.meta.dir, "../fixtures/session.json");
const CREDENTIAL_TEXT = /<(hashed-password|cleartext-password|cleartext-private-key|cleartext-symmetric-key)>([^<]*)</g;

describe("the NETCONF evidence capture's credential scrub", () => {
  test("overwrites a credential element's text with as many characters, across a chunk boundary", () => {
    const chunks = ["<user><password><hashed-password>$6$sa", "lt$abcdef</hashed-password></password>"];
    const scrubbed = scrubCredentialValues(chunks);
    expect(scrubbed.map((chunk) => chunk.length)).toEqual(chunks.map((chunk) => chunk.length));
    expect(scrubbed.join("")).toBe(
      `<user><password><hashed-password>${"x".repeat("$6$salt$abcdef".length)}</hashed-password></password>`,
    );
  });

  test("leaves every other element's text alone", () => {
    const chunks = ["<name>ge-0/0/1</name><description>uplink</description>"];
    expect(scrubCredentialValues(chunks)).toEqual(chunks);
  });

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
