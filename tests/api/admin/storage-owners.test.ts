/**
 * GET and POST /api/admin/storage-owners: what an administrator reads and decides of the rows earlier releases filed
 * under an OIDC user's claims, over the real callback, routes and SQLite store (docs/STORAGE.md, Rows filed under an
 * earlier key), each decision with its audit event and none with a stored value.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as audit from "@/lib/audit";
import { logger } from "@/lib/logger";
import { OwnerClaimConflict, type SealedStorageProvider } from "@/lib/storage/types";
import {
  answerOf,
  connection,
  decide,
  fileUnder,
  ISSUER,
  openBrowser,
  openOidcOwnerStore,
  ownerEvents,
  ownerKeys,
  owners,
  readStorage,
  signIn,
  sql,
  store,
} from "../../helpers/oidc-owner-store";
import { cookieJar, resetCookieJar } from "../../helpers/next-cookie-jar";

openOidcOwnerStore();
const route = await import("@/app/api/admin/storage-owners/route");
const { signJWT } = await import("@/lib/auth");

const KEY = "chef@example.test";
const CHEF = { sub: "s1", email: KEY };
const OTHER = { sub: "s2", email: KEY };
const ADMIN = "kitchen-admin";

const event = (action: string, reason: string, rest: Record<string, unknown> = {}) => ({
  action,
  target: KEY,
  user: ADMIN,
  result: "success",
  reason,
  ip: "unknown",
  ...rest,
});

/** A list of two connections under KEY of which c2's password was sealed for another owner, so it does not open. */
async function fileWithUnreadable(secret: string): Promise<void> {
  await (await store()).setCollection(KEY, "connections", [connection("c1", secret)]);
  const provider = await store();
  await provider.setCollection("parked", "connections", [connection("c2", randomUUID())]);
  sql(
    `UPDATE user_storage SET data = json_insert(data, '$[#]', json((SELECT json_extract(data, '$[0]') FROM user_storage WHERE user_id = 'parked'))) WHERE user_id = ?`,
    KEY,
  );
  sql("DELETE FROM user_storage WHERE user_id = 'parked'");
}

describe("control 1.14: who may ask", () => {
  test("no session is 401, and a user who is no administrator is 403 and changes nothing", async () => {
    await fileUnder(KEY, randomUUID());
    resetCookieJar();
    const request = () => new Request("http://localhost/api/admin/storage-owners");
    expect((await answerOf(await route.GET(request()))).status).toBe(401);
    expect((await ownerKeys(CHEF)).status).toBe(403);
    expect((await decide({ action: "approve", legacyKey: KEY, subject: "s1" }, CHEF)).status).toBe(403);
    expect(owners()).toEqual([KEY]);
    expect(ownerEvents()).toEqual([]);
  });

  for (const [key, value] of [
    ["STORAGE_PROVIDER", "local"],
    ["GOVERNANCE_SOURCE", "postgres"],
  ] as const) {
    test(`with ${key}=${value} there are no earlier keys to decide: the list says so with a 200, and a decision is 404 and deletes nothing`, async () => {
      await fileUnder(KEY, randomUUID());
      const token = await signJWT({ role: "admin", username: ADMIN, idpSubject: "sub-admin", idpIssuer: ISSUER });
      cookieJar.set("auth-token", { value: token });
      process.env[key] = value;
      const request = new Request("http://localhost/api/admin/storage-owners", {
        method: "POST",
        body: JSON.stringify({ action: "delete", legacyKey: KEY }),
      });
      expect((await route.POST(request)).status).toBe(404);
      expect(owners()).toEqual([KEY]);
      const listed = await answerOf(await route.GET(new Request("http://localhost/api/admin/storage-owners")));
      expect([listed.status, listed.body]).toEqual([200, { keys: null }]);
    });
  }
});

