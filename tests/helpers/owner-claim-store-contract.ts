/**
 * The owner claim storage contract (`OwnerClaimStore` and `SealedStorageProvider.moveOwnerRows` in
 * src/lib/storage/types.ts), written once for both engines.
 *
 * Framework-neutral on purpose, like ./provider-set-store-contract.ts: plain async functions over a store factory,
 * asserting with node:assert/strict only, so tests/unit/lib/storage/providers/sqlite-owner-claims.test.ts runs each case
 * under bun:test and tests/live/owner-claim-store-postgres.ts runs the identical list against a real PostgreSQL. Each
 * case opens its own store behind the credential decorator, with every `user_storage` and `storage_owner_claims` row
 * removed and version 1 recorded as retired. The caller sets the storage encryption key.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  type OwnerClaimOffer,
  OwnerClaimConflict,
  type OwnerClaimConflictReason,
  type OwnerRowsMove,
  type SealedStorageProvider,
  type StoredOwnerClaim,
} from "@/lib/storage/types";
import type { DatabaseConnection } from "@/lib/types";
import { sealVersionOne } from "./storage-envelope-v1";

export interface OwnerClaimContractStore {
  provider: SealedStorageProvider;
  /** Another provider on the same store, over its own connection, closed with the store. */
  peer(): Promise<SealedStorageProvider>;
  /** Run one statement past the provider, as a writer outside Studio would, and return its rows. */
  sql(statement: string): Promise<Record<string, unknown>[]>;
  /** Insert one row into `table` as given, past the provider. */
  insertRaw(table: string, row: Record<string, string | null>): Promise<void>;
  close(): Promise<void>;
}

export interface OwnerClaimContractCase {
  name: string;
  run(open: () => Promise<OwnerClaimContractStore>): Promise<void>;
}

const T0 = "2026-12-16T00:00:00.000Z";
const T1 = "2026-12-16T00:10:00.000Z";
const ADMIN = "admin@example.test";
const CHEF = "chef@example.test";
const SOUS = "sous-chef";

function offer(fields: Partial<OwnerClaimOffer> = {}): OwnerClaimOffer {
  return {
    legacyKey: CHEF,
    issuer: "https://idp.example.test/realms/kitchen",
    subject: "s1",
    displayName: "Chef",
    evidence: "verified-email",
    offeredAt: T0,
    ...fields,
  };
}

function pending(fields: Partial<OwnerClaimOffer> = {}): StoredOwnerClaim {
  return { ...offer(fields), state: "pending", blockedReason: null, decidedAt: null, decidedBy: null };
}

function move(fields: Partial<OwnerRowsMove> = {}): OwnerRowsMove {
  return {
    legacyKey: CHEF,
    subject: "s1",
    decidedAt: T1,
    decidedBy: ADMIN,
    onlyUncontested: false,
    omitUnreadable: false,
    ...fields,
  };
}

function connection(id: string, fields: Record<string, unknown> = {}): DatabaseConnection {
  return {
    id,
    name: id,
    type: "postgres",
    host: "db.example.test",
    port: 5432,
    ...fields,
  } as unknown as DatabaseConnection;
}

async function refusedAs(write: Promise<unknown>, reason: OwnerClaimConflictReason): Promise<void> {
  await assert.rejects(write, (error: unknown) => error instanceof OwnerClaimConflict && error.reason === reason);
}

/** Every user_storage row, as stored. */
function rowsOf(store: OwnerClaimContractStore): Promise<Record<string, unknown>[]> {
  return store.sql("SELECT user_id, collection, data, updated_at FROM user_storage ORDER BY user_id, collection");
}

/** Run `act` and check that it changed no user_storage row and no claim. */
async function changesNothing(store: OwnerClaimContractStore, act: () => Promise<void>): Promise<void> {
  const before = [await rowsOf(store), await store.provider.listOwnerClaims()];
  await act();
  assert.deepEqual([await rowsOf(store), await store.provider.listOwnerClaims()], before);
}

function putConnections(store: OwnerClaimContractStore, owner: string, data: string): Promise<void> {
  return store.insertRaw("user_storage", { user_id: owner, collection: "connections", data, updated_at: T0 });
}

