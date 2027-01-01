/**
 * The provider set storage contract (`ProviderSetStore` in src/lib/storage/types.ts), written once for both engines.
 *
 * Framework-neutral on purpose, like ./passkey-store-contract.ts: plain async functions over a store factory, asserting
 * with node:assert/strict only, so tests/unit/lib/storage/providers/sqlite-provider-set.test.ts runs each case under
 * bun:test and tests/live/provider-set-store-postgres.ts runs the identical list against a real PostgreSQL. Each case
 * opens its own store, which the factory hands over with the three provider set tables and every `connections` row
 * empty.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  ProviderSetConflict,
  type ProviderSetConflictReason,
  ProviderSetRowError,
  type ProviderSetSave,
  type ServerStorageProvider,
  type StoredProviderPlan,
  type StoredReplica,
} from "@/lib/storage/types";

export interface ProviderSetContractStore {
  provider: ServerStorageProvider;
  /** Another provider on the same store, over its own connection, closed with the store. */
  peer(): Promise<ServerStorageProvider>;
  /** Insert one row into `table` as given, past the provider, as a writer outside Studio would. */
  insertRaw(table: string, row: Record<string, string | number | null>): Promise<void>;
  close(): Promise<void>;
}

export interface ProviderSetContractCase {
  name: string;
  run(open: () => Promise<ProviderSetContractStore>): Promise<void>;
}

const T0 = "2026-12-15T00:00:00.000Z";
const T1 = "2026-12-15T00:10:00.000Z";
const T2 = "2026-12-15T00:15:00.000Z";
const T3 = "2026-12-15T00:20:00.000Z";
const LATER = "2026-12-16T00:00:00.000Z";

/** A set document whose text keeps whitespace and key order, so a store that rewrote it would show. */
const DOCUMENT = '{\n  "schema": "libredb.provider-set/1",\n  "packages": [],\n  "catalog": {"version": "1.3.0"}\n}\n';

function planId(): string {
  return randomBytes(16).toString("hex");
}

function plan(fields: Partial<StoredProviderPlan> = {}): StoredProviderPlan {
  return {
    id: planId(),
    baseVersion: 0,
    document: DOCUMENT,
    digest: "a".repeat(64),
    action: "install",
    subject: "@libredb/provider-redis 0.1.4",
    report: '{"schema":"libredb.install-report/1"}',
    author: "planner@example.com",
    createdAt: T0,
    expiresAt: T2,
    ...fields,
  };
}

function save(fields: Partial<ProviderSetSave> = {}): ProviderSetSave {
  return {
    baseVersion: 0,
    document: DOCUMENT,
    digest: "a".repeat(64),
    author: "saver@example.com",
    action: "choose",
    subject: "7 of 95 engines",
    now: T1,
    ...fields,
  };
}

/** A row of `provider_set_versions` as a writer outside this version of Studio would leave it. */
function rawVersion(version: number, action: string): Record<string, string | number> {
  return {
    version,
    document: DOCUMENT,
    digest: "a".repeat(64),
    author: "a@example.com",
    action,
    subject: "x",
    created_at: T0,
  };
}

function replica(fields: Partial<StoredReplica> = {}): StoredReplica {
  return {
    replica: "studio-0",
    runningVersion: null,
    runningDigest: null,
    state: "serving",
    detail: null,
    bootedAt: T0,
    seenAt: T0,
    ...fields,
  };
}

async function refusedAs(write: Promise<unknown>, reason: ProviderSetConflictReason): Promise<void> {
  await assert.rejects(write, (error: unknown) => error instanceof ProviderSetConflict && error.reason === reason);
}

async function withStore(
  open: () => Promise<ProviderSetContractStore>,
  run: (store: ProviderSetContractStore) => Promise<void>,
): Promise<void> {
  const store = await open();
  try {
    await run(store);
  } finally {
    await store.close();
  }
}

