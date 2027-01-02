/**
 * The one wait of the start for the server store (src/lib/provider-install/newest-set.ts): what the newest version of
 * the provider set is, asked for 35 seconds in all. The clock is stepped (tests/helpers/stepped-clock.ts); the last
 * block asks a real PostgreSQL driver and a real SQLite store.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { logger } from "@/lib/logger";
import { newestSetAtBoot, readNewestSet, STORE_WAIT_MS } from "@/lib/provider-install/newest-set";
import type { NewestSet } from "@/lib/provider-install/stored-set";
import { choiceDocument, providerSetDigest } from "@/lib/provider-install/set";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";
import { setVersionFromRow } from "@/lib/storage/provider-set-row";
import type { ProviderSetVersion } from "@/lib/storage/types";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";
import { steppedClock } from "../../../helpers/stepped-clock";

const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const SET = { schema: "libredb.provider-set/1", catalog: { version: "1.1.0", integrity: INTEGRITY }, packages: [] };
const CHOICE = choiceDocument({
  catalog: null,
  packages: [],
  choice: [{ package: "@acme/provider-ledger", inUse: true }],
});

/** The columns of a version as a driver hands them over. */
function columns(document: string, changes: Record<string, unknown> = {}) {
  let digest = "0".repeat(64);
  try {
    digest = providerSetDigest(JSON.parse(document));
  } catch {
    // Text that is not JSON has no digest.
  }
  const row = { version: 4, digest, author: "admin", action: "choose", subject: "x", created_at: "t", document };
  return { ...row, ...changes } as Parameters<typeof setVersionFromRow>[0];
}