describe("GET", () => {
  test("lists each earlier key with its state and who offered, and no subject key or stored value", async () => {
    const secret = randomUUID();
    await fileUnder("nobody@example.test", secret);
    await fileUnder(KEY, secret);
    await fileUnder("dbadmin", secret);
    await fileUnder("s-moved", secret);
    await signIn({ sub: "s-moved" });
    await signIn({ sub: "s3", preferred_username: "dbadmin" });
    await signIn(CHEF);
    await signIn(OTHER);

    const { status, body, text } = await ownerKeys();
    expect(status).toBe(200);
    expect(text).not.toContain(secret);
    expect(body.waiting).toBe(2);
    expect(body.keys.map((key: Record<string, unknown>) => [key.legacyKey, key.state, key.collections])).toEqual([
      [KEY, "contested", ["connections"]],
      ["dbadmin", "pending", ["connections"]],
      ["nobody@example.test", "unclaimed", ["connections"]],
      ["s-moved", "moved", []],
    ]);
    expect(body.keys[1]).toEqual({
      legacyKey: "dbadmin",
      state: "pending",
      collections: ["connections"],
      updatedAt: expect.any(String),
      claimants: [
        {
          subject: "s3",
          issuer: "https://idp.example.test/realms/libredb",
          displayName: expect.any(String),
          evidence: "username",
          state: "pending",
          blockedReason: null,
          offeredAt: expect.any(String),
          decidedAt: null,
          decidedBy: null,
        },
      ],
    });
    expect(body.keys[3].updatedAt).toBeNull();
  });

  test("a moved key with rows again has reappeared, one whose rows are gone still waits, and a rejected one is over", async () => {
    await fileUnder("s1", randomUUID());
    await signIn({ sub: "s1" });
    await fileUnder("s1", randomUUID());
    await fileUnder("dbadmin", randomUUID());
    await signIn({ sub: "s3", preferred_username: "dbadmin" });
    sql("DELETE FROM user_storage WHERE user_id = 'dbadmin'");
    const states = async () =>
      (await ownerKeys()).body.keys.map((key: Record<string, unknown>) => [key.legacyKey, key.state]);
    expect(await states()).toEqual([
      ["dbadmin", "pending"],
      ["s1", "reappeared"],
    ]);
    expect((await decide({ action: "reject", legacyKey: "dbadmin", subject: "s3" })).status).toBe(200);
    expect(await states()).toEqual([["s1", "reappeared"]]);
    expect((await decide({ action: "delete", legacyKey: "s1" })).body).toEqual({ deleted: 1 });
    expect(owners()).toEqual(["sub:s1"]);
    expect(await states()).toEqual([["s1", "moved"]]);
  });

  test("a store that fails is answered without its words", async () => {
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const provider = (await store()) as SealedStorageProvider;
    const list = spyOn(provider, "listOwnerKeys").mockRejectedValue(new Error("disk words"));
    try {
      const read = await ownerKeys();
      expect(read.status).toBe(500);
      const bulk = await decide({ action: "approve-uncontested" });
      expect(bulk.status).toBe(500);
    } finally {
      list.mockRestore();
      error.mockRestore();
    }
  });
});

