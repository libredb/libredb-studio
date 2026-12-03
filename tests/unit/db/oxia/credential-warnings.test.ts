/**
 * Oxia's own credential warning row: the describe "the oxia row" of the shared test
 * tests/unit/lib/db/credential-warnings.test.ts, moved here with its titles, describe path, inputs and assertions kept,
 * and the `warningsOf`, `jwt` and `EXP` helpers copied; the opaque token the third title reads is generated at run
 * time. The describe's InfluxDB title stays in that file under "the influxdb rows". The rules over every declared jwt
 * entry (`credentialWarningFor` in src/lib/db/credential-warnings.ts) stay held in that file, on its
 * "credentialWarningFor: a declared jwt entry" cases. Oxia's switch ports or retires each title here through its case table.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CREDENTIAL_WARNINGS,
  type CredentialWarning,
  credentialWarningFor,
  readOnlySeedRefusal,
} from "@/lib/db/credential-warnings";
import type { DatabaseType } from "@/lib/types";

/** Engine `type`'s row of the shared record, or none: the warnings its catalog entry holds for a bundled engine. */
const warningsOf = (type: DatabaseType): readonly CredentialWarning[] => CREDENTIAL_WARNINGS[type] ?? [];

const EXP = 4102444800;
const b64url = (claims: unknown): string => Buffer.from(JSON.stringify(claims)).toString("base64url");
const jwt = (claims: unknown): string => `e30.${b64url(claims)}.sig`;

/**
 * Oxia's row (SB3-1.5, DECISIONS O7): Oxia has no authorization, so a token's claims never narrow what it reaches,
 * and only a token without `exp` warns; no `no-secret` row, so a read-only seed without a token is not refused.
 */
describe("the oxia row", () => {
  const OXIA_SENTENCE =
    "Credential warning: This token declares no expiry, so it stays valid until the identity provider's signing key changes, and Oxia has no authorization, so it reads and writes every namespace. Prefer a token with an expiry.";

  test("a token without exp warns with the framed sentence", () => {
    expect(credentialWarningFor(warningsOf("oxia"), { password: jwt({ sub: "svc" }) })).toBe(OXIA_SENTENCE);
  });

  test("a token with exp does not warn, whatever its claims", () => {
    expect(credentialWarningFor(warningsOf("oxia"), { password: jwt({ sub: "svc", exp: EXP }) })).toBeUndefined();
    expect(credentialWarningFor(warningsOf("oxia"), { password: jwt({ access: "m", exp: EXP }) })).toBeUndefined();
  });

  test("an opaque token does not warn", () => {
    expect(credentialWarningFor(warningsOf("oxia"), { password: randomUUID() })).toBeUndefined();
  });

  test("a read-only seed without a token is not refused", () => {
    expect(readOnlySeedRefusal("oxia", { password: "" })).toBeUndefined();
    expect(readOnlySeedRefusal("oxia", {})).toBeUndefined();
  });
});
