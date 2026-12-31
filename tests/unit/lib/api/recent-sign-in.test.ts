import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { signedInRecently } from "@/lib/api/recent-sign-in";
import type { UserPayload } from "@/lib/auth";

const NOW_SECONDS = 1_790_000_000;

/** A session whose claims are typed loosely, because verifyJWT hands on whatever the signed payload holds. */
const session = (claims: Record<string, unknown> = {}) =>
  ({ role: "admin", username: "ada@example.com", iat: NOW_SECONDS, ...claims }) as UserPayload;

describe("signedInRecently", () => {
  beforeEach(() => {
    setSystemTime(new Date(NOW_SECONDS * 1000));
  });

  afterEach(() => {
    setSystemTime();
  });

  test("holds for ten minutes after the sign-in and no longer", () => {
    expect(signedInRecently(session({ signedInAt: NOW_SECONDS }))).toBe(true);
    expect(signedInRecently(session({ signedInAt: NOW_SECONDS - 600 }))).toBe(true);
    expect(signedInRecently(session({ signedInAt: NOW_SECONDS - 601 }))).toBe(false);
  });

  test("a session without the claim is not recent, however new its issue time is", () => {
    expect(signedInRecently(session())).toBe(false);
    expect(signedInRecently(session({ channel: "bearer" }))).toBe(false);
  });

  test("a claim that is no number is not recent", () => {
    for (const signedInAt of [String(NOW_SECONDS), null, true, {}]) {
      expect(signedInRecently(session({ signedInAt }))).toBe(false);
    }
  });

  test("a sign-in another replica dated a few seconds ahead is recent", () => {
    expect(signedInRecently(session({ signedInAt: NOW_SECONDS + 5 }))).toBe(true);
  });
});