describe("control 1.14: approve", () => {
  test("files the rows under the named subject, refuses the other claim and records who decided", async () => {
    const secret = randomUUID();
    await fileUnder(KEY, secret);
    const chef = await signIn(CHEF);
    await signIn(OTHER);

    const { status, body, text } = await decide({ action: "approve", legacyKey: KEY, subject: "s1" });
    expect(status).toBe(200);
    expect(text).not.toContain(secret);
    expect(body).toMatchObject({ claim: { subject: "s1", state: "moved", decidedBy: ADMIN }, omitted: [] });
    expect(owners()).toEqual(["sub:s1"]);
    openBrowser(chef);
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
    expect(ownerEvents()).toEqual([event("approve", "owner_rows_moved", { owner: "sub:s1" })]);
  });

  test("a claim no sign-in made, one decided already and a second key for one user are refused by reason", async () => {
    await fileUnder(KEY, randomUUID());
    await fileUnder("dbadmin", randomUUID());
    await signIn({ ...CHEF, preferred_username: "dbadmin" });

    const refusal = async (body: unknown) => {
      const answer = await decide(body);
      return [answer.status, answer.body.reason];
    };
    expect(await refusal({ action: "approve", legacyKey: KEY, subject: "stranger" })).toEqual([409, "claim-missing"]);
    expect((await decide({ action: "approve", legacyKey: KEY, subject: "s1" })).status).toBe(200);
    expect(await refusal({ action: "approve", legacyKey: KEY, subject: "s1" })).toEqual([409, "claim-settled"]);
    expect(await refusal({ action: "approve", legacyKey: "dbadmin", subject: "s1" })).toEqual([409, "subject-bound"]);
    expect(await refusal({ action: "reject", legacyKey: KEY, subject: "s1" })).toEqual([409, "claim-settled"]);
    expect(await refusal({ action: "delete", legacyKey: "dbadmin" })).toEqual([409, "claim-open"]);
    expect(await refusal({ action: "delete", legacyKey: "nobody" })).toEqual([409, "key-empty"]);
    expect(ownerEvents().filter(({ reason }) => reason === "owner_claim_conflict")).toHaveLength(6);
    expect(ownerEvents().at(-1)).toEqual({
      ...event("delete", "owner_claim_conflict"),
      target: "nobody",
      result: "failure",
    });
  });

  test("an unreadable value blocks it, and leaving it out moves the rest and names what was left", async () => {
    const secret = randomUUID();
    await fileWithUnreadable(secret);
    const chef = await signIn(CHEF);

    const blocked = await decide({ action: "approve", legacyKey: KEY, subject: "s1" });
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({
      reason: "blocked",
      claim: { state: "blocked", blockedReason: "c2 password (unopenable)" },
    });
    expect(owners()).toEqual([KEY]);
    expect((await ownerKeys()).body.keys[0].state).toBe("blocked");

    const moved = await decide({ action: "approve-without-unreadable", legacyKey: KEY, subject: "s1" });
    expect(moved.status).toBe(200);
    expect(moved.body.omitted).toEqual(["c2 password (unopenable)"]);
    openBrowser(chef);
    const { password: _password, ...bare } = connection("c2", "");
    expect((await readStorage()).body.connections).toMatchObject([connection("c1", secret), bare]);
    expect(ownerEvents()).toEqual([
      event("approve", "owner_rows_blocked", { owner: "sub:s1", result: "failure" }),
      event("approve-without-unreadable", "owner_rows_moved", {
        owner: "sub:s1",
        omitted: "c2 password (unopenable)",
      }),
    ]);
  });

  test("values left out that do not fit one audit field are named over several events of one correlation", async () => {
    await fileUnder(KEY, randomUUID());
    await signIn(CHEF);
    const provider = (await store()) as SealedStorageProvider;
    const real = provider.moveOwnerRows.bind(provider);
    const names = Array.from(
      { length: 12 },
      (_, index) => `connection-${index}-${"x".repeat(20)} password (unopenable)`,
    );
    const move = spyOn(provider, "moveOwnerRows").mockImplementation(async (wanted) => ({
      ...(await real(wanted)),
      omitted: names,
    }));
    try {
      await decide({ action: "approve-without-unreadable", legacyKey: KEY, subject: "s1" });
    } finally {
      move.mockRestore();
    }
    const events = ownerEvents();
    expect(events.length).toBeGreaterThan(1);
    expect(events.map(({ omitted }) => omitted).join(", ")).toBe(names.join(", "));
    expect(new Set(events.map(({ correlationId }) => correlationId)).size).toBe(1);
    expect(events[0].correlationId).toEqual(expect.any(String));
  });

  test("a decision stands when the audit sink fails, and the failure is logged", async () => {
    await fileUnder(KEY, randomUUID());
    await signIn(CHEF);
    const error = spyOn(logger, "error").mockImplementation(() => {});
    const real = audit.emitAuditEvent;
    const emit = spyOn(audit, "emitAuditEvent").mockImplementation((entry) => {
      if (entry.type === "storage_owner_claim") throw new Error("sink gone");
      return real(entry);
    });
    try {
      expect((await decide({ action: "approve", legacyKey: KEY, subject: "s1" })).status).toBe(200);
      expect(error.mock.calls.map(([message]) => message)).toEqual([
        "Failed to record storage_owner_claim audit event",
      ]);
    } finally {
      emit.mockRestore();
      error.mockRestore();
    }
    expect(owners()).toEqual(["sub:s1"]);
  });
});

