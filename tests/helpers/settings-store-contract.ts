/**
 * The settings storage contract (`SettingsStore` in src/lib/storage/types.ts), written once for both engines.
 *
 * Framework-neutral on purpose, like ./provider-set-store-contract.ts: plain async functions over a store factory,
 * asserting with node:assert/strict only, so tests/unit/lib/storage/providers/sqlite-settings.test.ts runs each case
 * under bun:test and tests/live/settings-store-postgres.ts runs the identical list against a real PostgreSQL. Each case
 * opens its own store, which the factory hands over with both settings tables empty.
 *
 * The store reads neither the document nor its signature, so a document here is any text.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  HIGHEST_SETTINGS_VERSION,
  type ServerStorageProvider,
  SettingsConflict,
  type SettingsWrite,
} from "@/lib/storage/types";
import { SETTINGS_TEXT_MAX_BYTES } from "@/lib/storage/settings-row";

export interface SettingsContractStore {
  provider: ServerStorageProvider;
  /** Another provider on the same store, over its own connection, closed with the store. */
  peer(): Promise<ServerStorageProvider>;
  /** Insert one row into `table` as given, past the provider, as a writer outside Studio would. */
  insertRaw(table: string, row: Record<string, string | number>): Promise<void>;
  close(): Promise<void>;
  /** The object of the one sealed value "" under the name A, as this store writes it. */
  readonly sealedFrame: string;
}

export interface SettingsContractCase {
  name: string;
  run(open: () => Promise<SettingsContractStore>): Promise<void>;
}

/** Odd spacing, a line break and letters outside ASCII, so a store that rewrote the text would show. */
const DOCUMENT = '{ "v":1,\n  "version" : 1, "by":"zo\u00eb\u4e16@example.com"  }\n';

function write(base: number, fields: Partial<SettingsWrite> = {}): SettingsWrite {
  return {
    base,
    document: `document ${base + 1}`,
    signature: `signature ${base + 1}`,
    seal: {},
    remove: [],
    ...fields,
  };
}

async function versionsOf(provider: ServerStorageProvider): Promise<number[]> {
  return (await provider.listSettingsVersions(100)).map((row) => row.version);
}

async function withStore(
  open: () => Promise<SettingsContractStore>,
  run: (store: SettingsContractStore) => Promise<void>,
): Promise<void> {
  const store = await open();
  try {
    await run(store);
  } finally {
    await store.close();
  }
}