export const PROVIDER_SET_STORE_CONTRACT: ProviderSetContractCase[] = [
  {
    name: "an empty store holds no set, no version, no plan, no replica and no connection",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        assert.equal(await provider.readDesiredProviderSet(), null);
        assert.deepEqual(await provider.listProviderSetVersions(), []);
        assert.equal(await provider.readProviderSetVersion(1), null);
        assert.equal(await provider.readProviderPlan(planId()), null);
        assert.deepEqual(await provider.listReplicas(), []);
        assert.deepEqual(await provider.listConnectionEngines(), { connections: [], unreadable: [] });
      }),
  },
  {
    name: "a plan reads back as written, its document and report byte for byte",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const written = plan({ baseVersion: 3, action: "revert" });
        await provider.writeProviderPlan(written, T0);
        assert.deepEqual(await provider.readProviderPlan(written.id), written);
      }),
  },
  {
    name: "applying a plan on base 0 writes version 1 with the applier as author at the apply's time, and deletes the plan",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const written = plan();
        await provider.writeProviderPlan(written, T0);
        const applied = await provider.applyProviderPlan({ id: written.id, author: "applier@example.com", now: T1 });
        const expected = {
          version: 1,
          digest: written.digest,
          author: "applier@example.com",
          action: written.action,
          subject: written.subject,
          createdAt: T1,
          document: DOCUMENT,
        };
        assert.deepEqual(applied, expected);
        assert.deepEqual(await provider.readDesiredProviderSet(), expected);
        assert.deepEqual(await provider.readProviderSetVersion(1), expected);
        const summary = Object.fromEntries(Object.entries(expected).filter(([key]) => key !== "document"));
        assert.deepEqual(await provider.listProviderSetVersions(), [summary]);
        assert.equal(await provider.readProviderPlan(written.id), null);
      }),
  },
  {
    name: "versions chain: an apply on base 1 writes 2, the history is newest first, and an absent version reads null",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const first = plan();
        await provider.writeProviderPlan(first, T0);
        await provider.applyProviderPlan({ id: first.id, author: "a@example.com", now: T0 });
        const second = plan({ baseVersion: 1, action: "remove", digest: "b".repeat(64) });
        await provider.writeProviderPlan(second, T0);
        await provider.applyProviderPlan({ id: second.id, author: "b@example.com", now: T1 });
        assert.deepEqual(
          (await provider.listProviderSetVersions()).map((row) => [row.version, row.action, row.author]),
          [
            [2, "remove", "b@example.com"],
            [1, "install", "a@example.com"],
          ],
        );
        assert.equal((await provider.readDesiredProviderSet())?.digest, "b".repeat(64));
        assert.equal((await provider.readProviderSetVersion(1))?.digest, "a".repeat(64));
        assert.equal(await provider.readProviderSetVersion(3), null);
      }),
  },
  {
    name: "a second plan on the same base is refused as base-moved, writes nothing and is kept",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const first = plan();
        const second = plan({ digest: "b".repeat(64) });
        await provider.writeProviderPlan(first, T0);
        await provider.writeProviderPlan(second, T0);
        await provider.applyProviderPlan({ id: first.id, author: "a@example.com", now: T1 });
        await refusedAs(provider.applyProviderPlan({ id: second.id, author: "b@example.com", now: T1 }), "base-moved");
        assert.equal((await provider.listProviderSetVersions()).length, 1);
        assert.deepEqual(await provider.readProviderPlan(second.id), second);
      }),
  },
  {
    name: "a plan whose base is above the highest version is refused as base-moved",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const ahead = plan({ baseVersion: 1 });
        await provider.writeProviderPlan(ahead, T0);
        await refusedAs(provider.applyProviderPlan({ id: ahead.id, author: "a@example.com", now: T1 }), "base-moved");
        assert.equal(await provider.readDesiredProviderSet(), null);
      }),
  },
  {
    name: "a plan is refused as plan-expired from its expiry instant on, writes nothing and is kept",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const written = plan();
        await provider.writeProviderPlan(written, T0);
        await refusedAs(
          provider.applyProviderPlan({ id: written.id, author: "a@example.com", now: T2 }),
          "plan-expired",
        );
        await refusedAs(
          provider.applyProviderPlan({ id: written.id, author: "a@example.com", now: T3 }),
          "plan-expired",
        );
        assert.equal(await provider.readDesiredProviderSet(), null);
        assert.deepEqual(await provider.readProviderPlan(written.id), written);
      }),
  },
  {
    name: "an unknown plan and a plan applied twice are refused as plan-missing",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await refusedAs(provider.applyProviderPlan({ id: planId(), author: "a@example.com", now: T0 }), "plan-missing");
        const written = plan();
        await provider.writeProviderPlan(written, T0);
        await provider.applyProviderPlan({ id: written.id, author: "a@example.com", now: T0 });
        await refusedAs(
          provider.applyProviderPlan({ id: written.id, author: "a@example.com", now: T0 }),
          "plan-missing",
        );
        assert.equal((await provider.listProviderSetVersions()).length, 1);
      }),
  },
  {
    name: "applies of plans on one base from separate connections at once: exactly one wins and the rest are base-moved",
    run: (open) =>
      withStore(open, async (store) => {
        const providers = [store.provider, ...(await Promise.all(Array.from({ length: 7 }, () => store.peer())))];
        const plans = providers.map(() => plan());
        for (const written of plans) {
          // oxlint-disable-next-line no-await-in-loop -- the plans exist before the applies race.
          await store.provider.writeProviderPlan(written, T0);
        }
        const results = await Promise.allSettled(
          providers.map((provider, index) =>
            provider.applyProviderPlan({ id: plans[index].id, author: `admin${index}@example.com`, now: T1 }),
          ),
        );
        const won = results.filter((result) => result.status === "fulfilled");
        const refused = results.filter(
          (result) =>
            result.status === "rejected" &&
            result.reason instanceof ProviderSetConflict &&
            result.reason.reason === "base-moved",
        );
        assert.equal(won.length, 1);
        assert.equal(refused.length, providers.length - 1);
        assert.deepEqual(
          (await store.provider.listProviderSetVersions()).map((row) => row.version),
          [1],
        );
      }),
  },
  {
    name: "a save from the newest version writes the next, and a save from an older one writes nothing",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const first = await provider.saveProviderSet(save({ action: "begin", subject: "first list" }));
        const expected = {
          version: 1,
          digest: "a".repeat(64),
          author: "saver@example.com",
          action: "begin",
          subject: "first list",
          createdAt: T1,
          document: DOCUMENT,
        };
        assert.deepEqual(first, expected);
        assert.deepEqual(await provider.readDesiredProviderSet(), expected);
        await refusedAs(provider.saveProviderSet(save()), "base-moved");
        await refusedAs(provider.saveProviderSet(save({ baseVersion: 2 })), "base-moved");
        assert.deepEqual(
          (await provider.listProviderSetVersions()).map((row) => row.version),
          [1],
        );
        await provider.saveProviderSet(save({ baseVersion: 1, digest: "b".repeat(64) }));
        assert.deepEqual(
          (await provider.listProviderSetVersions()).map((row) => [row.version, row.action, row.digest]),
          [
            [2, "choose", "b".repeat(64)],
            [1, "begin", "a".repeat(64)],
          ],
        );
      }),
  },
  {
    name: "two saves at once from one version: one writes the next version and the other is base-moved",
    run: (open) =>
      withStore(open, async (store) => {
        const peer = await store.peer();
        const results = await Promise.allSettled([
          store.provider.saveProviderSet(save({ author: "ada@example.com" })),
          peer.saveProviderSet(save({ author: "bob@example.com" })),
        ]);
        const won = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
        const refused = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
        assert.equal(won.length, 1);
        assert.equal(refused.length, 1);
        assert.ok(refused[0] instanceof ProviderSetConflict);
        assert.equal(refused[0].reason, "base-moved");
        const history = await store.provider.readProviderSetHistory(10);
        assert.deepEqual(history, [{ version: 1, row: won[0] }]);
      }),
  },
  {
    name: "a save and an apply at once from one version: one writes the next version and the other is base-moved",
    run: (open) =>
      withStore(open, async (store) => {
        const peer = await store.peer();
        const written = plan();
        await store.provider.writeProviderPlan(written, T0);
        const results = await Promise.allSettled([
          store.provider.applyProviderPlan({ id: written.id, author: "ada@example.com", now: T1 }),
          peer.saveProviderSet(save()),
        ]);
        const refused = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
        assert.equal(refused.length, 1);
        assert.ok(refused[0] instanceof ProviderSetConflict);
        assert.equal(refused[0].reason, "base-moved");
        assert.equal((await store.provider.listProviderSetVersions()).length, 1);
      }),
  },
  {
    name: "a save over a plan's base refuses the plan as base-moved, and the plan is kept",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const written = plan();
        await provider.writeProviderPlan(written, T0);
        const saved = await provider.saveProviderSet(save());
        await refusedAs(provider.applyProviderPlan({ id: written.id, author: "a@example.com", now: T1 }), "base-moved");
        assert.deepEqual(await provider.readDesiredProviderSet(), saved);
        assert.deepEqual(await provider.readProviderPlan(written.id), written);
      }),
  },
  {
    name: "the history gives each row by itself, newest first, at most the limit, and a row it does not know by its number",
    run: (open) =>
      withStore(open, async (store) => {
        assert.deepEqual(await store.provider.readProviderSetHistory(10), []);
        const first = await store.provider.saveProviderSet(save());
        await store.insertRaw("provider_set_versions", rawVersion(2, "pin"));
        const third = await store.provider.saveProviderSet(save({ baseVersion: 2, document: `${DOCUMENT} ` }));
        const unreadable = 'provider_set_versions row 2 has action "pin", which this version does not know';
        const expected = [
          { version: 3, row: third },
          { version: 2, unreadable },
          { version: 1, row: first },
        ];
        assert.deepEqual(await store.provider.readProviderSetHistory(3), expected);
        assert.deepEqual(await store.provider.readProviderSetHistory(2), expected.slice(0, 2));
      }),
  },
  {
    name: "writing a plan purges the plans that expired before the cutoff and keeps the rest",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const old = plan({ expiresAt: T0 });
        const atCutoff = plan({ expiresAt: T1 });
        await provider.writeProviderPlan(old, T0);
        await provider.writeProviderPlan(atCutoff, T0);
        const fresh = plan({ expiresAt: T3 });
        await provider.writeProviderPlan(fresh, T1);
        assert.equal(await provider.readProviderPlan(old.id), null);
        assert.deepEqual(await provider.readProviderPlan(atCutoff.id), atCutoff);
        assert.deepEqual(await provider.readProviderPlan(fresh.id), fresh);
      }),
  },
  {
    name: "a plan id the store holds fails the write, which purges nothing",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const old = plan({ expiresAt: T0 });
        const first = plan({ expiresAt: LATER });
        await provider.writeProviderPlan(old, T0);
        await provider.writeProviderPlan(first, T0);
        await assert.rejects(provider.writeProviderPlan({ ...first, author: "other@example.com" }, T3));
        assert.deepEqual(await provider.readProviderPlan(first.id), first);
        assert.deepEqual(await provider.readProviderPlan(old.id), old);
      }),
  },
  {
    name: "a replica row is inserted, every column replaced on the next report, listed by name and pruned by last seen",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.reportReplica(replica({ replica: "studio-1" }));
        await provider.reportReplica(replica({ replica: "studio-0" }));
        const failed = replica({
          replica: "studio-1",
          runningVersion: 2,
          runningDigest: "c".repeat(64),
          state: "install-failed",
          detail: '[{"rule":"install-registry","sentence":"The registry did not answer."}]',
          bootedAt: T1,
          seenAt: T2,
        });
        await provider.reportReplica(failed);
        assert.deepEqual(await provider.listReplicas(), [replica({ replica: "studio-0" }), failed]);
        assert.equal(await provider.pruneReplicas(T0), 0);
        assert.equal(await provider.pruneReplicas(T1), 1);
        assert.deepEqual(await provider.listReplicas(), [failed]);
      }),
  },
  {
    name: "a replica that stopped gracefully replaces its row with state stopped, read back as written",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.reportReplica(replica({ replica: "studio-0", seenAt: T1 }));
        const stopped = replica({ replica: "studio-0", state: "stopped", seenAt: T2 });
        await provider.reportReplica(stopped);
        assert.deepEqual(await provider.listReplicas(), [stopped]);
      }),
  },
  {
    name: "stored connections are listed by owner, id, name and type only, and no other field is read",
    run: (open) =>
      withStore(open, async (store) => {
        const canary = `canary-${randomBytes(8).toString("hex")}`;
        await store.insertRaw("user_storage", {
          user_id: "ada@example.com",
          collection: "connections",
          data: JSON.stringify([
            { id: "c1", name: "Orders", type: "postgres", password: canary, host: canary },
            { id: "c2", name: "Cache", type: "redis", connectionString: `v2.${canary}` },
            "not a connection",
            null,
            [canary],
            { id: 7, name: null, password: canary },
          ]),
          updated_at: T0,
        });
        await store.insertRaw("user_storage", {
          user_id: "bob@example.com",
          collection: "connections",
          data: JSON.stringify([{ id: "c3", name: "Events", type: "redis" }]),
          updated_at: T0,
        });
        await store.insertRaw("user_storage", {
          user_id: "bob@example.com",
          collection: "saved_queries",
          data: JSON.stringify([{ id: "q1", name: "Not a connection", type: "postgres" }]),
          updated_at: T0,
        });
        const listed = await store.provider.listConnectionEngines();
        // By owner, then in the order of the owner's list.
        assert.deepEqual(listed.connections, [
          { owner: "ada@example.com", id: "c1", name: "Orders", type: "postgres" },
          { owner: "ada@example.com", id: "c2", name: "Cache", type: "redis" },
          { owner: "ada@example.com", id: null, name: null, type: null },
          { owner: "bob@example.com", id: "c3", name: "Events", type: "redis" },
        ]);
        assert.deepEqual(listed.unreadable, []);
        assert.equal(JSON.stringify(listed).includes(canary), false);
      }),
  },
  {
    name: "a connections row that does not parse, or parses as no list, is named by its owner",
    run: (open) =>
      withStore(open, async (store) => {
        await store.insertRaw("user_storage", {
          user_id: "ada@example.com",
          collection: "connections",
          data: "[{not json",
          updated_at: T0,
        });
        await store.insertRaw("user_storage", {
          user_id: "bob@example.com",
          collection: "connections",
          data: '{"id":"c1","type":"redis"}',
          updated_at: T0,
        });
        const listed = await store.provider.listConnectionEngines();
        assert.deepEqual(listed.connections, []);
        assert.deepEqual(listed.unreadable, [
          { owner: "ada@example.com", reason: "not-json" },
          { owner: "bob@example.com", reason: "not-a-list" },
        ]);
      }),
  },
  {
    name: "a row holding an action, a state or a version this version does not know is refused by name when read",
    run: (open) =>
      withStore(open, async (store) => {
        await store.insertRaw("provider_set_versions", rawVersion(1, "pin"));
        await assert.rejects(store.provider.readDesiredProviderSet(), (error: unknown) => {
          assert.ok(error instanceof ProviderSetRowError);
          assert.equal(error.version, 1);
          assert.equal(error.message, 'provider_set_versions row 1 has action "pin", which this version does not know');
          return true;
        });
        await assert.rejects(store.provider.listProviderSetVersions(), /action "pin"/);
        const id = planId();
        await store.insertRaw("provider_set_plans", {
          id,
          base_version: -1,
          document: DOCUMENT,
          digest: "a".repeat(64),
          action: "install",
          subject: "x",
          report: "{}",
          author: "a@example.com",
          created_at: T0,
          expires_at: T2,
        });
        await assert.rejects(
          store.provider.readProviderPlan(id),
          new RegExp(`provider_set_plans row ${id}: base_version is -1`),
        );
        await store.insertRaw("provider_replicas", {
          replica: "studio-9",
          running_version: null,
          running_digest: null,
          state: "restarting",
          detail: null,
          booted_at: T0,
          seen_at: T0,
        });
        await assert.rejects(store.provider.listReplicas(), /provider_replicas row studio-9 has state "restarting"/);
      }),
  },
  {
    name: "a set row whose version is no positive integer is refused by its number when read, and a save from 0 is base-moved",
    run: (open) =>
      withStore(open, async (store) => {
        await store.insertRaw("provider_set_versions", rawVersion(-1, "install"));
        await assert.rejects(store.provider.readDesiredProviderSet(), (error: unknown) => {
          assert.ok(error instanceof ProviderSetRowError);
          assert.equal(error.version, -1);
          assert.equal(error.message, "provider_set_versions row -1: version is -1");
          return true;
        });
        assert.deepEqual(await store.provider.readProviderSetHistory(1), [
          { version: -1, unreadable: "provider_set_versions row -1: version is -1" },
        ]);
        await refusedAs(store.provider.saveProviderSet(save()), "base-moved");
      }),
  },
  {
    name: "a replica row whose running version is no positive integer is refused by name when read",
    run: (open) =>
      withStore(open, async (store) => {
        await store.insertRaw("provider_replicas", {
          replica: "studio-8",
          running_version: 0,
          running_digest: "c".repeat(64),
          state: "serving",
          detail: null,
          booted_at: T0,
          seen_at: T0,
        });
        await assert.rejects(store.provider.listReplicas(), /provider_replicas row studio-8: running_version is 0/);
      }),
  },
];
