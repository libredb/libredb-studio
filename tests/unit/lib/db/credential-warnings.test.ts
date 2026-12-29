import { describe, test, expect, spyOn } from "bun:test";
import {
  type CredentialWarning,
  credentialWarningFor,
  publishedDefaultPairWarningIn,
  readOnlySeedRefusalIn,
} from "@/lib/db/credential-warnings";
import {
  SYNTHETIC_JWT,
  SYNTHETIC_NO_SECRET,
  SYNTHETIC_PAIR,
  SYNTHETIC_PASSWORD,
} from "../../../helpers/synthetic-credential-warnings";

const OTHER_PASSWORD = ["Other", "1"].join("");

const PAIR_SENTENCE = `Credential warning: ${SYNTHETIC_PAIR.message}`;
const JWT_SENTENCE = `Credential warning: ${SYNTHETIC_JWT.message}`;
const NO_SECRET_SENTENCE = `Credential warning: ${SYNTHETIC_NO_SECRET.message}`;

const EXP = 4102444800;
const b64url = (claims: unknown): string => Buffer.from(JSON.stringify(claims)).toString("base64url");
const jwt = (claims: unknown): string => `e30.${b64url(claims)}.sig`;
/** Manage access and no `exp`, with a payload whose base64url holds both "-" and "_" and needs padding. */
const MANAGE_NO_EXP_URL_SAFE = "e30.eyJhY2Nlc3MiOiJtIiwic3ViIjoieHg_Pz8_Pz4-In0.sig";

type Credential = { user?: string; password?: string };

/**
 * A declared pair whose password is empty: a server user with no password, which such a server then accepts with any
 * password or none, so a credential naming that user with no password warns before Test Connection.
 */
describe("credentialWarningFor: a declared pair with an empty password", () => {
  const EMPTY_PAIR: CredentialWarning = {
    kind: "pair",
    user: "root",
    password: "",
    message: "Signing in as root with no password signs in as the server's administrator.",
  };
  const ROOT_SENTENCE = `Credential warning: ${EMPTY_PAIR.message}`;

  test("the user with no password, or an empty one, warns with the framed sentence", () => {
    expect(credentialWarningFor([EMPTY_PAIR], { user: "root" })).toBe(ROOT_SENTENCE);
    expect(credentialWarningFor([EMPTY_PAIR], { user: "root", password: "" })).toBe(ROOT_SENTENCE);
  });

  test("the user with a password, or another user with none, does not warn", () => {
    expect(credentialWarningFor([EMPTY_PAIR], { user: "root", password: "x" })).toBeUndefined();
    expect(credentialWarningFor([EMPTY_PAIR], { user: "reader" })).toBeUndefined();
    expect(credentialWarningFor([EMPTY_PAIR], {})).toBeUndefined();
  });
});

describe("credentialWarningFor: a declared pair", () => {
  const CASES: [string, Credential, string | undefined][] = [
    ["the declared pair", { user: "root", password: SYNTHETIC_PASSWORD }, PAIR_SENTENCE],
    ["the declared user with another password", { user: "root", password: "Other1" }, undefined],
    ["another user with the declared password", { user: "alice", password: SYNTHETIC_PASSWORD }, undefined],
    [
      "an empty user with user:password as the password",
      { user: "", password: `root:${SYNTHETIC_PASSWORD}` },
      PAIR_SENTENCE,
    ],
    ["no user with user:password as the password", { password: `root:${SYNTHETIC_PASSWORD}` }, PAIR_SENTENCE],
    ["user:password split at the first colon only", { user: "", password: `root:${SYNTHETIC_PASSWORD}:x` }, undefined],
    ["a named user keeps a colon in its password", { user: "root", password: `root:${SYNTHETIC_PASSWORD}` }, undefined],
    ["nothing typed", {}, undefined],
  ];
  test.each(CASES)("%s", (_label, credential, expected) => {
    expect(credentialWarningFor([SYNTHETIC_PAIR], credential)).toBe(expected);
  });

  test("an engine that declares nothing never warns", () => {
    expect(credentialWarningFor([], { user: "root", password: SYNTHETIC_PASSWORD })).toBeUndefined();
  });
});