let warn: ReturnType<typeof spyOn>;
beforeEach(() => {
  warn = spyOn(logger, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

/** What the start learns from a store that answers `read`, which is handed the clock and the number of the attempt. */
async function waited(
  read: (clock: ReturnType<typeof steppedClock>, attempt: number) => Promise<ProviderSetVersion | null>,
) {
  const clock = steppedClock();
  const startedAt: number[] = [];
  const store = {
    readDesiredProviderSet: () => {
      startedAt.push(clock.seconds());
      return read(clock, startedAt.length);
    },
  };
  const newest: NewestSet = await clock.until(readNewestSet({ store: async () => store, after: clock.after }));
  return { newest, startedAt, seconds: clock.seconds(), waiting: clock.waiting(), clock };
}

const refuse = async (): Promise<never> => {
  throw new Error("connect ECONNREFUSED");
};
const hang = () => new Promise<never>(() => {});

describe("how long the start waits", () => {
  test("a store that answers is asked once, and no timer is left", async () => {
    const { newest, startedAt, seconds, waiting } = await waited(async () => null);
    expect(newest).toEqual({ kind: "none" });
    expect([startedAt, seconds, waiting]).toEqual([[0], 0, 0]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("a store that refuses is asked at 0, 1, 3, 7, 15, 23 and 31 seconds, each failure is logged, and the wait ends at 35", async () => {
    const { newest, startedAt, seconds, waiting } = await waited(refuse);
    expect(newest).toEqual({
      kind: "unreadable",
      attempts: 7,
      sentence: "the server store could not be read in 35 s, over 7 attempts: connect ECONNREFUSED",
    });
    expect(STORE_WAIT_MS).toBe(35_000);
    expect([startedAt, seconds, waiting]).toEqual([[0, 1, 3, 7, 15, 23, 31], 35, 0]);
    expect(warn.mock.calls).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((attempt) => [
        "The server store could not be read at start",
        { route: "provider-boot", attempt, error: "connect ECONNREFUSED" },
      ]),
    );
  });

  test("a store that never answers is asked once and given up at 35 seconds", async () => {
    const { newest, startedAt, seconds, waiting } = await waited(hang);
    expect(newest).toEqual({
      kind: "unreadable",
      attempts: 1,
      sentence: "the server store could not be read in 35 s, over 1 attempt: it did not answer",
    });
    expect([startedAt, seconds, waiting]).toEqual([[0], 35, 0]);
  });

  test("a store that cannot even be opened in time is given up the same way", async () => {
    const clock = steppedClock();
    const newest = await clock.until(readNewestSet({ store: hang, after: clock.after }));
    expect(newest).toMatchObject({ kind: "unreadable", attempts: 1 });
    expect([clock.seconds(), clock.waiting()]).toEqual([35, 0]);
  });

  test("two refusals and then silence end at 35 seconds, naming the last error", async () => {
    const { newest, startedAt, seconds, waiting } = await waited((_, attempt) => (attempt < 3 ? refuse() : hang()));
    expect(newest).toMatchObject({
      attempts: 3,
      sentence: "the server store could not be read in 35 s, over 3 attempts: connect ECONNREFUSED",
    });
    expect([startedAt, seconds, waiting]).toEqual([[0, 1, 3], 35, 0]);
  });

  test("two refusals and then an answer end with the answer", async () => {
    const { newest, seconds, waiting } = await waited((_, attempt) => (attempt < 3 ? refuse() : Promise.resolve(null)));
    expect([newest.kind, seconds, waiting]).toEqual(["none", 3, 0]);
  });

  test("an answer after 34 seconds is taken", async () => {
    const row = setVersionFromRow(columns(CHOICE.document));
    const { newest, seconds, waiting } = await waited(
      (clock) => new Promise((answer) => clock.after(34_000, () => answer(row))),
    );
    expect([newest.kind, seconds, waiting]).toEqual(["read", 34, 0]);
  });

  test("an answer after the 35 seconds is not taken, and a failure after them is nobody's unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const record = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", record);
    try {
      for (const late of [null, new Error("late")]) {
        // oxlint-disable-next-line no-await-in-loop -- one wait after the other.
        const { newest, clock, waiting } = await waited(
          (at) => new Promise((answer, fail) => at.after(36_000, () => (late === null ? answer(late) : fail(late)))),
        );
        expect([newest.kind, waiting]).toEqual(["unreadable", 1]);
        // The one timer left is the store's own: it answers now.
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await clock.until(new Promise<void>((done) => clock.after(2000, done)));
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await new Promise((go) => setTimeout(go, 0));
      }
      expect(unhandled).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", record);
    }
  });

  test("a locked store file, whose driver blocks the process for 5 seconds, is not asked again once 35 seconds passed", async () => {
    const { newest, startedAt, seconds, waiting } = await waited(async (clock) => {
      clock.block(5000);
      throw new Error("database is locked");
    });
    expect(newest).toMatchObject({ kind: "unreadable", attempts: 4 });
    expect([startedAt, seconds, waiting]).toEqual([[0, 6, 13, 22], 35, 0]);
  });

  test("a store that rejects with no error names what it rejected with", async () => {
    const { newest } = await waited(() => Promise.reject("gone"));
    expect(newest).toMatchObject({ sentence: "the server store could not be read in 35 s, over 7 attempts: gone" });
  });
});

describe("what the newest version is", () => {
  test("a set of either form is read with its row", async () => {
    for (const [document, choice] of [
      [JSON.stringify(SET), null],
      [CHOICE.document, [{ package: "@acme/provider-ledger", inUse: true }]],
    ] as const) {
      const row = setVersionFromRow(columns(document));
      // oxlint-disable-next-line no-await-in-loop -- one wait after the other.
      const { newest } = await waited(async () => row);
      expect(newest).toMatchObject({ kind: "read", row, content: { packages: [], choice } });
    }
  });

  const refused: [string, ReturnType<typeof columns>, string | null, string[]][] = [
    [
      "an action this version does not know",
      columns(CHOICE.document, { action: "pin" }),
      null,
      ['set-row: provider_set_versions row 4 has action "pin", which this version does not know'],
    ],
    [
      "a version that is no positive integer",
      columns(CHOICE.document, { version: 0 }),
      null,
      ["set-row: provider_set_versions row 0: version is 0"],
    ],
    ["text that is not JSON", columns("{"), "0".repeat(64), ["set-shape: stored set version 4 at /: not-json"]],
    [
      "text that is not well-formed Unicode",
      columns(`${CHOICE.document}\uD800`),
      "0".repeat(64),
      ["set-shape: stored set version 4 at /: not-json"],
    ],
    [
      "a digest that is not its document's",
      columns(CHOICE.document, { digest: "f".repeat(64) }),
      "f".repeat(64),
      ["set-digest: stored set version 4 at /: value-not-allowed"],
    ],
    [
      "a later form",
      columns(JSON.stringify({ ...SET, schema: "libredb.provider-set/3" })),
      providerSetDigest({ ...SET, schema: "libredb.provider-set/3" }),
      ["set-shape: stored set version 4 at /schema: value-not-allowed"],
    ],
    [
      "a set the strict reader refuses",
      columns(JSON.stringify({ ...SET, note: 1, packages: {} })),
      providerSetDigest({ ...SET, note: 1, packages: {} }),
      [
        "set-shape: stored set version 4 at /note: unknown-key",
        "set-shape: stored set version 4 at /packages: wrong-type",
      ],
    ],
    [
      "a choice the strict reader refuses",
      columns(JSON.stringify({ ...JSON.parse(CHOICE.document), choice: [] })),
      providerSetDigest({ ...JSON.parse(CHOICE.document), choice: [] }),
      ["set-shape: stored set version 4 at /choice: too-few"],
    ],
  ];

  test.each(refused)("%s is refused with its rules and not asked for again", async (_name, row, digest, rules) => {
    const { newest, startedAt, seconds, waiting } = await waited(async () => setVersionFromRow(row));
    if (newest.kind !== "refused") throw new Error(`The version is ${newest.kind}`);
    expect([newest.version, newest.digest]).toEqual([Number(row.version), digest]);
    expect(newest.refusals.map(({ rule, sentence }) => `${rule}: ${sentence}`)).toEqual(rules);
    expect([startedAt, seconds, waiting]).toEqual([[0], 0, 0]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("at start, over a real driver", () => {
  const KEYS = [
    "STORAGE_PROVIDER",
    "STORAGE_SQLITE_PATH",
    "STORAGE_POSTGRES_URL",
    "STORAGE_POSTGRES_SCHEMA",
    "LIBREDB_ENABLED_PROVIDERS",
    "GOVERNANCE_SOURCE",
  ];
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const scratch = scratchDirectory("libredb-newest-set-");

  beforeEach(async () => {
    await closeStorageProvider();
    for (const key of KEYS) delete process.env[key];
    process.env.STORAGE_SQLITE_PATH = path.join(scratch, "store.db");
  });
  afterAll(async () => {
    await closeStorageProvider();
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    removeScratch(scratch);
  });

  test("a PostgreSQL that is not there is named as its driver names it, and no text holds the password", async () => {
    const word = randomBytes(12).toString("hex");
    process.env.STORAGE_PROVIDER = "postgres";
    process.env.STORAGE_POSTGRES_URL = `postgresql://studio:${word}@127.0.0.1:1/studio?sslmode=disable`;
    // The attempts are the driver's own, so the pauses end at once, and the third one ends the wait.
    let end = () => {};
    let pauses = 0;
    const after = (ms: number, run: () => void) => {
      if (ms === STORE_WAIT_MS) end = run;
      else if (++pauses === 3) end();
      else run();
      return () => {};
    };
    const store = async () => (await getStorageProvider())!;
    const newest = await readNewestSet({ store, after });
    expect(newest).toEqual({
      kind: "unreadable",
      attempts: 3,
      sentence: "the server store could not be read in 35 s, over 3 attempts: connect ECONNREFUSED 127.0.0.1:1",
    });
    expect(warn.mock.calls.map(([, context]: unknown[]) => (context as { error: string }).error)).toEqual([
      "connect ECONNREFUSED 127.0.0.1:1",
      "connect ECONNREFUSED 127.0.0.1:1",
      "connect ECONNREFUSED 127.0.0.1:1",
    ]);
    expect(JSON.stringify([newest, warn.mock.calls])).not.toContain(word);
  });

  test("a store that lacks its own setting is asked once and not waited for, since asking again gives it none", async () => {
    process.env.STORAGE_PROVIDER = "postgres";
    const clock = steppedClock();
    const store = async () => (await getStorageProvider())!;
    expect(await clock.until(readNewestSet({ store, after: clock.after }))).toEqual({
      kind: "unreadable",
      attempts: 1,
      sentence: "the server store cannot be read: STORAGE_POSTGRES_URL is required when STORAGE_PROVIDER=postgres",
    });
    expect([clock.seconds(), clock.waiting()]).toEqual([0, 0]);
    expect(warn.mock.calls.length).toBe(1);
  });

  test("the store is asked where it decides the engines, and for the installer where the variable does", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    expect(await newestSetAtBoot(false)).toEqual({ kind: "none" });
    await (await getStorageProvider())!.saveProviderSet({
      baseVersion: 0,
      ...CHOICE,
      author: "admin",
      action: "choose",
      subject: "1 of 1 engines",
      now: new Date().toISOString(),
    });
    expect(await newestSetAtBoot(false)).toMatchObject({ kind: "read", row: { version: 1, digest: CHOICE.digest } });
    process.env.LIBREDB_ENABLED_PROVIDERS = "ledger";
    expect(await newestSetAtBoot(true)).toMatchObject({ kind: "read", row: { version: 1 } });
  });

  test("the store is not asked where something else decides: the variable, governance or browser storage", async () => {
    const asked = async (environment: Record<string, string>) => {
      await closeStorageProvider();
      for (const key of KEYS) delete process.env[key];
      // A store that cannot be opened: asking it would take the whole wait.
      Object.assign(process.env, { STORAGE_SQLITE_PATH: scratch }, environment);
      return newestSetAtBoot(false);
    };
    expect(await asked({ STORAGE_PROVIDER: "sqlite", LIBREDB_ENABLED_PROVIDERS: "ledger" })).toBeNull();
    expect(await asked({ STORAGE_PROVIDER: "sqlite", LIBREDB_ENABLED_PROVIDERS: " , " })).toBeNull();
    expect(await asked({ STORAGE_PROVIDER: "sqlite", GOVERNANCE_SOURCE: "postgres" })).toBeNull();
    expect(await asked({ STORAGE_PROVIDER: "local" })).toBeNull();
    expect(await asked({})).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  test("a blank variable is no variable, so the store is asked", async () => {
    Object.assign(process.env, { STORAGE_PROVIDER: "sqlite", LIBREDB_ENABLED_PROVIDERS: " " });
    process.env.STORAGE_SQLITE_PATH = path.join(scratch, "blank.db");
    expect(await newestSetAtBoot(false)).toEqual({ kind: "none" });
  });
});
