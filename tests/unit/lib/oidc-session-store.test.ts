import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  checkOidcSession,
  endOidcSession,
  oidcSessionKey,
  resetOidcSessions,
  storeOidcSession,
} from "@/lib/oidc-session-store";

describe("oidc-session-store", () => {
  const SESSION = {
    sessionHandle: "handle-1",
    idpSubject: "sub-1",
    idpIssuer: "https://idp.example.com",
  };
  const KEY = oidcSessionKey(SESSION)!;

  beforeEach(() => {
    resetOidcSessions();
  });

  afterEach(() => {
    resetOidcSessions();
  });

  test("returns missing when no record exists or key is incomplete", () => {
    expect(oidcSessionKey({})).toBeNull();
    expect(oidcSessionKey({ sessionHandle: "h", idpSubject: "", idpIssuer: "https://idp.example.com" })).toBeNull();
  });

  test("skips provider refresh when check interval has not passed", async () => {
    storeOidcSession(
      KEY.sessionHandle,
      {
        refreshToken: "rt-1",
        subject: KEY.subject,
        issuer: KEY.issuer,
        expiresAtMs: 100_000,
        lastCheckedAtMs: 10_000,
      },
      10_000,
    );

    const refresh = mock(async () => ({ kind: "valid" as const }));
    const outcome = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 50_000, refresh });
    expect(outcome).toEqual({ kind: "valid" });
    expect(refresh).not.toHaveBeenCalled();
  });

  test("rotates refresh token when provider returns a new one", async () => {
    storeOidcSession(
      KEY.sessionHandle,
      {
        refreshToken: "rt-1",
        subject: KEY.subject,
        issuer: KEY.issuer,
        expiresAtMs: 200_000,
        lastCheckedAtMs: 10_000,
      },
      10_000,
    );

    const seenTokens: string[] = [];
    const refresh = mock(async (token: string) => {
      seenTokens.push(token);
      return { kind: "valid" as const, refreshToken: "rt-2" };
    });

    const first = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 70_000, refresh });
    expect(first).toEqual({ kind: "valid" });

    // Interval not passed yet after check at 70_000
    const second = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 100_000, refresh });
    expect(second).toEqual({ kind: "valid" });
    expect(refresh).toHaveBeenCalledTimes(1);

    // Interval passed again at 130_000: must send rotated token rt-2
    const third = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 130_000, refresh });
    expect(third).toEqual({ kind: "valid" });
    expect(seenTokens).toEqual(["rt-1", "rt-2"]);
  });

  test("runs exactly one refresh across N parallel reads past the interval", async () => {
    storeOidcSession(
      KEY.sessionHandle,
      {
        refreshToken: "rt-1",
        subject: KEY.subject,
        issuer: KEY.issuer,
        expiresAtMs: 200_000,
        lastCheckedAtMs: 10_000,
      },
      10_000,
    );

    const used = new Set<string>();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });

    const refresh = mock(async (token: string) => {
      if (used.has(token)) {
        return { kind: "revoked" as const };
      }
      used.add(token);
      await gate;
      return { kind: "valid" as const, refreshToken: "rt-2" };
    });

    const pending = Promise.all(
      Array.from({ length: 5 }, () => checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 80_000, refresh })),
    );
    release();
    const results = await pending;

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.kind === "valid")).toBe(true);
  });

  test("deletes record when refresh reports revoked (invalid_grant or sub mismatch)", async () => {
    storeOidcSession(
      KEY.sessionHandle,
      {
        refreshToken: "rt-1",
        subject: KEY.subject,
        issuer: KEY.issuer,
        expiresAtMs: 200_000,
        lastCheckedAtMs: 10_000,
      },
      10_000,
    );

    const refresh = mock(async () => ({ kind: "revoked" as const }));
    const outcome = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 80_000, refresh });
    expect(outcome).toEqual({ kind: "revoked" });

    // Record is gone now
    const after = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 81_000, refresh });
    expect(after).toEqual({ kind: "missing" });
  });

  test("keeps record on provider_unavailable and retries after negative cache expires", async () => {
    storeOidcSession(
      KEY.sessionHandle,
      {
        refreshToken: "rt-1",
        subject: KEY.subject,
        issuer: KEY.issuer,
        expiresAtMs: 200_000,
        lastCheckedAtMs: 10_000,
      },
      10_000,
    );

    let fail = true;
    const err = new Error("503 upstream");
    const refresh = mock(async () =>
      fail ? { kind: "provider_unavailable" as const, error: err } : { kind: "valid" as const, refreshToken: "rt-2" },
    );

    const first = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 80_000, refresh });
    expect(first.kind).toBe("provider_unavailable");
    expect(refresh).toHaveBeenCalledTimes(1);

    // Within negative cache window (e.g. +1000ms): does not hit provider again
    const cached = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 81_000, refresh });
    expect(cached.kind).toBe("provider_unavailable");
    expect(refresh).toHaveBeenCalledTimes(1);

    // After negative cache window (+10_000ms): retries and recovers
    fail = false;
    const recovered = await checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 90_000, refresh });
    expect(recovered).toEqual({ kind: "valid" });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  test("endOidcSession removes the record", async () => {
    storeOidcSession(
      KEY.sessionHandle,
      {
        refreshToken: "rt-1",
        subject: KEY.subject,
        issuer: KEY.issuer,
        expiresAtMs: 200_000,
        lastCheckedAtMs: 10_000,
      },
      10_000,
    );
    expect(endOidcSession(KEY.sessionHandle)).toBe(true);
    expect(endOidcSession(KEY.sessionHandle)).toBe(false);
  });

  test("does not resurrect a logged-out session when an in-flight refresh finishes", async () => {
    storeOidcSession(
      KEY.sessionHandle,
      {
        refreshToken: "rt-1",
        subject: KEY.subject,
        issuer: KEY.issuer,
        expiresAtMs: 200_000,
        lastCheckedAtMs: 10_000,
      },
      10_000,
    );

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const refresh = mock(async () => {
      await gate;
      return { kind: "valid" as const, refreshToken: "rt-2" };
    });

    const pending = checkOidcSession(KEY, { intervalMs: 60_000, nowMs: 80_000, refresh });
    expect(endOidcSession(KEY.sessionHandle)).toBe(true);
    release();

    const outcome = await pending;
    expect(outcome).toEqual({ kind: "missing" });
    expect(endOidcSession(KEY.sessionHandle)).toBe(false);
  });
});
