/**
 * The key a session's server storage rows are filed under (docs/STORAGE.md, docs/GOVERNANCE.md).
 *
 * In local mode it is the session's username. In oidc and openshift mode and under governance it is `sub:` and the
 * identity provider's subject, the key a control plane writes grants under, so a user whose email changes keeps their
 * storage and no one else is ever filed under it.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { runActorIdentity, runActorOf } from "@/lib/agent/run-actor";
import type { UserPayload } from "@/lib/auth";
import { ownConnectionsOwnerKey, ownerRuleMissing, storageOwnerKey } from "@/lib/storage/owner-key";
import { StorageOwnerRefused } from "@/lib/storage/owner-refusal";

const ISSUER = "https://idp.example/realms/libredb";
const SUBJECT_MISSING = "is keyed by the identity provider's subject, and this session carries none";

const KEYS = ["GOVERNANCE_SOURCE", "NEXT_PUBLIC_AUTH_PROVIDER", "OIDC_ISSUER", "STORAGE_PROVIDER"] as const;
let saved: (string | undefined)[];

beforeEach(() => {
  saved = KEYS.map((key) => process.env[key]);
  for (const key of KEYS) delete process.env[key];
});

afterEach(() => {
  KEYS.forEach((key, index) => {
    const value = saved[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
});

/** A session the OIDC callback mints: the username for display, the provider's subject and issuer for identity. */
function oidcSession(overrides: Partial<UserPayload> = {}): UserPayload {
  return { role: "user", username: "alice@example.com", idpSubject: "kc-user-1", idpIssuer: ISSUER, ...overrides };
}

describe("storageOwnerKey", () => {
  test("in local mode the key is the session's username, also for a session that carries an IdP subject", () => {
    expect(storageOwnerKey({ role: "admin", username: "admin@libredb.org" })).toBe("admin@libredb.org");
    expect(storageOwnerKey(oidcSession())).toBe("alice@example.com");
    // An empty GOVERNANCE_SOURCE leaves governance off, as an unset one does.
    process.env.GOVERNANCE_SOURCE = "";
    expect(storageOwnerKey(oidcSession())).toBe("alice@example.com");
  });

  test("a username that starts with sub: is refused for server storage", () => {
    // The other modes file a user's rows under sub: and the subject, so a username of that shape could later read or
    // overwrite the rows of the user whose subject it names.
    expect(() => storageOwnerKey({ role: "user", username: "sub:kc-user-1" })).toThrow(
      'A username that starts with "sub:" cannot use server storage',
    );
    expect(() => storageOwnerKey(oidcSession({ username: "sub:" }))).toThrow(
      'A username that starts with "sub:" cannot use server storage',
    );
    // Only the exact prefix is refused.
    expect(storageOwnerKey({ role: "user", username: "Sub:alice" })).toBe("Sub:alice");
    expect(storageOwnerKey({ role: "user", username: "subscriber" })).toBe("subscriber");
  });

  test("governance keys by sub: and the IdP subject, never by the username", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(storageOwnerKey(oidcSession())).toBe("sub:kc-user-1");
    expect(storageOwnerKey(oidcSession({ role: "admin" }))).toBe("sub:kc-user-1");
    // The id of an LDAP-federated Keycloak user carries colons of its own, and the key keeps it whole.
    expect(storageOwnerKey(oidcSession({ idpSubject: "f:ldap-1:alice" }))).toBe("sub:f:ldap-1:alice");
  });

  test("governance keeps the key when the user's email, and with it the username, changes", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    const before = storageOwnerKey(oidcSession({ username: "alice@example.com" }));
    const after = storageOwnerKey(oidcSession({ username: "alice.smith@example.org" }));
    expect(after).toBe(before);
  });

  test("an invalid GOVERNANCE_SOURCE counts as governance, so the key is never the username", () => {
    process.env.GOVERNANCE_SOURCE = "postgress";
    expect(storageOwnerKey(oidcSession())).toBe("sub:kc-user-1");
  });

  test("governance throws for a session without an IdP subject instead of falling back to the username", () => {
    process.env.GOVERNANCE_SOURCE = "postgres";
    expect(() => storageOwnerKey({ role: "user", username: "alice@example.com", idpIssuer: ISSUER })).toThrow(
      SUBJECT_MISSING,
    );
    // openid-client accepts `sub: ""`, so an empty subject counts as missing.
    expect(() => storageOwnerKey(oidcSession({ idpSubject: "" }))).toThrow(SUBJECT_MISSING);
  });
});