export const SETTINGS_STORE_CONTRACT: SettingsContractCase[] = [
  {
    name: "an empty store holds no version and no sealed row",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        assert.deepEqual(await provider.readNewestSettings(), { newest: null, sealed: {} });
        assert.deepEqual(await provider.listSettingsVersions(20), []);
        assert.equal(await provider.readSettingsVersion(1), null);
      }),
  },
  {
    name: "a version reads back byte for byte",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const signature = randomUUID();
        await provider.saveSettings(write(0, { document: DOCUMENT, signature }));
        const row = { version: 1, document: DOCUMENT, signature };
        assert.deepEqual(await provider.readNewestSettings(), { newest: row, sealed: {} });
        assert.deepEqual(await provider.listSettingsVersions(20), [row]);
        assert.deepEqual(await provider.readSettingsVersion(1), row);
      }),
  },
  {
    name: "the newest version comes with every sealed row",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.saveSettings(write(0));
        const seal = { FIRST_NAME: randomUUID(), SECOND_NAME: randomUUID() };
        await provider.saveSettings(write(1, { seal }));
        assert.deepEqual(await provider.readNewestSettings(), {
          newest: { version: 2, document: "document 2", signature: "signature 2" },
          sealed: seal,
        });
      }),
  },
  {
    name: "sealed rows with no version beside them are read",
    run: (open) =>
      withStore(open, async ({ provider, insertRaw }) => {
        const sealed = { FIRST_NAME: randomUUID(), SECOND_NAME: randomUUID() };
        for (const [name, value] of Object.entries(sealed)) {
          // oxlint-disable-next-line no-await-in-loop -- one row at a time.
          await insertRaw("settings_secrets", { name, sealed: value });
        }
        assert.deepEqual(await provider.readNewestSettings(), { newest: null, sealed });
        await provider.saveSettings(write(0, { remove: ["FIRST_NAME"] }));
        const { sealed: left } = await provider.readNewestSettings();
        assert.deepEqual(left, { SECOND_NAME: sealed.SECOND_NAME });
      }),
  },
  {
    name: "any name and a sealed value of 1 MB read back as they were saved",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const names = ["__proto__", 'a,"{}', "two\nlines", "back\\slash", "zo\u00eb\u4e16", ""];
        const entries = [...names.map((name) => [name, `{"${name}"}`]), ["LONG", "s".repeat(1_000_000)]];
        await provider.saveSettings(write(0, { seal: Object.fromEntries(entries) }));
        const { sealed } = await provider.readNewestSettings();
        assert.deepEqual(new Map(Object.entries(sealed)), new Map(entries as [string, string][]));
      }),
  },
  {
    name: "a document and a signature of the most bytes are read whole, and a longer one as an empty text",
    run: (open) =>
      withStore(open, async ({ provider, insertRaw }) => {
        const whole = "\u00eb".repeat(SETTINGS_TEXT_MAX_BYTES / 2);
        const texts = [
          [whole, whole],
          [`${whole}s`, "short"],
          ["short", `${whole}s`],
        ];
        const read = [
          [whole, whole],
          ["", "short"],
          ["short", ""],
        ];
        for (const [index, [document, signature]] of texts.entries()) {
          const version = index + 1;
          // oxlint-disable-next-line no-await-in-loop -- one version after the other.
          await insertRaw("settings_versions", { version, document, signature });
          const expected = { version, document: read[index][0], signature: read[index][1] };
          // Compared as a boolean, since a failure would print the texts.
          // oxlint-disable-next-line no-await-in-loop -- one version after the other.
          assert.ok(isDeepStrictEqual((await provider.readNewestSettings()).newest, expected), `newest ${version}`);
          // oxlint-disable-next-line no-await-in-loop -- one version after the other.
          assert.ok(isDeepStrictEqual(await provider.readSettingsVersion(version), expected), `version ${version}`);
          // oxlint-disable-next-line no-await-in-loop -- one version after the other.
          assert.ok(isDeepStrictEqual(await provider.listSettingsVersions(1), [expected]), `list ${version}`);
        }
      }),
  },
  {
    name: "sealed rows of the most bytes together are read whole, and longer ones as none",
    run: async (open) => {
      for (const over of [0, 1]) {
        // oxlint-disable-next-line no-await-in-loop -- one store at a time.
        await withStore(open, async ({ provider, sealedFrame }) => {
          const bytes = SETTINGS_TEXT_MAX_BYTES - sealedFrame.length + over;
          const sealed = "\u00eb".repeat(bytes / 2) + "s".repeat(bytes % 2);
          await provider.saveSettings(write(0, { seal: { A: sealed } }));
          const read = await provider.readNewestSettings();
          assert.equal(read.newest?.document, "document 1");
          assert.ok(isDeepStrictEqual(read.sealed, over === 0 ? { A: sealed } : {}), `${over} over the most bytes`);
        });
      }
      // Each is short, and only together are they too long.
      await withStore(open, async ({ provider }) => {
        const seal = Object.fromEntries(["A", "B", "C"].map((name) => [name, "s".repeat(400_000)]));
        await provider.saveSettings(write(0, { seal }));
        assert.deepEqual(Object.keys((await provider.readNewestSettings()).sealed), []);
      });
    },
  },
  {
    name: "a save replaces, adds and removes sealed rows with its version",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const before = { REPLACED: randomUUID(), REMOVED: randomUUID(), KEPT: randomUUID() };
        await provider.saveSettings(write(0, { seal: before }));
        const seal = { REPLACED: randomUUID(), ADDED: randomUUID() };
        await provider.saveSettings(write(1, { seal, remove: ["REMOVED", "NEVER_STORED"] }));
        const { newest, sealed } = await provider.readNewestSettings();
        assert.equal(newest?.version, 2);
        assert.deepEqual(sealed, { ...seal, KEPT: before.KEPT });
      }),
  },
  {
    name: "a name that a save both seals and removes ends removed",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.saveSettings(write(0, { seal: { STORED: randomUUID() } }));
        const seal = { STORED: randomUUID(), NEW: randomUUID() };
        await provider.saveSettings(write(1, { seal, remove: ["STORED", "NEW"] }));
        assert.deepEqual((await provider.readNewestSettings()).sealed, {});
      }),
  },
  {
    name: "a save can remove every sealed row but those it names, also rows too long to be read",
    run: (open) =>
      withStore(open, async ({ provider, insertRaw }) => {
        const odd = { "": randomUUID(), 'a,"{}': randomUUID() };
        const kept = { KEPT: randomUUID(), "k'1": randomUUID() };
        await provider.saveSettings(write(0, { seal: { ...kept, ...odd, REPLACED: randomUUID() } }));
        const seal = { REPLACED: randomUUID(), ADDED: randomUUID() };
        await provider.saveSettings(
          write(1, { seal, remove: { allBut: [...Object.keys(kept), "REPLACED", "ADDED"] } }),
        );
        assert.deepEqual((await provider.readNewestSettings()).sealed, { ...kept, ...seal });
        await insertRaw("settings_secrets", { name: "LONG", sealed: "s".repeat(SETTINGS_TEXT_MAX_BYTES) });
        assert.deepEqual((await provider.readNewestSettings()).sealed, {});
        await provider.saveSettings(write(2, { remove: { allBut: ["KEPT"] } }));
        assert.deepEqual((await provider.readNewestSettings()).sealed, { KEPT: kept.KEPT });
        await provider.saveSettings(write(3, { remove: { allBut: [] } }));
        assert.deepEqual((await provider.readNewestSettings()).sealed, {});
      }),
  },
  {
    name: "a save whose sealed row the store refuses leaves no version",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.saveSettings(write(0, { seal: { KEPT: randomUUID() } }));
        const before = await provider.readNewestSettings();
        // The column is NOT NULL, so the store refuses the second row after it took the version and the first.
        const seal = { KEPT: randomUUID(), REFUSED: null as unknown as string };
        await assert.rejects(provider.saveSettings(write(1, { seal })), /null/i);
        assert.deepEqual(await provider.readNewestSettings(), before);
        assert.deepEqual(await versionsOf(provider), [1]);
      }),
  },
  {
    name: "a save from another base writes nothing",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        const seal = { KEPT: randomUUID() };
        await provider.saveSettings(write(0, { seal }));
        await provider.saveSettings(write(1));
        const before = await provider.readNewestSettings();
        for (const base of [0, 1, 3]) {
          // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
          await assert.rejects(
            provider.saveSettings(write(base, { seal: { KEPT: randomUUID(), ADDED: randomUUID() }, remove: ["KEPT"] })),
            (error: unknown) => error instanceof SettingsConflict && error.version === 2,
          );
        }
        assert.deepEqual(await provider.readNewestSettings(), before);
        assert.deepEqual(await versionsOf(provider), [2, 1]);
      }),
  },
  {
    name: "eight saves of one base at once: one wins",
    run: (open) =>
      withStore(open, async (store) => {
        await store.provider.saveSettings(write(0));
        const providers = await Promise.all(Array.from({ length: 8 }, () => store.peer()));
        const results = await Promise.allSettled(
          providers.map((provider, index) =>
            provider.saveSettings(write(1, { document: `save ${index}`, seal: { WINNER: `save ${index}` } })),
          ),
        );
        const won = results.flatMap((result, index) => (result.status === "fulfilled" ? [index] : []));
        const refused = results.filter(
          (result) =>
            result.status === "rejected" && result.reason instanceof SettingsConflict && result.reason.version === 2,
        );
        assert.equal(won.length, 1);
        assert.equal(refused.length, 7);
        assert.deepEqual(await versionsOf(store.provider), [2, 1]);
        const { newest, sealed } = await store.provider.readNewestSettings();
        assert.equal(newest?.document, `save ${won[0]}`);
        assert.deepEqual(sealed, { WINNER: `save ${won[0]}` });
      }),
  },
  {
    name: "rows at zero and below are not read, and a save takes the store for empty",
    run: async (open) => {
      // Each number in a store of its own: beside a row at 0, the highest number is 0 whether or not -5 counts.
      for (const version of [0, -5]) {
        // oxlint-disable-next-line no-await-in-loop -- one store at a time.
        await withStore(open, async ({ provider, insertRaw }) => {
          await insertRaw("settings_versions", { version, document: "outside", signature: "outside" });
          assert.deepEqual(await provider.readNewestSettings(), { newest: null, sealed: {} });
          assert.deepEqual(await versionsOf(provider), []);
          await provider.saveSettings(write(0));
          assert.deepEqual(await versionsOf(provider), [1]);
        });
      }
    },
  },
  {
    name: "the list is newest first and bounded",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.saveSettings(write(0));
        await provider.saveSettings(write(1));
        await provider.saveSettings(write(2));
        assert.deepEqual(await provider.listSettingsVersions(2), [
          { version: 3, document: "document 3", signature: "signature 3" },
          { version: 2, document: "document 2", signature: "signature 2" },
        ]);
      }),
  },
  {
    name: "a limit or a version that is no whole number from 1 to the highest one is refused",
    run: (open) =>
      withStore(open, async ({ provider }) => {
        await provider.saveSettings(write(0));
        for (const number of [
          0,
          -1,
          1.5,
          Number.NaN,
          Infinity,
          HIGHEST_SETTINGS_VERSION + 1,
          "1" as unknown as number,
        ]) {
          // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
          await assert.rejects(provider.listSettingsVersions(number), RangeError);
          // oxlint-disable-next-line no-await-in-loop -- one refusal at a time.
          await assert.rejects(provider.readSettingsVersion(number), RangeError);
        }
        assert.equal((await provider.listSettingsVersions(HIGHEST_SETTINGS_VERSION)).length, 1);
        assert.equal(await provider.readSettingsVersion(HIGHEST_SETTINGS_VERSION), null);
      }),
  },
  {
    name: "a row at the highest number is read and refuses a save after it",
    run: (open) =>
      withStore(open, async ({ provider, insertRaw }) => {
        // The number docs/STORAGE.md tells an operator to look for, and the last one PostgreSQL's column takes.
        assert.equal(HIGHEST_SETTINGS_VERSION, 2147483647);
        const row = { version: HIGHEST_SETTINGS_VERSION, document: "outside", signature: "outside" };
        await insertRaw("settings_versions", row);
        assert.deepEqual(await provider.readNewestSettings(), { newest: row, sealed: {} });
        await assert.rejects(provider.saveSettings(write(HIGHEST_SETTINGS_VERSION)), RangeError);
        assert.deepEqual(await versionsOf(provider), [HIGHEST_SETTINGS_VERSION]);
      }),
  },
];