async function withStore(
  open: () => Promise<OwnerClaimContractStore>,
  run: (store: OwnerClaimContractStore) => Promise<void>,
): Promise<void> {
  const store = await open();
  try {
    await run(store);
  } finally {
    await store.close();
  }
}

/** Each stored connections row that moves nothing, with the reason the claim then reads. `secret` is in every one. */
const BLOCKED_ROWS: { name: string; data(secret: string): string; reason: string }[] = [
  {
    name: "a sealed value that does not open for the earlier key",
    data: (secret) =>
      JSON.stringify([
        connection("c1", { password: `v2:AAAAAAAAAAAAAAAA:${Buffer.from(secret).toString("base64url")}` }),
      ]),
    reason: "c1 password (unopenable)",
  },
  {
    name: "a version 1 value and an unsealed one on a store that retired version 1",
    data: (secret) =>
      JSON.stringify([
        connection("c1", { password: sealVersionOne(secret) }),
        connection("c2", { ssl: { mode: "require", clientKey: secret } }),
      ]),
    reason: "c1 password (retired), c2 ssl.clientKey (retired)",
  },
  {
    name: "a credential that is not text, in a connection whose id is not text",
    data: (secret) => JSON.stringify([{ ...connection("c1"), id: 7, password: [secret] }]),
    reason: "7 password (not-text)",
  },
  {
    name: "a connection of an engine the server does not serve",
    data: (secret) => JSON.stringify([connection("c1", { type: "unserved-engine", engineToken: secret })]),
    reason: "c1 engineToken (engine-unserved)",
  },
  {
    name: "a connection no sealed value can be bound to, named by its place in the list",
    data: (secret) => {
      let deep: unknown = secret;
      for (let level = 0; level < 40; level += 1) deep = [deep];
      return JSON.stringify([connection("c1"), { ...connection("c2"), id: deep }]);
    },
    reason: "connections[1] (unbindable)",
  },
  {
    name: "a connections row that does not parse",
    data: (secret) => `[{"password":"${secret}"`,
    reason: "the connections row does not parse as JSON",
  },
  {
    name: "a connections row that is no list",
    data: (secret) => JSON.stringify({ password: secret }),
    reason: "the connections row is not a list",
  },
];