/** The eleven cases: the ten of the pre-spec check (R46) and a url-safe payload with no padding. */
describe("credentialWarningFor: a declared jwt entry", () => {
  const CASES: [string, string, boolean][] = [
    ["global manage access with an expiry", jwt({ access: "m", exp: EXP }), true],
    ["no access claim", jwt({ exp: EXP }), true],
    ["read access with an expiry", jwt({ access: "r", exp: EXP }), false],
    [
      "a collection-scoped access list with an expiry",
      jwt({ access: [{ collection: "c", access: "r" }], exp: EXP }),
      false,
    ],
    ["no expiry", jwt({ access: "r" }), true],
    ["an opaque key", "opaque-api-key", false],
    ["a malformed three-part string", "a.b.c", false],
    ["an empty string", "", false],
    ["a non-numeric exp", jwt({ access: "r", exp: "4102444800" }), true],
    [
      "extra claims beside read access and an expiry",
      jwt({ access: "r", exp: EXP, sub: "svc", iss: "i", aud: "a" }),
      false,
    ],
    ["manage access, no expiry, a url-safe payload with no padding", MANAGE_NO_EXP_URL_SAFE, true],
  ];
  test.each(CASES)("%s", (_label, password, warns) => {
    const fetchSpy = spyOn(globalThis, "fetch");
    try {
      expect(credentialWarningFor([SYNTHETIC_JWT], { password })).toBe(warns ? JWT_SENTENCE : undefined);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("the url-safe case carries - and _ and no padding, so it exercises the mapping", () => {
    const payload = MANAGE_NO_EXP_URL_SAFE.split(".")[1];
    expect(payload).toContain("-");
    expect(payload).toContain("_");
    expect(payload).not.toContain("=");
    expect(payload.length % 4).not.toBe(0);
  });

  test("the sentence names no claim value", () => {
    const warning = credentialWarningFor([SYNTHETIC_JWT], { password: jwt({ access: "m", sub: "svc-account-7" }) });
    expect(warning).toBe(JWT_SENTENCE);
    expect(warning).not.toContain("svc-account-7");
  });

  test.each([jwt(1), jwt(null), jwt([1]), jwt("text")])(
    "a payload that is not a JSON object gives no warning: %s",
    (password) => {
      expect(credentialWarningFor([SYNTHETIC_JWT], { password })).toBeUndefined();
    },
  );

  // The probe of `engines[].connection.credentialWarnings[].access` in the stamped members of the contract ratchet (libredb/libredb-studio-plugins#21 item 2): its
  // none, an empty list, withholds the caution, so a member left out would read as the looser value.
  test("a jwt entry warns of an access it names that the token holds, and an entry naming no access warns of none", () => {
    const naming: CredentialWarning = {
      kind: "jwt",
      noExp: true,
      access: ["m", "absent"],
      message: SYNTHETIC_JWT.message,
    };
    const namingNone: CredentialWarning = { kind: "jwt", noExp: true, access: [], message: SYNTHETIC_JWT.message };
    const manage = jwt({ access: "m", exp: EXP });
    const noClaim = jwt({ exp: EXP });
    expect(credentialWarningFor([naming], { password: manage })).toBe(JWT_SENTENCE);
    expect(credentialWarningFor([naming], { password: noClaim })).toBe(JWT_SENTENCE);
    expect(credentialWarningFor([namingNone], { password: manage })).toBeUndefined();
    expect(credentialWarningFor([namingNone], { password: noClaim })).toBeUndefined();
  });

  test("warnings with no pair entry do not read user:password", () => {
    expect(credentialWarningFor([SYNTHETIC_JWT], { user: "", password: `root:${SYNTHETIC_PASSWORD}` })).toBeUndefined();
  });
});

describe("credentialWarningFor: a no-secret entry", () => {
  test("never warns in the dialog, whatever is typed", () => {
    expect(credentialWarningFor([SYNTHETIC_NO_SECRET], {})).toBeUndefined();
    expect(credentialWarningFor([SYNTHETIC_NO_SECRET], { password: "" })).toBeUndefined();
    expect(credentialWarningFor([SYNTHETIC_NO_SECRET], { password: "x" })).toBeUndefined();
  });
});

describe("readOnlySeedRefusalIn", () => {
  test("refuses the declared pair with the dialog's own sentence", () => {
    const credential = { user: "root", password: SYNTHETIC_PASSWORD };
    expect(readOnlySeedRefusalIn([SYNTHETIC_PAIR], credential)).toBe(PAIR_SENTENCE);
    expect(readOnlySeedRefusalIn([SYNTHETIC_PAIR], credential)).toBe(
      credentialWarningFor([SYNTHETIC_PAIR], credential),
    );
  });

  test("refuses the pair written as user:password with an empty user", () => {
    expect(readOnlySeedRefusalIn([SYNTHETIC_PAIR], { user: "", password: `root:${SYNTHETIC_PASSWORD}` })).toBe(
      PAIR_SENTENCE,
    );
  });

  test("accepts the declared user with another password", () => {
    expect(readOnlySeedRefusalIn([SYNTHETIC_PAIR], { user: "root", password: OTHER_PASSWORD })).toBeUndefined();
  });

  test("refuses no password, and an empty one, where the entries declare no-secret", () => {
    const entries: readonly CredentialWarning[] = [SYNTHETIC_PAIR, SYNTHETIC_NO_SECRET];
    expect(readOnlySeedRefusalIn(entries, { user: "reader" })).toBe(NO_SECRET_SENTENCE);
    expect(readOnlySeedRefusalIn(entries, { user: "reader", password: "" })).toBe(NO_SECRET_SENTENCE);
    expect(readOnlySeedRefusalIn(entries, { user: "reader", password: "x" })).toBeUndefined();
  });

  test("accepts no password where the entries declare no no-secret entry", () => {
    expect(readOnlySeedRefusalIn([SYNTHETIC_PAIR], {})).toBeUndefined();
  });

  test("a jwt entry refuses nothing", () => {
    expect(readOnlySeedRefusalIn([SYNTHETIC_JWT], { password: jwt({ access: "m" }) })).toBeUndefined();
  });

  test("no entry refuses nothing", () => {
    expect(readOnlySeedRefusalIn([], {})).toBeUndefined();
  });
});

/** The pair-only reader the seed schema holds an agent credential to: a published default, never a token caution. */
describe("publishedDefaultPairWarningIn", () => {
  test("answers the declared pair with the dialog's own sentence", () => {
    const credential = { user: "root", password: SYNTHETIC_PASSWORD };
    expect(publishedDefaultPairWarningIn([SYNTHETIC_PAIR], credential)).toBe(PAIR_SENTENCE);
    expect(publishedDefaultPairWarningIn([SYNTHETIC_PAIR], { user: "root", password: OTHER_PASSWORD })).toBeUndefined();
  });

  test("answers nothing for a jwt or no-secret entry, which are cautions and not a published default", () => {
    const entries: readonly CredentialWarning[] = [SYNTHETIC_JWT, SYNTHETIC_NO_SECRET];
    expect(publishedDefaultPairWarningIn(entries, { password: jwt({ access: "m" }) })).toBeUndefined();
    expect(publishedDefaultPairWarningIn(entries, {})).toBeUndefined();
  });
});
