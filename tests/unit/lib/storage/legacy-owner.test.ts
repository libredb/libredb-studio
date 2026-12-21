/**
 * Which earlier keys a sign-in names and on what evidence, what STORAGE_LEGACY_OWNER_PROOF lets a sign-in move by itself,
 * and what each sign-in leaves in a real store (docs/STORAGE.md, Rows filed under an earlier key).
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { AuthConfigError } from "@/lib/auth-errors";
import { logger } from "@/lib/logger";
import { legacyKeyCandidates, legacyOwnerProof } from "@/lib/storage/legacy-owner";
import { type OwnerClaimEvidence, type SealedStorageProvider } from "@/lib/storage/types";
import {
  callback,
  type Claims,
  connection,
  fileUnder,
  ISSUER,
  openOidcOwnerStore,
  ownerEvents,
  owners,
  readStorage,
  saveConnections,
  signIn,
  sql,
  store,
} from "../../../helpers/oidc-owner-store";

openOidcOwnerStore();

describe("legacyKeyCandidates", () => {
  const cases: [string, Claims, [string, OwnerClaimEvidence][]][] = [
    ["the subject alone", { sub: "s1" }, [["s1", "subject"]]],
    [
      "a verified email",
      { sub: "s1", email: "a@x.test", email_verified: true },
      [
        ["s1", "subject"],
        ["a@x.test", "verified-email"],
      ],
    ],
    [
      "a verified email as text",
      { sub: "s1", email: "a@x.test", email_verified: "true" },
      [
        ["s1", "subject"],
        ["a@x.test", "verified-email"],
      ],
    ],
    [
      "an email with no marker",
      { sub: "s1", email: "a@x.test" },
      [
        ["s1", "subject"],
        ["a@x.test", "email"],
      ],
    ],
    [
      "an email with a marker of no known meaning",
      { sub: "s1", email: "a@x.test", email_verified: 1 },
      [
        ["s1", "subject"],
        ["a@x.test", "email"],
      ],
    ],
    [
      "an email marked unverified",
      { sub: "s1", email: "a@x.test", email_verified: false },
      [
        ["s1", "subject"],
        ["a@x.test", "unverified-email"],
      ],
    ],
    [
      "an email marked unverified as text",
      { sub: "s1", email: "a@x.test", email_verified: " False" },
      [
        ["s1", "subject"],
        ["a@x.test", "unverified-email"],
      ],
    ],
    [
      "a username",
      { sub: "s1", preferred_username: "ada" },
      [
        ["s1", "subject"],
        ["ada", "username"],
      ],
    ],
    [
      "one value in three claims keeps the strongest",
      { sub: "a@x.test", email: "a@x.test", preferred_username: "a@x.test" },
      [["a@x.test", "subject"]],
    ],
    [
      "an email that is the username too",
      { sub: "s1", email: "a@x.test", email_verified: true, preferred_username: "a@x.test" },
      [
        ["s1", "subject"],
        ["a@x.test", "verified-email"],
      ],
    ],
    ["claims in the reserved namespace, empty or not text", { sub: "sub:s1", email: "", preferred_username: 7 }, []],
  ];
  for (const [name, claims, expected] of cases) {
    test(name, () => {
      expect(legacyKeyCandidates(claims).map(({ legacyKey, evidence }) => [legacyKey, evidence])).toEqual(expected);
    });
  }
});

describe("control 1.14: STORAGE_LEGACY_OWNER_PROOF", () => {
  test("is review when unset or empty, and takes its two values in any case", () => {
    for (const [raw, expected] of [
      [undefined, "review"],
      ["", "review"],
      ["  ", "review"],
      ["verified-email", "verified-email"],
      [" Email ", "email"],
    ] as const) {
      if (raw === undefined) delete process.env.STORAGE_LEGACY_OWNER_PROOF;
      else process.env.STORAGE_LEGACY_OWNER_PROOF = raw;
      expect(legacyOwnerProof()).toBe(expected);
    }
  });

  test("any other value is refused by name, and no sign-in proceeds under it", async () => {
    process.env.STORAGE_LEGACY_OWNER_PROOF = "username";
    expect(() => legacyOwnerProof()).toThrow(AuthConfigError);
    expect(() => legacyOwnerProof()).toThrow('STORAGE_LEGACY_OWNER_PROOF is "username"');
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      expect(await callback({ sub: "s1" })).toBe("http://localhost:3000/login?error=oidc_config");
    } finally {
      error.mockRestore();
    }
  });

  const tokens: Record<OwnerClaimEvidence, Claims> = {
    subject: { sub: "old-key" },
    "verified-email": { sub: "s1", email: "old-key", email_verified: true },
    email: { sub: "s1", email: "old-key" },
    "unverified-email": { sub: "s1", email: "old-key", email_verified: false },
    username: { sub: "s1", preferred_username: "old-key" },
  };
  const moving: [string, OwnerClaimEvidence[]][] = [
    ["", ["subject"]],
    ["verified-email", ["subject", "verified-email"]],
    ["email", ["subject", "verified-email", "email"]],
  ];
  for (const [proof, moved] of moving) {
    for (const [evidence, claims] of Object.entries(tokens) as [OwnerClaimEvidence, Claims][]) {
      const moves = moved.includes(evidence);
      test(`${proof || "unset"}: an uncontested ${evidence} offer ${moves ? "moves at sign-in" : "waits for an administrator"}`, async () => {
        process.env.STORAGE_LEGACY_OWNER_PROOF = proof;
        const secret = randomUUID();
        await fileUnder("old-key", secret);
        await signIn(claims);

        const [claim] = await (await store()).listOwnerClaims();
        expect(claim).toMatchObject({
          legacyKey: "old-key",
          issuer: ISSUER,
          subject: claims.sub,
          evidence,
          state: moves ? "moved" : "pending",
          decidedBy: null,
        });
        const read = await readStorage();
        expect(read.status).toBe(moves ? 200 : 409);
        if (moves) expect(read.body.connections).toEqual([connection("c1", secret)]);
        expect(ownerEvents()).toEqual(
          moves
            ? [
                {
                  action: "sign-in-move",
                  target: "old-key",
                  owner: `sub:${claims.sub}`,
                  user: claim.displayName,
                  result: "success",
                  reason: "owner_rows_moved",
                  ip: "unknown",
                },
              ]
            : [],
        );
      });
    }
  }
});

describe("control 1.14: what a sign-in leaves", () => {
  const VERIFIED = { sub: "s1", email: "a@x.test", email_verified: true };
  const info = spyOn(logger, "info").mockImplementation(() => {});
  afterEach(() => info.mockClear());

  test("no row under any earlier key: no claim, and the user starts under the subject", async () => {
    await signIn(VERIFIED);
    expect(await (await store()).listOwnerClaims()).toEqual([]);
    expect(await readStorage()).toMatchObject({ status: 200, body: {} });
  });

  test("a key two subjects offer for never moves by itself, whatever the setting says", async () => {
    process.env.STORAGE_LEGACY_OWNER_PROOF = "email";
    await fileUnder("a@x.test", randomUUID());
    await signIn({ sub: "s2", email: "a@x.test", email_verified: false });
    await signIn(VERIFIED);
    // Two offers of one millisecond are listed by subject, so the order is no part of this.
    const claims = (await (await store()).listOwnerClaims()).map(({ subject, state }) => `${subject} ${state}`);
    expect(claims.sort()).toEqual(["s1 pending", "s2 pending"]);
    expect(owners()).toEqual(["a@x.test"]);
    expect(info).toHaveBeenCalledWith("Earlier storage rows were not moved at sign-in", {
      route: "storage-owner",
      reason: "contested",
    });
  });

  test("a subject with two earlier keys has neither moved: which one is an administrator's choice", async () => {
    process.env.STORAGE_LEGACY_OWNER_PROOF = "verified-email";
    await fileUnder("a@x.test", randomUUID());
    await fileUnder("s1", randomUUID());
    await signIn(VERIFIED);
    expect(owners()).toEqual(["a@x.test", "s1"]);
    expect((await readStorage()).status).toBe(409);
  });

  test("a claim only an earlier token named is not moved by a token that no longer names it", async () => {
    await fileUnder("a@x.test", randomUUID());
    await signIn(VERIFIED);
    process.env.STORAGE_LEGACY_OWNER_PROOF = "verified-email";
    await signIn({ ...VERIFIED, email: "new@x.test" });
    expect(owners()).toEqual(["a@x.test"]);
    expect((await readStorage()).status).toBe(409);
  });

  test("a user with rows of their own is never held, and makes no offer", async () => {
    await signIn(VERIFIED);
    expect((await saveConnections([connection("c1", randomUUID())])).status).toBe(200);
    await fileUnder("a@x.test", randomUUID());
    await signIn(VERIFIED);
    expect(await (await store()).listOwnerClaims()).toEqual([]);
    expect((await readStorage()).status).toBe(200);
  });

  test("rows written between a request's claim check and the offer hold no one, and the offer stays for an administrator", async () => {
    await fileUnder("a@x.test", randomUUID());
    await signIn(VERIFIED);
    await fileUnder("sub:s1", randomUUID());
    expect((await readStorage()).status).toBe(200);
    process.env.STORAGE_LEGACY_OWNER_PROOF = "verified-email";
    await signIn(VERIFIED);
    expect(owners()).toEqual(["a@x.test", "sub:s1"]);
    expect(info).toHaveBeenLastCalledWith("Earlier storage rows were not moved at sign-in", {
      route: "storage-owner",
      reason: "subject-has-rows",
    });
  });

  test("a sign-in that stops between the offer and the move mints no session, and the next one moves the rows", async () => {
    process.env.STORAGE_LEGACY_OWNER_PROOF = "verified-email";
    const secret = randomUUID();
    await fileUnder("a@x.test", secret);
    const move = spyOn((await store()) as SealedStorageProvider, "moveOwnerRows").mockRejectedValueOnce(
      new Error("connection lost"),
    );
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      expect(await callback(VERIFIED)).toBe("http://localhost:3000/login?error=oidc_failed");
      expect((await readStorage()).status).toBe(401);
    } finally {
      error.mockRestore();
      move.mockRestore();
    }
    expect((await (await store()).listOwnerClaims())[0].state).toBe("pending");
    await signIn(VERIFIED);
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
  });

  test("a sign-in on another server that settled the claim first wins, and this one reads what it settled", async () => {
    process.env.STORAGE_LEGACY_OWNER_PROOF = "verified-email";
    const secret = randomUUID();
    await fileUnder("a@x.test", secret);
    const provider = (await store()) as SealedStorageProvider;
    const real = provider.moveOwnerRows.bind(provider);
    const move = spyOn(provider, "moveOwnerRows").mockImplementation(async (wanted) => {
      await real(wanted);
      return real(wanted);
    });
    try {
      await signIn(VERIFIED);
    } finally {
      move.mockRestore();
    }
    expect(info).toHaveBeenLastCalledWith("Earlier storage rows were not moved at sign-in", {
      route: "storage-owner",
      reason: "claim-settled",
    });
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
  });

  test("a value that does not open blocks the move, is audited without naming a value, and moves once it opens", async () => {
    const secret = randomUUID();
    await fileUnder("elsewhere", secret);
    sql("UPDATE user_storage SET user_id = 's1'");
    await signIn({ sub: "s1" });
    expect((await (await store()).listOwnerClaims())[0]).toMatchObject({
      state: "blocked",
      blockedReason: "c1 password (unopenable)",
    });
    expect(ownerEvents().at(-1)).toMatchObject({
      action: "sign-in-move",
      result: "failure",
      reason: "owner_rows_blocked",
    });
    expect((await readStorage()).status).toBe(409);
    await fileUnder("s1", secret);
    await signIn({ sub: "s1" });
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
  });
});
