/** What Admin, Settings warns about (src/lib/settings/warnings.ts): one case for each warning and what stays silent. */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bootstrapAuth, forgetAuthSecretOrigins } from "@/lib/auth-bootstrap";
import * as dataDir from "@/lib/data-dir";
import * as loader from "@/lib/seed/operator-loader";
import { settingsWarnings } from "@/lib/settings/warnings";

const ROLE = "The role in STORAGE_POSTGRES_URL is a superuser. Give the store a role of its own.";
const ROLE_UNCHECKED = "Studio could not check the rights of the role in STORAGE_POSTGRES_URL.";
const SEEDS_UNCHECKED = "Studio could not check whether a seed connection signs in with the store's role.";
const EPHEMERAL =
  "Saved settings may not survive: LIBREDB_DATA_PERSISTENCE is ephemeral. Keep the data directory on a volume that lasts, then set the variable to persistent.";
const KEY_BESIDE =
  "The key that opens the store lies in the same directory as the store. Whoever copies that directory can read the saved API key.";
const sharesRole = (name: string) =>
  `The seed connection ${name} may sign in with the store's role. Give it a role of its own.`;
const notChecked = (name: string) =>
  `Studio could not check whether the seed connection ${name} signs in with the store's role.`;

const password = randomUUID();
const environment = { ...process.env };
let seeds: Record<string, unknown>[];
let load: { mockRestore(): void };

const answering = (superuser: boolean | null) => ({ storeRoleIsSuperuser: async () => superuser });

/** The sentences for a store whose role is no superuser. */
async function sentences(store = answering(false)): Promise<string[]> {
  return (await settingsWarnings(store)).map(({ sentence }) => sentence);
}

beforeEach(() => {
  for (const name of ["LIBREDB_DATA_PERSISTENCE", "STORAGE_ENCRYPTION_KEY"]) delete process.env[name];
  process.env.STORAGE_PROVIDER = "postgres";
  process.env.STORAGE_POSTGRES_URL = `postgresql://studio:${password}@db.example.com:5432/studio?sslmode=require`;
  seeds = [];
  load = spyOn(loader, "loadOperatorSources").mockImplementation(
    async () =>
      ({
        entries: seeds.map(({ literal = false, ...connection }) => ({
          literal,
          connection: { id: "a", name: "Orders", ...connection },
        })),
      }) as unknown as loader.OperatorLoad,
  );
});

afterEach(() => {
  load.mockRestore();
  forgetAuthSecretOrigins();
  process.env = { ...environment };
});

describe("the store's role", () => {
  test("a superuser is named, another role is not", async () => {
    expect(await settingsWarnings(answering(true))).toEqual([{ id: "store-role", sentence: ROLE }]);
    expect(await settingsWarnings(answering(false))).toEqual([]);
  });

  test("a store that fails, hangs or is known not to answer was not checked", async () => {
    const unchecked = [{ id: "store-role-unchecked" as const, sentence: ROLE_UNCHECKED }];
    const failing = { storeRoleIsSuperuser: () => Promise.reject(new Error("connection refused")) };
    expect(await settingsWarnings(failing)).toEqual(unchecked);
    const hanging = { storeRoleIsSuperuser: () => new Promise<boolean>(() => undefined) };
    expect(await settingsWarnings(hanging, 20)).toEqual(unchecked);
    expect(await settingsWarnings(null)).toEqual(unchecked);
  });

  test("a store without roles has none to warn about", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    seeds = [{ host: "db.example.com", port: 5432, user: "studio" }];
    expect(await settingsWarnings(answering(null))).toEqual([]);
    expect(await settingsWarnings(null)).toEqual([]);
  });
});

