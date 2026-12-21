/**
 * Who an OIDC user's server storage rows belong to (docs/STORAGE.md, OIDC Users): the provider's subject alone. Each
 * row below is two accounts of one provider whose tokens share a claim an earlier release filed rows under. Through the
 * real callback, routes and store, the second account never reads what the first one saved, and the first one still
 * reads it, with its connection password, once the rules have confirmed whose rows they are.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type Claims,
  connection,
  decide,
  fileUnder,
  migrate,
  openBrowser,
  openOidcOwnerStore,
  owners,
  ownState,
  readStorage,
  saveConnections,
  signIn,
} from "../helpers/oidc-owner-store";

openOidcOwnerStore();

const ROWS: { name: string; key: string; first: Claims; other: Claims }[] = [
  {
    name: "one email with no email_verified",
    key: "chef@example.test",
    first: { sub: "sub-first", email: "chef@example.test" },
    other: { sub: "sub-other", email: "chef@example.test" },
  },
  {
    name: "one email both tokens mark verified",
    key: "pastry@example.test",
    first: { sub: "sub-first", email: "pastry@example.test", email_verified: true },
    other: { sub: "sub-other", email: "pastry@example.test", email_verified: true },
  },
  {
    name: "a preferred_username equal to the other account's subject",
    key: "f81d4fae-7dec-11d0",
    first: { sub: "f81d4fae-7dec-11d0", email: "first@example.test", email_verified: false },
    other: { sub: "sub-other", preferred_username: "f81d4fae-7dec-11d0" },
  },
  {
    name: "one preferred_username",
    key: "dbadmin",
    first: { sub: "sub-first", preferred_username: "dbadmin" },
    other: { sub: "sub-other", email: "other@example.test", email_verified: false, preferred_username: "dbadmin" },
  },
  {
    name: "an email one token marks unverified",
    key: "sous@example.test",
    first: { sub: "sub-first", email: "sous@example.test", email_verified: true },
    other: {
      sub: "sub-other",
      email: "sous@example.test",
      email_verified: false,
      preferred_username: "sous@example.test",
    },
  },
];

describe("control 1.14: rows an earlier release filed under a claim two accounts share", () => {
  for (const { name, key, first, other } of ROWS) {
    test(`${name}: only the confirmed account reads them`, async () => {
      const secret = randomUUID();
      await fileUnder(key, secret);

      const otherBrowser = await signIn(other);
      const read = await readStorage();
      expect(read.text).not.toContain(secret);
      expect([read.status, read.body.code]).toEqual([409, "STORAGE_OWNER_PENDING"]);
      expect((await saveConnections([])).status).toBe(409);
      expect((await migrate({ connections: [] })).status).toBe(409);

      const firstBrowser = await signIn(first);
      expect((await readStorage()).status).toBe(409);
      expect(owners()).toEqual([key]);

      expect((await decide({ action: "approve", legacyKey: key, subject: first.sub })).status).toBe(200);

      openBrowser(firstBrowser);
      expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
      openBrowser(otherBrowser);
      expect(await readStorage()).toMatchObject({ status: 200, body: {} });
      expect((await ownState()).body).toMatchObject({ state: "ready", claims: [{ legacyKey: key, state: "refused" }] });
    });
  }
});

describe("control 1.14: rows saved by this release", () => {
  for (const { name, first, other } of ROWS) {
    test(`${name}: each account has its own`, async () => {
      const secret = randomUUID();
      const firstBrowser = await signIn(first);
      expect((await saveConnections([connection("c1", secret)])).status).toBe(200);
      expect(owners()).toEqual([`sub:${first.sub}`]);

      await signIn(other);
      expect(await readStorage()).toMatchObject({ status: 200, body: {} });
      expect((await saveConnections([connection("c2", randomUUID())])).status).toBe(200);

      openBrowser(firstBrowser);
      expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
    });
  }
});

describe("control 1.14: rows filed under an earlier owner key", () => {
  test("a password account's rows are not read by an OIDC user whose email is ADMIN_EMAIL, and are theirs once approved", async () => {
    const secret = randomUUID();
    process.env.ADMIN_EMAIL = "ops@example.test";
    process.env.ADMIN_PASSWORD = randomUUID();
    await fileUnder("ops@example.test", secret);

    const browser = await signIn({ sub: "sub-ops", email: "ops@example.test" });
    expect(await readStorage()).toMatchObject({ status: 409, body: { code: "STORAGE_OWNER_PENDING" } });

    await decide({ action: "approve", legacyKey: "ops@example.test", subject: "sub-ops" });
    openBrowser(browser);
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
  });

  test("the subject's own earlier key moves at sign-in, and a later account named by it reads nothing", async () => {
    const secret = randomUUID();
    await fileUnder("f81d4fae-7dec-11d0", secret);

    const first = await signIn({ sub: "f81d4fae-7dec-11d0" });
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
    expect(owners()).toEqual(["sub:f81d4fae-7dec-11d0"]);

    await signIn({ sub: "sub-other", preferred_username: "f81d4fae-7dec-11d0" });
    expect(await readStorage()).toMatchObject({ status: 200, body: {} });
    openBrowser(first);
    expect((await readStorage()).body.connections).toEqual([connection("c1", secret)]);
  });
});