describe("control 1.14: reject and delete", () => {
  test("a rejected user starts with nothing, and the rows are then an administrator's to delete", async () => {
    await fileUnder(KEY, randomUUID());
    const other = await signIn(OTHER);
    const rejected = await decide({ action: "reject", legacyKey: KEY, subject: "s2" });
    expect([rejected.status, rejected.body.claim.state, rejected.body.claim.decidedBy]).toEqual([
      200,
      "refused",
      ADMIN,
    ]);
    openBrowser(other);
    expect(await readStorage()).toMatchObject({ status: 200, body: {} });
    expect((await ownerKeys()).body.keys[0]).toMatchObject({ legacyKey: KEY, state: "unclaimed" });

    expect((await decide({ action: "delete", legacyKey: KEY })).body).toEqual({ deleted: 1 });
    expect(owners()).toEqual([]);
    expect(ownerEvents()).toEqual([
      event("reject", "owner_claim_rejected", { owner: "sub:s2" }),
      event("delete", "owner_rows_deleted"),
    ]);
  });

  test("a body that is no decision is 400 and changes nothing, a subject's own key among them", async () => {
    await fileUnder("sub:s1", randomUUID());
    for (const body of [
      [],
      {},
      { action: "approve", legacyKey: KEY },
      { action: "approve", legacyKey: KEY, subject: 7 },
      { action: "approve", subject: "s1" },
      { action: "move", legacyKey: KEY, subject: "s1" },
      { action: "delete", legacyKey: "" },
      { action: "delete", legacyKey: "sub:s1" },
    ]) {
      expect([body, (await decide(body)).status]).toEqual([body, 400]);
    }
    expect(owners()).toEqual(["sub:s1"]);
  });
});

describe("control 1.14: approve-uncontested", () => {
  test("moves each key one user alone offered for, and leaves the rest for a decision by name", async () => {
    const secret = randomUUID();
    await fileUnder(KEY, secret);
    await fileUnder("shared", secret);
    await fileUnder("two-a", secret);
    await fileUnder("two-b@example.test", secret);
    await fileUnder("nobody", secret);
    const chef = await signIn(CHEF);
    await signIn({ sub: "s3", preferred_username: "shared" });
    await signIn({ sub: "s4", preferred_username: "shared" });
    await signIn({ sub: "s5", preferred_username: "two-a", email: "two-b@example.test" });

    const { status, body } = await decide({ action: "approve-uncontested" });
    expect([status, body]).toEqual([200, { results: [{ legacyKey: KEY, subject: "s1", outcome: "moved" }] }]);
    openBrowser(chef);
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
    expect(owners()).toEqual(["nobody", "shared", "sub:s1", "two-a", "two-b@example.test"]);
    expect(ownerEvents()).toEqual([event("approve", "owner_rows_moved", { owner: "sub:s1" })]);
  });

  test("a key that blocks or that another decision reached first is answered, and the others still move", async () => {
    const secret = randomUUID();
    await fileWithUnreadable(secret);
    await fileUnder("dbadmin", secret);
    await fileUnder("ops", secret);
    await signIn(CHEF);
    await signIn({ sub: "s3", preferred_username: "dbadmin" });
    await signIn({ sub: "s4", preferred_username: "ops" });
    const provider = (await store()) as SealedStorageProvider;
    const real = provider.moveOwnerRows.bind(provider);
    const move = spyOn(provider, "moveOwnerRows").mockImplementation(async (wanted) => {
      if (wanted.legacyKey === "dbadmin") throw new OwnerClaimConflict("contested");
      return real(wanted);
    });
    try {
      expect((await decide({ action: "approve-uncontested" })).body.results).toEqual([
        { legacyKey: KEY, subject: "s1", outcome: "blocked" },
        { legacyKey: "dbadmin", subject: "s3", outcome: "conflict", reason: "contested" },
        { legacyKey: "ops", subject: "s4", outcome: "moved" },
      ]);
    } finally {
      move.mockRestore();
    }
    expect(ownerEvents().map(({ target, reason, result }) => [target, reason, result])).toEqual([
      [KEY, "owner_rows_blocked", "failure"],
      ["dbadmin", "owner_claim_conflict", "failure"],
      ["ops", "owner_rows_moved", "success"],
    ]);
  });
});

describe("control 1.14: the audit line of an owner decision", () => {
  test("the stdout audit line carries the subject's key and what was left out", () => {
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((line: string) => void lines.push(line));
    try {
      audit.emitAuditEvent({
        type: "storage_owner_claim",
        action: "approve-without-unreadable",
        target: KEY,
        user: ADMIN,
        result: "success",
        reason: "owner_rows_moved",
        owner: "sub:s1",
        omitted: "c2 password (unopenable)",
      });
    } finally {
      log.mockRestore();
    }
    expect(JSON.parse(lines[0])).toMatchObject({
      event: "storage_owner_claim",
      reason: "owner_rows_moved",
      owner: "sub:s1",
      omitted: "c2 password (unopenable)",
    });
  });
});