describe("a seed connection", () => {
  test.each<[string, Record<string, unknown>, boolean]>([
    ["the same", { host: "db.example.com", port: 5432, user: "studio" }, true],
    ["in other letters", { host: "DB.Example.com", port: 5432, user: "Studio" }, true],
    ["without a port", { host: "db.example.com", user: "studio" }, true],
    ["as an address", { connectionString: `x://studio:${password}@DB.example.com:5432/other` }, true],
    ["as an address without a port", { connectionString: "x://studio@db.example.com/other" }, true],
    ["as an address with the user beside it", { connectionString: "x://db.example.com/other", user: "studio" }, true],
    ["with an encoded user", { connectionString: "x://%73tudio@db.example.com" }, true],
    ["another host", { host: "other.example.com", port: 5432, user: "studio" }, false],
    ["another port", { host: "db.example.com", port: 5433, user: "studio" }, false],
    ["another user", { host: "db.example.com", port: 5432, user: "app" }, false],
    ["a file", { database: "/data/a.db" }, false],
    ["an address on another host that names no user", { connectionString: "x://cache.example.com:6379" }, false],
    ["an address for another user that names its host in the query", { connectionString: "x://app@a/b?host=c" }, false],
    [
      "a user that only looks like a reference",
      { host: "db.example.com", user: "${vault:db#user}", literal: true },
      false,
    ],
  ])("%s", async (_which, connection, warned) => {
    seeds = [connection];
    expect(await sentences()).toEqual(warned ? [sharesRole("Orders")] : []);
  });

  test.each([
    ["its user in the query", "x://db.example.com:5432/other?user=studio"],
    ["another user before one in the query", "x://app@db.example.com/other?user=studio"],
    ["its host in the query", "x://studio@other.example.com/other?host=db.example.com"],
    ["its port in the query", "x://db.example.com:5433/other?port=5432"],
    ["no user", "x://db.example.com/other"],
    ["no host", "x:///other"],
    ["several hosts", "x://app@m1.example.com:27017,m2.example.com:27017/other"],
  ])("an address with %s was not checked, and is named", async (_which, connectionString) => {
    seeds = [{ connectionString }];
    expect(await settingsWarnings(answering(false))).toEqual([
      { id: "seed-role-unchecked", sentence: notChecked("Orders") },
    ]);
  });

  test("the store's own address on an IPv6 host", async () => {
    process.env.STORAGE_POSTGRES_URL = "postgresql://studio@[2001:db8::1]:5432/studio";
    seeds = [
      { name: "One", connectionString: process.env.STORAGE_POSTGRES_URL },
      { name: "Two", host: "2001:db8::1", user: "studio" },
      { name: "Three", host: "[2001:DB8::1]", user: "studio" },
      { name: "Four", connectionString: "postgresql://studio@[2001:db8::2]:5432/studio" },
    ];
    expect(await sentences()).toEqual([sharesRole("One"), sharesRole("Two"), sharesRole("Three")]);
  });

  test("a store address without a port matches any", async () => {
    process.env.STORAGE_POSTGRES_URL = "postgresql://studio@db.example.com/studio";
    seeds = [{ host: "db.example.com", port: 5433, user: "studio" }];
    expect(await sentences()).toEqual([sharesRole("Orders")]);
  });

  test("each one is named, and one that cannot be read is not passed over", async () => {
    seeds = [
      { name: "One", host: "db.example.com", user: "studio" },
      { name: "Two", connectionString: `not an address ${password}` },
      { name: "Three", connectionString: "x://%zz@db.example.com" },
      { name: "Four", host: "db.example.com", user: "${vault:secret/data/db#user}" },
      { name: "Five", host: "db.example.com", user: "studio" },
    ];
    expect(await sentences()).toEqual([
      sharesRole("One"),
      notChecked("Two"),
      notChecked("Three"),
      notChecked("Four"),
      sharesRole("Five"),
    ]);
  });

  test("sources that cannot be read, and a store address without a user, were not checked", async () => {
    process.env.STORAGE_POSTGRES_URL = "postgresql://db.example.com/studio";
    expect(await sentences()).toEqual([SEEDS_UNCHECKED]);
    process.env.STORAGE_POSTGRES_URL = "postgresql://studio@db.example.com/studio";
    load.mockRestore();
    load = spyOn(loader, "loadOperatorSources").mockRejectedValue(new Error("unreadable"));
    expect(await sentences()).toEqual([SEEDS_UNCHECKED]);
    load.mockRestore();
    load = spyOn(loader, "loadOperatorSources").mockImplementation(() => new Promise(() => undefined));
    expect((await settingsWarnings(answering(false), 20)).map(({ id }) => id)).toEqual(["seed-role-unchecked"]);
  });
});

