import { describe, expect, test } from "bun:test";
import { principalSubject, sessionPrincipal } from "@/lib/session-principal";

const ISSUER = "https://idp.example.test/realms/libredb";

describe("control 1.14: sessionPrincipal", () => {
  test("a session without a provider subject is its username, unchanged", () => {
    expect(sessionPrincipal({ username: "ada@example.test" })).toBe("ada@example.test");
  });

  test("a session with a provider subject is that subject at its issuer, whatever its username", () => {
    const first = sessionPrincipal({ username: "chef", idpSubject: "s-1", idpIssuer: ISSUER });
    expect(first).toBe('["s-1","https://idp.example.test/realms/libredb"]');
    expect(sessionPrincipal({ username: "renamed", idpSubject: "s-1", idpIssuer: ISSUER })).toBe(first);
    expect(sessionPrincipal({ username: "chef", idpSubject: "s-2", idpIssuer: ISSUER })).not.toBe(first);
  });

  test("one subject at two issuers is two people, and an issuer spelled with a trailing slash is the same one", () => {
    const here = sessionPrincipal({ username: "chef", idpSubject: "s-1", idpIssuer: ISSUER });
    const elsewhere = { username: "chef", idpSubject: "s-1", idpIssuer: "https://other.example.test" };
    expect(sessionPrincipal(elsewhere)).not.toBe(here);
    expect(sessionPrincipal({ username: "chef", idpSubject: "s-1", idpIssuer: `${ISSUER}/` })).toBe(here);
  });

  test("a subject without an issuer that can be read is refused, never keyed by the username", () => {
    const message = "The session carries an identity provider subject without a valid issuer";
    expect(() => sessionPrincipal({ username: "chef", idpSubject: "s-1" })).toThrow(message);
    expect(() => sessionPrincipal({ username: "chef", idpSubject: "s-1", idpIssuer: "not a url" })).toThrow(message);
  });
});

describe("principalSubject", () => {
  test.each([
    ["https://idp.example", "https://idp.example"],
    ["https://IDP.example:443/", "https://idp.example"],
    ["https://idp.example/realms/a/", "https://idp.example/realms/a"],
  ])("a subject principal reads back its subject and its comparable issuer (%s)", (issuer, comparable) => {
    const session = { username: "ada@example.com", idpSubject: "sub-1", idpIssuer: issuer };
    const read = principalSubject(sessionPrincipal(session));
    expect(read).toEqual({ idpSubject: "sub-1", idpIssuer: comparable });
    expect(sessionPrincipal({ username: session.username, ...read })).toBe(sessionPrincipal(session));
  });

  test.each([
    "ada",
    '["a"]',
    '["a","not a url"]',
    '["","https://idp.example"]',
    '["a","https://idp.example/"]',
    '{"a":1}',
  ])("%p is not a subject principal", (text) => expect(principalSubject(text)).toBeNull());
});