// In openshift sign-in mode the rows are filed under the user's uid, so a user deleted and re-created under the same
// name, or an OpenShift name equal to a username of an earlier mode, never reads another person's rows.
describe("storageOwnerKey in openshift sign-in mode", () => {
  const openShiftSession = (overrides: Partial<UserPayload> = {}): UserPayload => ({
    role: "user",
    username: "dev-a",
    idpSubject: "0b6f5c1e-4d2a-4c55-9e1f-7a3b2c1d0e9f",
    idpIssuer: "https://oauth-openshift.apps.example.com",
    sessionHandle: "h".repeat(43),
    ...overrides,
  });

  beforeEach(() => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "openshift";
  });

  test("keys by sub: and the user's uid, never by the name", () => {
    expect(storageOwnerKey(openShiftSession())).toBe("sub:0b6f5c1e-4d2a-4c55-9e1f-7a3b2c1d0e9f");
  });

  test("two sessions of one name and two uids get two keys", () => {
    const first = storageOwnerKey(openShiftSession({ idpSubject: "uid-before-re-creation" }));
    const second = storageOwnerKey(openShiftSession({ idpSubject: "uid-after-re-creation" }));
    expect(first).not.toBe(second);
  });

  test("throws for a session without a uid instead of falling back to the name", () => {
    expect(() => storageOwnerKey(openShiftSession({ idpSubject: undefined }))).toThrow(SUBJECT_MISSING);
    expect(() => storageOwnerKey(openShiftSession({ idpSubject: "" }))).toThrow(SUBJECT_MISSING);
  });
});

describe("storageOwnerKey in oidc sign-in mode", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    process.env.OIDC_ISSUER = ISSUER;
  });

  test("keys by sub: and the subject, whatever the username says", () => {
    expect(storageOwnerKey(oidcSession())).toBe("sub:kc-user-1");
    expect(storageOwnerKey(oidcSession({ username: "sub:someone-else" }))).toBe("sub:kc-user-1");
  });

  test("throws for a session without a subject instead of falling back to the username", () => {
    expect(() => storageOwnerKey(oidcSession({ idpSubject: undefined }))).toThrow(SUBJECT_MISSING);
    expect(() => storageOwnerKey(oidcSession({ idpSubject: "" }))).toThrow(SUBJECT_MISSING);
  });

  test("refuses a session of another issuer, whose subject may name someone else", () => {
    const refusal = (session: UserPayload) => {
      try {
        return storageOwnerKey(session);
      } catch (error) {
        return error instanceof StorageOwnerRefused ? error.code : error;
      }
    };
    expect(refusal(oidcSession({ idpIssuer: "https://idp.example/realms/other" }))).toBe("STORAGE_OWNER_ISSUER");
    expect(refusal(oidcSession({ idpIssuer: undefined }))).toBe("STORAGE_OWNER_ISSUER");
  });
});

describe("ownerRuleMissing", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
    process.env.OIDC_ISSUER = ISSUER;
    process.env.STORAGE_PROVIDER = "sqlite";
  });

  test("holds an oidc session to the rule only where earlier keys are offered, and only for the provider's own issuer", () => {
    expect(ownerRuleMissing(oidcSession())).toBe(true);
    expect(ownerRuleMissing(oidcSession({ ownerRule: 2 }))).toBe(false);
    expect(ownerRuleMissing(oidcSession({ idpIssuer: "https://idp.example/realms/other" }))).toBe(false);
    for (const [key, value] of [
      ["STORAGE_PROVIDER", "local"],
      ["GOVERNANCE_SOURCE", "postgres"],
      ["NEXT_PUBLIC_AUTH_PROVIDER", "openshift"],
      ["NEXT_PUBLIC_AUTH_PROVIDER", "local"],
    ] as const) {
      const before = process.env[key];
      process.env[key] = value;
      expect([key, value, ownerRuleMissing(oidcSession())]).toEqual([key, value, false]);
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    }
  });
});

describe("ownConnectionsOwnerKey", () => {
  test("local sign-in: the username", () => expect(ownConnectionsOwnerKey({ username: "ada@example.com" })).toBe("ada@example.com"));

  test("local sign-in: a principal carrying a subject has none", () =>
    expect(
      ownConnectionsOwnerKey({ username: "ada@example.com", idpSubject: "sub-1", idpIssuer: "https://idp.example" }),
    ).toBeNull());

  describe("oidc sign-in", () => {
    beforeEach(() => {
      process.env.NEXT_PUBLIC_AUTH_PROVIDER = "oidc";
      process.env.OIDC_ISSUER = "https://idp.example";
    });

    test("a run's actor gets the key of the session that started it, however the issuer is spelled", () => {
      const session = {
        username: "ada@example.com",
        role: "user",
        idpSubject: "sub-1",
        idpIssuer: "https://IDP.example/",
      } as UserPayload;
      expect(storageOwnerKey(session)).toBe("sub:sub-1");
      expect(ownConnectionsOwnerKey(runActorIdentity(runActorOf(session)))).toBe("sub:sub-1");
    });

    test("another issuer has none", () =>
      expect(
        ownConnectionsOwnerKey({ username: "ada@example.com", idpSubject: "sub-1", idpIssuer: "https://other.example" }),
      ).toBeNull());

    test("no subject has none", () => expect(ownConnectionsOwnerKey({ username: "ada@example.com" })).toBeNull());
  });
});