export const OWNER_CLAIM_STORE_CONTRACT: OwnerClaimContractCase[] = [
  {
    name: "an empty store holds no owner key and no claim",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        assert.deepEqual(await provider.listOwnerKeys(), []);
        assert.deepEqual(await provider.listOwnerClaims(), []);
        assert.deepEqual(await provider.readOwnerClaims("s1"), []);
        assert.equal(await provider.deleteOwnerRows(CHEF), 0);
      }),
  },
  {
    name: "owner keys are listed with their collections and the time of their last write",
    run: (open) =>
      withStore(open, async (store) => {
        await store.insertRaw("user_storage", {
          user_id: CHEF,
          collection: "history",
          data: "[]",
          updated_at: "2026-12-01 10:00:00",
        });
        await store.insertRaw("user_storage", {
          user_id: CHEF,
          collection: "connections",
          data: "[]",
          updated_at: "2026-11-01 10:00:00",
        });
        await store.insertRaw("user_storage", {
          user_id: "sub:s9",
          collection: "history",
          data: "[]",
          updated_at: T0,
        });
        assert.deepEqual(await store.provider.listOwnerKeys(), [
          { key: CHEF, collections: ["connections", "history"], updatedAt: "2026-12-01T10:00:00.000Z" },
          { key: "sub:s9", collections: ["history"], updatedAt: T0 },
        ]);
      }),
  },
  {
    name: "an offer is recorded as pending only for an earlier key that has rows",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.setCollection(CHEF, "history", []);
        await provider.recordOwnerClaims([offer(), offer({ legacyKey: SOUS, evidence: "username" })]);
        assert.deepEqual(await provider.listOwnerClaims(), [pending()]);
        assert.deepEqual(await provider.readOwnerClaims("s1"), [pending()]);
        assert.deepEqual(await provider.readOwnerClaims("s2"), []);
      }),
  },
  {
    name: "a repeated offer refreshes an undecided claim and leaves a refused one as it was decided",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.setCollection(CHEF, "history", []);
        await provider.recordOwnerClaims([offer({ evidence: "unverified-email", displayName: "Old" })]);
        await provider.recordOwnerClaims([offer({ offeredAt: T1 })]);
        assert.deepEqual(await provider.listOwnerClaims(), [pending({ offeredAt: T1 })]);
        const refused = await provider.refuseOwnerClaim({
          legacyKey: CHEF,
          subject: "s1",
          decidedAt: T1,
          decidedBy: ADMIN,
        });
        await provider.recordOwnerClaims([offer({ displayName: "Again" })]);
        assert.deepEqual(await provider.listOwnerClaims(), [refused]);
      }),
  },
  {
    name: "a subject's own key is never offered nor deleted, and an offer list that names one records nothing",
    run: (open) =>
      withStore(open, async (store) => {
        await store.provider.setCollection(CHEF, "history", []);
        await store.provider.setCollection("sub:s9", "history", []);
        await changesNothing(store, async () => {
          await assert.rejects(
            store.provider.recordOwnerClaims([offer(), offer({ legacyKey: "sub:s9" })]),
            /"sub:s9" is the key of a provider subject/,
          );
          await assert.rejects(store.provider.deleteOwnerRows("sub:s9"), /"sub:s9" is the key of a provider subject/);
        });
      }),
  },
  {
    name: "a move files every row under the subject, where each credential opens, and settles every claim on the key",
    run: (open) =>
      withStore(open, async (store) => {
        const { provider } = store;
        const list = [
          connection("c1", { password: randomUUID(), ssl: { mode: "require", clientKey: randomUUID() } }),
          connection("c2", { sshTunnel: { enabled: true, host: "bastion", passphrase: randomUUID() } }),
          connection("c3"),
          "not a connection" as unknown as DatabaseConnection,
        ];
        await provider.setCollection(CHEF, "connections", list);
        await provider.setCollection(CHEF, "dismissed_seeds", ["seed-1"]);
        await provider.setCollection(SOUS, "dismissed_seeds", ["seed-2"]);
        const before = await rowsOf(store);
        await provider.recordOwnerClaims([offer(), offer({ subject: "s2" }), offer({ subject: "s3" })]);
        const rejected = await provider.refuseOwnerClaim({
          legacyKey: CHEF,
          subject: "s3",
          decidedAt: T0,
          decidedBy: "other-admin",
        });
        const { claim: moved, omitted } = await provider.moveOwnerRows(move());
        assert.deepEqual(omitted, []);
        const decided = { blockedReason: null, decidedAt: T1, decidedBy: ADMIN };
        assert.deepEqual(moved, { ...offer(), state: "moved", ...decided });
        assert.deepEqual(await provider.listOwnerClaims(), [
          moved,
          { ...offer({ subject: "s2" }), state: "refused", ...decided },
          rejected,
        ]);
        assert.deepEqual(await provider.getAllData("sub:s1"), { connections: list, dismissed_seeds: ["seed-1"] });
        assert.deepEqual(await provider.getAllData(CHEF), {});
        assert.deepEqual(await provider.getAllData(SOUS), { dismissed_seeds: ["seed-2"] });
        // The move is not an edit: each row keeps the time of its last write.
        const times = (rows: Record<string, unknown>[], owner: string) =>
          rows.filter((row) => row.user_id === owner).map((row) => [row.collection, row.updated_at]);
        assert.deepEqual(times(await rowsOf(store), "sub:s1"), times(before, CHEF));
      }),
  },
  {
    name: "rows with no connections row among them move, with no administrator named",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.setCollection(CHEF, "dismissed_seeds", ["seed-1"]);
        await provider.recordOwnerClaims([offer()]);
        const { claim: moved } = await provider.moveOwnerRows(move({ decidedBy: null, onlyUncontested: true }));
        assert.deepEqual([moved.state, moved.decidedBy], ["moved", null]);
        assert.deepEqual(await provider.getAllData("sub:s1"), { dismissed_seeds: ["seed-1"] });
      }),
  },
  {
    name: "a version 1 value and an unsealed one move while the store accepts version 1, sealed for the subject",
    run: (open) =>
      withStore(open, async (store) => {
        await store.sql("DELETE FROM storage_meta");
        const accepting = await store.peer();
        const secrets = [randomUUID(), randomUUID()];
        await putConnections(
          store,
          CHEF,
          JSON.stringify([
            connection("c1", { password: sealVersionOne(secrets[0]) }),
            connection("c2", { password: secrets[1] }),
          ]),
        );
        await accepting.recordOwnerClaims([offer()]);
        assert.equal((await accepting.moveOwnerRows(move())).claim.state, "moved");
        const opened = await accepting.getCollection("sub:s1", "connections");
        assert.deepEqual(
          opened?.map((each) => each.password),
          secrets,
        );
        const [row] = await rowsOf(store);
        const stored = JSON.parse(row.data as string) as { password: string }[];
        assert.deepEqual(
          stored.map((each) => each.password.slice(0, 3)),
          ["v2:", "v2:"],
        );
      }),
  },
  ...BLOCKED_ROWS.map((blocked): OwnerClaimContractCase => ({
    name: `${blocked.name} moves nothing, and the claim reads blocked with a reason that holds no value`,
    run: (open) =>
      withStore(open, async (store) => {
        const secret = `canary-${randomUUID()}`;
        // One collection before the connections and one after them, by whatever order a store goes through them.
        await store.provider.setCollection(CHEF, "active_connection_id", "c1");
        await putConnections(store, CHEF, blocked.data(secret));
        await store.provider.setCollection(CHEF, "dismissed_seeds", ["seed-1"]);
        await store.provider.recordOwnerClaims([offer(), offer({ subject: "s2" })]);
        const before = await rowsOf(store);
        const { claim, omitted } = await store.provider.moveOwnerRows(move());
        assert.deepEqual(omitted, []);
        assert.deepEqual(claim, { ...pending(), state: "blocked", blockedReason: blocked.reason });
        assert.deepEqual(await rowsOf(store), before);
        assert.deepEqual(await store.provider.listOwnerClaims(), [claim, pending({ subject: "s2" })]);
        assert.equal(JSON.stringify(claim).includes(secret), false);
      }),
  })),
  {
    name: "a subject that has rows of its own makes no offer, and whether an owner has rows is answered by key",
    run: (open) =>
      withStore(open, async (store) => {
        const { provider } = store;
        await provider.setCollection(CHEF, "history", []);
        await provider.setCollection("sub:s1", "dismissed_seeds", []);
        await provider.recordOwnerClaims([offer(), offer({ subject: "s2" })]);
        assert.deepEqual(await provider.listOwnerClaims(), [pending({ subject: "s2" })]);
        assert.deepEqual([await provider.hasOwnerRows("sub:s1"), await provider.hasOwnerRows("sub:s2")], [true, false]);
      }),
  },
  {
    name: "a move that leaves out unreadable values keeps every record and the values that open, and names the rest",
    run: (open) =>
      withStore(open, async (store) => {
        const { provider } = store;
        const secret = randomUUID();
        const lost = `canary-${randomUUID()}`;
        await provider.setCollection(CHEF, "connections", [connection("c1", { password: secret })]);
        const [row] = await rowsOf(store);
        const [readable] = JSON.parse(row.data as string) as DatabaseConnection[];
        await store.sql("DELETE FROM user_storage");
        await putConnections(
          store,
          CHEF,
          JSON.stringify([
            readable,
            connection("c2", { password: `v2:AAAAAAAAAAAAAAAA:${Buffer.from(lost).toString("base64url")}` }),
            connection("c3", { ssl: { mode: "require", clientKey: lost } }),
            { ...connection("c4"), password: [lost] },
          ]),
        );
        await provider.recordOwnerClaims([offer()]);
        const read = (await provider.getAllData(CHEF)).connections;
        assert.equal((await provider.moveOwnerRows(move())).claim.state, "blocked");
        const { claim, omitted } = await provider.moveOwnerRows(move({ omitUnreadable: true }));
        assert.deepEqual([claim.state, claim.blockedReason], ["moved", null]);
        assert.deepEqual(omitted, ["c2 password (unopenable)", "c3 ssl.clientKey (retired)", "c4 password (not-text)"]);
        assert.deepEqual((await provider.getAllData("sub:s1")).connections, read);
        assert.equal(read?.[0].password, secret);
        assert.equal(JSON.stringify(await rowsOf(store)).includes(lost), false);
      }),
  },
  {
    name: "a record that cannot be bound, or a row that is no list, blocks a move that leaves out unreadable values too",
    run: (open) =>
      withStore(open, async (store) => {
        const secret = `canary-${randomUUID()}`;
        let deep: unknown = secret;
        for (let level = 0; level < 40; level += 1) deep = [deep];
        const rows: [string, string][] = [
          [
            JSON.stringify([
              { ...connection("c1"), password: [secret] },
              { ...connection("c2"), id: deep },
              connection("c3", { type: "unserved-engine", engineToken: secret }),
            ]),
            "connections[1] (unbindable), c3 engineToken (engine-unserved)",
          ],
          ["{}", "the connections row is not a list"],
          ["[", "the connections row does not parse as JSON"],
        ];
        for (const [data, reason] of rows) {
          // oxlint-disable-next-line no-await-in-loop -- one case at a time on one store.
          await store.sql("DELETE FROM user_storage");
          // oxlint-disable-next-line no-await-in-loop -- one case at a time on one store.
          await putConnections(store, CHEF, data);
          // oxlint-disable-next-line no-await-in-loop -- one case at a time on one store.
          await store.provider.recordOwnerClaims([offer()]);
          // oxlint-disable-next-line no-await-in-loop -- one case at a time on one store.
          const { claim, omitted } = await store.provider.moveOwnerRows(move({ omitUnreadable: true }));
          assert.deepEqual([claim.state, claim.blockedReason, omitted], ["blocked", reason, []]);
          // oxlint-disable-next-line no-await-in-loop -- one case at a time on one store.
          assert.equal((await rowsOf(store))[0].data, data);
        }
      }),
  },
  {
    name: "a blocked claim moves once its row opens, and reads no reason then",
    run: (open) =>
      withStore(open, async (store) => {
        await putConnections(store, CHEF, "[");
        await store.provider.recordOwnerClaims([offer()]);
        assert.equal((await store.provider.moveOwnerRows(move())).claim.state, "blocked");
        // A later sign-in refreshes what the offer says and not what the move found.
        await store.provider.recordOwnerClaims([offer({ displayName: "Head chef" })]);
        const [blocked] = await store.provider.listOwnerClaims();
        assert.deepEqual([blocked.state, blocked.displayName], ["blocked", "Head chef"]);
        await store.sql("UPDATE user_storage SET data = '[]'");
        const { claim: moved } = await store.provider.moveOwnerRows(move());
        assert.deepEqual([moved.state, moved.blockedReason], ["moved", null]);
      }),
  },
  {
    name: "a move with no claim, on a decided claim, or onto or from no place is refused by reason and changes nothing",
    run: (open) =>
      withStore(open, async (store) => {
        const { provider } = store;
        for (const key of [CHEF, SOUS, "pastry"]) {
          // oxlint-disable-next-line no-await-in-loop -- one row at a time.
          await provider.setCollection(key, "dismissed_seeds", [key]);
        }
        await provider.recordOwnerClaims([
          offer(),
          offer({ subject: "s2" }),
          offer({ legacyKey: SOUS }),
          offer({ legacyKey: SOUS, subject: "s4" }),
          offer({ legacyKey: "pastry", subject: "s5" }),
        ]);
        // Written by a request that read the claims before the offer was recorded.
        await provider.setCollection("sub:s4", "dismissed_seeds", []);
        await provider.moveOwnerRows(move());
        await provider.deleteOwnerRows(CHEF);
        await store.sql("DELETE FROM user_storage WHERE user_id = 'pastry'");
        await changesNothing(store, async () => {
          await refusedAs(provider.moveOwnerRows(move({ subject: "s9" })), "claim-missing");
          // The same move again, and the other subject of the key that moved.
          await refusedAs(provider.moveOwnerRows(move()), "claim-settled");
          await refusedAs(provider.moveOwnerRows(move({ subject: "s2" })), "claim-settled");
          // A subject that already received a key takes no second one.
          await refusedAs(provider.moveOwnerRows(move({ legacyKey: SOUS })), "subject-bound");
          await refusedAs(provider.moveOwnerRows(move({ legacyKey: SOUS, subject: "s4" })), "subject-has-rows");
          await refusedAs(provider.moveOwnerRows(move({ legacyKey: "pastry", subject: "s5" })), "key-empty");
        });
      }),
  },
  {
    name: "a move for an uncontested claim only is refused once another subject offered, even after a refusal",
    run: (open) =>
      withStore(open, async (store) => {
        const { provider } = store;
        await provider.setCollection(CHEF, "dismissed_seeds", []);
        await provider.recordOwnerClaims([offer(), offer({ subject: "s2" })]);
        const automatic = move({ decidedBy: null, onlyUncontested: true });
        await changesNothing(store, () => refusedAs(provider.moveOwnerRows(automatic), "contested"));
        await provider.refuseOwnerClaim({ legacyKey: CHEF, subject: "s2", decidedAt: T1, decidedBy: ADMIN });
        await changesNothing(store, () => refusedAs(provider.moveOwnerRows(automatic), "contested"));
        assert.equal((await provider.moveOwnerRows(move())).claim.state, "moved");
      }),
  },
  {
    name: "refusing a claim records who decided, and a claim is refused once",
    run: (open) =>
      withStore(open, async (store) => {
        const { provider } = store;
        await putConnections(store, CHEF, "[");
        await provider.recordOwnerClaims([offer()]);
        await provider.moveOwnerRows(move());
        const decision = { legacyKey: CHEF, subject: "s1", decidedAt: T1, decidedBy: ADMIN };
        const refused = await provider.refuseOwnerClaim(decision);
        assert.deepEqual(refused, {
          ...offer(),
          state: "refused",
          blockedReason: null,
          decidedAt: T1,
          decidedBy: ADMIN,
        });
        await changesNothing(store, async () => {
          await refusedAs(provider.refuseOwnerClaim(decision), "claim-settled");
          await refusedAs(provider.refuseOwnerClaim({ ...decision, subject: "s2" }), "claim-missing");
        });
      }),
  },
  {
    name: "the rows of an earlier key are deleted only while no claim on it waits",
    run: (open) =>
      withStore(open, async (store) => {
        const { provider } = store;
        await provider.setCollection(CHEF, "history", []);
        await provider.setCollection(CHEF, "dismissed_seeds", []);
        await provider.setCollection(SOUS, "history", []);
        await provider.recordOwnerClaims([offer()]);
        await changesNothing(store, () => refusedAs(provider.deleteOwnerRows(CHEF), "claim-open"));
        await provider.refuseOwnerClaim({ legacyKey: CHEF, subject: "s1", decidedAt: T1, decidedBy: ADMIN });
        assert.equal(await provider.deleteOwnerRows(CHEF), 2);
        assert.deepEqual(
          (await provider.listOwnerKeys()).map((each) => each.key),
          [SOUS],
        );
        assert.equal((await provider.listOwnerClaims()).length, 1);
      }),
  },
  {
    name: "rows written again under a moved key reach no other subject: a new offer is recorded as refused",
    run: (open) =>
      withStore(open, async (store) => {
        const { provider } = store;
        await provider.setCollection(CHEF, "history", []);
        await provider.recordOwnerClaims([offer()]);
        const { claim: moved } = await provider.moveOwnerRows(move());
        await provider.setCollection(CHEF, "history", []);
        await provider.recordOwnerClaims([offer({ offeredAt: T1 }), offer({ subject: "s2", offeredAt: T1 })]);
        const late = {
          ...offer({ subject: "s2", offeredAt: T1 }),
          state: "refused",
          blockedReason: null,
          decidedAt: T1,
          decidedBy: null,
        };
        assert.deepEqual(await provider.listOwnerClaims(), [moved, late]);
        await refusedAs(provider.moveOwnerRows(move({ subject: "s2" })), "claim-settled");
        assert.equal(await provider.deleteOwnerRows(CHEF), 1);
      }),
  },
  {
    name: "moves of one key to eight subjects from separate connections at once: exactly one wins",
    run: (open) =>
      withStore(open, async (store) => {
        const secret = randomUUID();
        await store.provider.setCollection(CHEF, "connections", [connection("c1", { password: secret })]);
        const providers = [store.provider, ...(await Promise.all(Array.from({ length: 7 }, () => store.peer())))];
        await store.provider.recordOwnerClaims(providers.map((_, index) => offer({ subject: `s${index}` })));
        const results = await Promise.allSettled(
          providers.map((provider, index) => provider.moveOwnerRows(move({ subject: `s${index}` }))),
        );
        const won = results.flatMap((result) => (result.status === "fulfilled" ? [result.value.claim] : []));
        assert.equal(won.length, 1);
        assert.equal(won[0].state, "moved");
        for (const result of results) {
          if (result.status === "fulfilled") continue;
          assert.ok(result.reason instanceof OwnerClaimConflict, String(result.reason));
          assert.equal(result.reason.reason, "claim-settled");
        }
        const owner = `sub:${won[0].subject}`;
        assert.deepEqual(
          (await store.provider.listOwnerKeys()).map((each) => each.key),
          [owner],
        );
        assert.equal((await store.provider.getCollection(owner, "connections"))?.[0].password, secret);
        const states = (await store.provider.listOwnerClaims()).map((claim) => claim.state).sort();
        assert.deepEqual(states, ["moved", ...Array.from({ length: 7 }, () => "refused")]);
      }),
  },
  {
    name: "moves of eight keys to one subject from separate connections at once: exactly one wins",
    run: (open) =>
      withStore(open, async (store) => {
        const providers = [store.provider, ...(await Promise.all(Array.from({ length: 7 }, () => store.peer())))];
        const keys = providers.map((_, index) => `cook-${index}`);
        for (const key of keys) {
          // oxlint-disable-next-line no-await-in-loop -- the rows exist before the moves race.
          await store.provider.setCollection(key, "dismissed_seeds", [key]);
        }
        await store.provider.recordOwnerClaims(keys.map((legacyKey) => offer({ legacyKey })));
        const results = await Promise.allSettled(
          providers.map((provider, index) => provider.moveOwnerRows(move({ legacyKey: keys[index] }))),
        );
        const won = results.flatMap((result) => (result.status === "fulfilled" ? [result.value.claim.legacyKey] : []));
        assert.equal(won.length, 1);
        for (const result of results) {
          if (result.status === "fulfilled") continue;
          assert.ok(result.reason instanceof OwnerClaimConflict, String(result.reason));
          assert.equal(result.reason.reason, "subject-bound");
        }
        assert.deepEqual(await store.provider.getAllData("sub:s1"), { dismissed_seeds: won });
        assert.deepEqual(
          (await store.provider.listOwnerKeys()).map((each) => each.key),
          [...keys.filter((key) => key !== won[0]), "sub:s1"],
        );
      }),
  },
  {
    name: "the store itself refuses a second moved claim on one key and on one subject",
    run: (open) =>
      withStore(open, async (store) => {
        const row = (legacy_key: string, subject: string) => ({
          legacy_key,
          issuer: "i",
          subject,
          display_name: "Chef",
          evidence: "subject",
          state: "moved",
          blocked_reason: null,
          offered_at: T0,
          decided_at: T0,
          decided_by: null,
        });
        await store.insertRaw("storage_owner_claims", row(CHEF, "s1"));
        await assert.rejects(store.insertRaw("storage_owner_claims", row(CHEF, "s2")), /unique/i);
        await assert.rejects(store.insertRaw("storage_owner_claims", row(SOUS, "s1")), /unique/i);
      }),
  },
  {
    name: "a claim holding an evidence or a state this version does not know is refused by name when read",
    run: (open) =>
      withStore(open, async (store) => {
        const row = {
          legacy_key: CHEF,
          issuer: "i",
          subject: "s1",
          display_name: "Chef",
          evidence: "phone",
          state: "pending",
          blocked_reason: null,
          offered_at: T0,
          decided_at: null,
          decided_by: null,
        };
        await store.insertRaw("storage_owner_claims", row);
        await assert.rejects(
          store.provider.listOwnerClaims(),
          /storage_owner_claims row chef@example\.test, s1 has evidence "phone"/,
        );
        await store.sql("UPDATE storage_owner_claims SET evidence = 'email', state = 'parked'");
        await assert.rejects(store.provider.readOwnerClaims("s1"), /has state "parked"/);
      }),
  },
];
