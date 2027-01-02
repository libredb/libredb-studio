import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AuthConfigError } from "@/lib/auth-errors";
import { readOidcSessionCheckSeconds } from "@/lib/config/oidc-session-check";

describe("readOidcSessionCheckSeconds", () => {
  const MUTATED = ["OIDC_SESSION_CHECK_SECONDS", "OIDC_SCOPE"] as const;
  const snapshot: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of MUTATED) {
      snapshot[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of MUTATED) {
      const value = snapshot[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test("returns null when unset or blank", () => {
    expect(readOidcSessionCheckSeconds()).toBeNull();
    process.env.OIDC_SESSION_CHECK_SECONDS = "   ";
    expect(readOidcSessionCheckSeconds()).toBeNull();
  });

  test("returns null even when OIDC_SCOPE includes offline_access while setting is unset", () => {
    process.env.OIDC_SCOPE = "openid profile offline_access";
    expect(readOidcSessionCheckSeconds()).toBeNull();
  });

  test("parses a positive whole number of seconds", () => {
    process.env.OIDC_SESSION_CHECK_SECONDS = "60";
    expect(readOidcSessionCheckSeconds()).toBe(60);

    process.env.OIDC_SESSION_CHECK_SECONDS = " 15 ";
    expect(readOidcSessionCheckSeconds()).toBe(15);
  });

  test.each(["0", "-10", "1.5", "abc", "60s"])("refuses invalid value %s as AuthConfigError", (raw) => {
    process.env.OIDC_SESSION_CHECK_SECONDS = raw;
    expect(readOidcSessionCheckSeconds).toThrow(AuthConfigError);
  });

  test("refuses offline_access in OIDC_SCOPE when OIDC_SESSION_CHECK_SECONDS is set", () => {
    process.env.OIDC_SESSION_CHECK_SECONDS = "60";
    process.env.OIDC_SCOPE = "openid profile offline_access";
    expect(readOidcSessionCheckSeconds).toThrow(AuthConfigError);

    process.env.OIDC_SCOPE = "openid OFFLINE_ACCESS";
    expect(readOidcSessionCheckSeconds).toThrow(AuthConfigError);
  });
});