/** Has the boot take the session secret from the environment, or make one in the bootstrap file. */
function boot(secret: string | undefined): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "libredb-warnings-"));
  const quiet = spyOn(console, "log").mockImplementation(() => undefined);
  process.env.STORAGE_SQLITE_PATH = path.join(directory, "storage.db");
  if (secret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = secret;
  bootstrapAuth();
  quiet.mockRestore();
  fs.rmSync(directory, { recursive: true });
}

test("a key beside the store it opens: only for a store that is a file, and a key the first start made", async () => {
  process.env.STORAGE_PROVIDER = "sqlite";
  expect(await settingsWarnings(null)).toEqual([]);
  boot(undefined);
  expect(await settingsWarnings(null)).toEqual([{ id: "key-beside-store", sentence: KEY_BESIDE }]);
  process.env.STORAGE_ENCRYPTION_KEY = "";
  expect(await sentences()).toEqual([KEY_BESIDE]);
  process.env.LIBREDB_DATA_PERSISTENCE = "ephemeral";
  expect(await sentences()).toEqual([KEY_BESIDE, EPHEMERAL]);
  delete process.env.LIBREDB_DATA_PERSISTENCE;

  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  expect(await sentences()).toEqual([]);
  delete process.env.STORAGE_ENCRYPTION_KEY;
  process.env.STORAGE_PROVIDER = "postgres";
  expect(await sentences()).toEqual([]);
  process.env.STORAGE_PROVIDER = "sqlite";
  boot(randomUUID());
  expect(await sentences()).toEqual([]);
});

describe("a LibreDB store, whose file may lie outside the data directory", () => {
  const data = path.resolve("data");
  const place = (libredbFile: string) =>
    spyOn(dataDir, "storageLocation").mockReturnValue({
      storageFile: path.join(data, "libredb-storage.db"),
      dataDirectory: data,
      libredbFile,
    });

  test.each([
    ["in it", path.join(data, "libredb-storage.libredb"), [KEY_BESIDE, EPHEMERAL], [EPHEMERAL]],
    ["in a directory of it", path.join(data, "..stores", "s.libredb"), [KEY_BESIDE, EPHEMERAL], [EPHEMERAL]],
    ["elsewhere", path.resolve("stores", "s.libredb"), [EPHEMERAL], []],
    ["in a directory whose name starts the same", path.join(`${data}-2`, "s.libredb"), [EPHEMERAL], []],
  ])("%s", async (_where, file, withItsKey, withoutIt) => {
    const location = place(file);
    try {
      process.env.STORAGE_PROVIDER = "libredb";
      process.env.LIBREDB_DATA_PERSISTENCE = "ephemeral";
      boot(undefined);
      expect(await sentences()).toEqual(withItsKey);
      process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
      expect(await sentences()).toEqual(withoutIt);
    } finally {
      location.mockRestore();
    }
  });
});

describe("a data directory that may not last", () => {
  const warned = async () => (await sentences()).includes(EPHEMERAL);

  test("matters to a store in it", async () => {
    process.env.STORAGE_PROVIDER = "sqlite";
    expect(await warned()).toBe(false);
    process.env.LIBREDB_DATA_PERSISTENCE = "persistent";
    expect(await warned()).toBe(false);
    // The boot says what is wrong with a word it does not know.
    process.env.LIBREDB_DATA_PERSISTENCE = "sometimes";
    expect(await warned()).toBe(false);
    process.env.LIBREDB_DATA_PERSISTENCE = "ephemeral";
    expect(await warned()).toBe(true);
  });

  test("matters to a store elsewhere only where the key that opens it is in it", async () => {
    process.env.LIBREDB_DATA_PERSISTENCE = "ephemeral";
    boot(randomUUID());
    expect(await warned()).toBe(false);
    boot(undefined);
    expect(await warned()).toBe(true);
    process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
    expect(await warned()).toBe(false);
  });
});

test("no sentence holds a password or an address", async () => {
  process.env.LIBREDB_DATA_PERSISTENCE = "ephemeral";
  seeds = [
    { connectionString: `x://studio:${password}@db.example.com/a` },
    { connectionString: `not an address ${password}` },
  ];
  const said = (await sentences(answering(true))).join("\n");
  expect(said.split("\n")).toEqual([ROLE, sharesRole("Orders"), notChecked("Orders")]);
  expect(said).not.toContain(password);
  expect(said).not.toContain("example.com");
});
