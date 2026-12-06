import { describe, test, expect, afterEach, spyOn } from "bun:test";
import {
  CREDENTIAL_WARNINGS,
  type CredentialWarning,
  credentialWarningFor,
  publishedDefaultPairWarning,
  readOnlySeedRefusal,
} from "@/lib/db/credential-warnings";
import {
  declareCredentialWarnings,
  SYNTHETIC_JWT,
  SYNTHETIC_NO_SECRET,
  SYNTHETIC_PAIR,
  SYNTHETIC_PASSWORD,
} from "../../../helpers/synthetic-credential-warnings";
import type { DatabaseType } from "@/lib/types";
import { censusOf } from "../../../helpers/engine-census";
import { legacyEngineIds, shippedEngineIds } from "../../../helpers/shipped-engines";

const OTHER_PASSWORD = ["Other", "1"].join("");

/** Engine `type`'s row of the shared record, or none: the warnings its catalog entry holds for a bundled engine. */
const warningsOf = (type: DatabaseType): readonly CredentialWarning[] => CREDENTIAL_WARNINGS[type] ?? [];

/**
 * The type the synthetic pair and no-secret cases declare on, read at run time: the first shipped type, of either layout,
 * that declares no credential warning of its own in the shared record (which no legacy engine fills since the last one
 * moved into its package). `readOnlySeedRefusal` reads the type's declared warnings and no write reach, so any
 * such type holds the rule.
 */
const SYNTHETIC_TYPE: DatabaseType = (() => {
  const type = shippedEngineIds().find((candidate) => warningsOf(candidate as DatabaseType).length === 0);
  if (type === undefined) throw new Error("no shipped type declares no credential warning");
  return type as DatabaseType;
})();

const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

const PAIR_SENTENCE = `Credential warning: ${SYNTHETIC_PAIR.message}`;
const JWT_SENTENCE = `Credential warning: ${SYNTHETIC_JWT.message}`;
const NO_SECRET_SENTENCE = `Credential warning: ${SYNTHETIC_NO_SECRET.message}`;

const EXP = 4102444800;
const b64url = (claims: unknown): string => Buffer.from(JSON.stringify(claims)).toString("base64url");
const jwt = (claims: unknown): string => `e30.${b64url(claims)}.sig`;
/** Manage access and no `exp`, with a payload whose base64url holds both "-" and "_" and needs padding. */
const MANAGE_NO_EXP_URL_SAFE = "e30.eyJhY2Nlc3MiOiJtIiwic3ViIjoieHg_Pz8_Pz4-In0.sig";

type Credential = { user?: string; password?: string };

describe("CREDENTIAL_WARNINGS", () => {
  test("the shipped types that declare credential warnings are the ones whose census states their kinds, each with those kinds (vector-family spec 3.12, InfluxDB spec E12, SB3-1.5)", () => {
    // Since every engine that declared one moved into its provider package, no legacy census states a kind and the
    // table is empty; a legacy engine that declared a warning without its census stating it would fail here.
    const stated = legacyEngineIds().flatMap((id) => {
      const kinds = censusOf(id).credentialWarningKinds;
      return kinds === null ? [] : [[id, kinds] as const];
    });
    expect(Object.keys(CREDENTIAL_WARNINGS).sort()).toEqual(stated.map(([id]) => id).sort());
    for (const [id, kinds] of stated) {
      expect(
        warningsOf(id as DatabaseType).map((entry) => entry.kind),
        id,
      ).toEqual([...kinds]);
    }
  });
});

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

describe("readOnlySeedRefusal", () => {
  test("refuses the declared pair with the dialog's own sentence", () => {
    restores.push(declareCredentialWarnings(SYNTHETIC_TYPE, [SYNTHETIC_PAIR]));
    const credential = { user: "root", password: SYNTHETIC_PASSWORD };
    expect(readOnlySeedRefusal(SYNTHETIC_TYPE, credential)).toBe(PAIR_SENTENCE);
    expect(readOnlySeedRefusal(SYNTHETIC_TYPE, credential)).toBe(
      credentialWarningFor(warningsOf(SYNTHETIC_TYPE), credential),
    );
  });

  test("refuses the pair written as user:password with an empty user", () => {
    restores.push(declareCredentialWarnings(SYNTHETIC_TYPE, [SYNTHETIC_PAIR]));
    expect(readOnlySeedRefusal(SYNTHETIC_TYPE, { user: "", password: `root:${SYNTHETIC_PASSWORD}` })).toBe(
      PAIR_SENTENCE,
    );
  });

  test("accepts the declared user with another password", () => {
    restores.push(declareCredentialWarnings(SYNTHETIC_TYPE, [SYNTHETIC_PAIR]));
    expect(readOnlySeedRefusal(SYNTHETIC_TYPE, { user: "root", password: "Other1" })).toBeUndefined();
  });

  test("refuses no password, and an empty one, where the type declares no-secret", () => {
    restores.push(declareCredentialWarnings(SYNTHETIC_TYPE, [SYNTHETIC_PAIR, SYNTHETIC_NO_SECRET]));
    expect(readOnlySeedRefusal(SYNTHETIC_TYPE, { user: "reader" })).toBe(NO_SECRET_SENTENCE);
    expect(readOnlySeedRefusal(SYNTHETIC_TYPE, { user: "reader", password: "" })).toBe(NO_SECRET_SENTENCE);
    expect(readOnlySeedRefusal(SYNTHETIC_TYPE, { user: "reader", password: "x" })).toBeUndefined();
  });

  test("accepts no password where the type declares no no-secret entry", () => {
    restores.push(declareCredentialWarnings(SYNTHETIC_TYPE, [SYNTHETIC_PAIR]));
    expect(readOnlySeedRefusal(SYNTHETIC_TYPE, {})).toBeUndefined();
  });

  test("a jwt entry refuses nothing", () => {
    restores.push(declareCredentialWarnings("druid", [SYNTHETIC_JWT]));
    expect(readOnlySeedRefusal("druid", { password: jwt({ access: "m" }) })).toBeUndefined();
  });

  test("a type that declares nothing refuses nothing", () => {
    expect(readOnlySeedRefusal("postgres", {})).toBeUndefined();
  });
});

/** The pair-only reader the seed schema holds an agent credential to: a published default, never a token caution. */
describe("publishedDefaultPairWarning", () => {
  test("answers the declared pair with the dialog's own sentence", () => {
    restores.push(declareCredentialWarnings(SYNTHETIC_TYPE, [SYNTHETIC_PAIR]));
    const credential = { user: "root", password: SYNTHETIC_PASSWORD };
    expect(publishedDefaultPairWarning(SYNTHETIC_TYPE, credential)).toBe(PAIR_SENTENCE);
    expect(publishedDefaultPairWarning(SYNTHETIC_TYPE, { user: "root", password: OTHER_PASSWORD })).toBeUndefined();
  });

  test("answers nothing for a jwt or no-secret entry, which are cautions and not a published default", () => {
    restores.push(declareCredentialWarnings("druid", [SYNTHETIC_JWT, SYNTHETIC_NO_SECRET]));
    expect(publishedDefaultPairWarning("druid", { password: jwt({ access: "m" }) })).toBeUndefined();
    expect(publishedDefaultPairWarning("druid", {})).toBeUndefined();
  });
});
