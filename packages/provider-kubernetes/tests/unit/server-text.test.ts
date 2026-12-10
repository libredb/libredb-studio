/**
 * The token never reaches a sentence through a server's text: `secretForms` lists the token's forms once at open, the
 * token itself, its base64 at each byte offset, its URL encoding and each segment of a JWT-shaped token, and
 * `serverText` withholds whole any server text that holds one of them, as written, through JSON string escapes or
 * with control characters between its characters, while every other text passes unchanged.
 */
import { describe, expect, test } from "bun:test";
import { secretForms, serverText } from "../../src/server-text";
import { jwt } from "../helpers/connection";

const WITHHELD = "(the server's text was withheld because it contained the configured credential)";
const FORMS = secretForms([jwt]);

describe("the token's forms", () => {
  test("hold the token, its base64, its URL encoding and each segment of its JWT shape, and none for no token", () => {
    expect(FORMS).toContain(jwt);
    expect(FORMS).toContain(Buffer.from(jwt, "utf8").toString("base64").replace(/=+$/, ""));
    for (const segment of jwt.split(".")) expect(FORMS).toContain(segment);
    expect(secretForms([])).toEqual([]);
    expect(secretForms([""])).toEqual([]);
  });

  test("a server text holding any form is withheld whole, and any other text passes unchanged", () => {
    const [, claims] = jwt.split(".") as [string, string];
    for (const text of [
      `Unauthorized: token ${jwt} is expired`,
      `{"message":"bad claims ${claims}"}`,
      `Basic ${Buffer.from(`user:${jwt}`, "utf8").toString("base64")}`,
      JSON.stringify(JSON.stringify({ token: jwt })),
      [...jwt].join("\u0001"),
    ])
      expect(serverText(text, FORMS)).toBe(WITHHELD);
    const plain = 'forbidden: User "system:anonymous" cannot list resource "pods"';
    expect(serverText(plain, FORMS)).toBe(plain);
    expect(serverText(plain, [])).toBe(plain);
  });
});
