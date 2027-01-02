/**
 * What a save over a package that is not loaded does to the store, over generated cases: one version of an engine's
 * package stores a list, another version of it is on the server and not loaded while a page saves, and the version that
 * stored the list is served again. The cases are drawn from a seed, so a red one repeats; its number is in the failure.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  decryptConnections,
  encryptConnections,
  rebindConnections,
  resealConnections,
  type StoredFieldClassesOf,
} from "@/lib/storage/connection-secrets";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import type { CredentialEnvelopeState } from "@/lib/storage/types";
import type { DatabaseConnection } from "@/lib/types";
import { sealVersionOne } from "../../../helpers/storage-envelope-v1";

const OWNER = "alice";
const ENGINE = "acmemodel";
const FIELDS = ["region", "route", "token"] as const;
const CASES = 4000;

const snapshot: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const key of ["JWT_SECRET", "STORAGE_ENCRYPTION_KEY"]) snapshot[key] = process.env[key];
  process.env.JWT_SECRET = `${randomUUID()}${randomUUID()}`;
  delete process.env.STORAGE_ENCRYPTION_KEY;
  resetStorageEncryptionKey();
});
afterEach(() => {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetStorageEncryptionKey();
});

type Stored = DatabaseConnection & Record<string, unknown>;
type Kept = "secret" | "public" | "identity";
type Version = Partial<Record<(typeof FIELDS)[number], Kept>>;

/** A generator of numbers in [0, 1) that repeats for a seed (mulberry32). */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Each text of `record` at a field `version` seals, core's password and a field it does not declare among them. */
function secretTexts(record: Stored, version: Version): string[] {
  return ["password", ...FIELDS]
    .filter((field) => field === "password" || !(field in version) || version[field as keyof Version] === "secret")
    .map((field) => record[field])
    .filter((value): value is string => typeof value === "string" && value !== "");
}

test("a connection nobody changed opens as if the package had been loaded all along, and no secret of either version is stored readable", () => {
  const next = numbers(4124);
  const one = <T>(...of: T[]): T => of[Math.floor(next() * of.length)] as T;
  const seen = { kept: 0, opened: 0, refused: 0, sealed: 0, moved: 0, held: 0 };
  let values = 0;

  for (let index = 0; index < CASES; index++) {
    const version = (): Version =>
      Object.fromEntries(
        FIELDS.flatMap((field) => {
          const kept = one<Kept | undefined>("secret", "public", "identity", undefined);
          return kept === undefined ? [] : [[field, kept]];
        }),
      );
    const before = version();
    // Half of the versions that are not loaded differ from the one that stored in one field or none.
    const between =
      next() < 0.5 ? version() : { ...before, [one(...FIELDS)]: one<Kept>("secret", "public", "identity") };
    const answers =
      (fields: Version, served: boolean): StoredFieldClassesOf =>
      (type) =>
        type === ENGINE
          ? { classes: Object.entries(fields).map(([field, kept]) => ({ field, class: kept as Kept })), served }
          : null;
    const served = answers(before, true);
    const away = answers(between, false);
    const state = one<CredentialEnvelopeState>("v1-accepted", "v1-retired");
    const text = () => `planted-${index}-${values++}`;
    const record = (id: unknown): Stored =>
      copy({
        id,
        name: "Vault",
        type: ENGINE,
        host: "vault.internal",
        password: one(text(), text(), "", undefined),
        ...Object.fromEntries(FIELDS.map((field) => [field, one<unknown>(text(), text(), text(), "", 7, undefined)])),
      }) as unknown as Stored;

    // Stored whole by the version before. Some values are then as an older release or another key left them.
    const typed = [record("v1"), record("v2")];
    for (const connection of typed) {
      for (const field of FIELDS) {
        if (typeof connection[field] === "number" && before[field] === "secret") delete connection[field];
      }
    }
    const stored = copy(encryptConnections(OWNER, typed, state, served, null).connections) as Stored[];
    if (next() < 0.25) {
      const field = one("password", ...FIELDS);
      const value = typed[0]?.[field];
      if (typeof value === "string" && value !== "" && stored[0]) {
        stored[0][field] = one(sealVersionOne(value), value, String(stored[1]?.[field] ?? value));
      }
    }
    const expected = decryptConnections(OWNER, stored, state, served);

    // The page was read while the version before was served, or is read now.
    const now = decryptConnections(OWNER, stored, state, away);
    const page = copy(one(expected, now).connections) as Stored[];
    const change = one("none", "other renamed", "other typed");
    const other = page[1] as Stored;
    if (change === "other renamed") other.name = "Vault 2";
    if (change === "other typed") {
      const typedOver = ["password", ...FIELDS].filter(
        (field) => typeof other[field] === "string" && other[field] !== "",
      );
      if (typedOver.length > 0) other[one(...typedOver)] = text();
    }
    const written = encryptConnections(OWNER, page, state, away, stored);
    const after = copy(written.connections) as Stored[];

    const fail = { index, before, between, change, stored, page, after };
    const opens = (list: DatabaseConnection[], at: number) => {
      const read = decryptConnections(OWNER, [list[at] as DatabaseConnection], state, served);
      return { connection: read.connections[0], omitted: read.omitted };
    };
    // A value the version before leaves out at its own read is not in a page it filled: a save of that page drops it, as
    // it does with the engine served, and every other value opens as before.
    const unchanged = change === "none" ? [0, 1] : [0];
    for (const at of unchanged) {
      const was = opens(stored, at);
      const is = opens(after, at);
      const wasLeftOut = was.omitted.length > 0 && JSON.stringify(after[at]) !== JSON.stringify(stored[at]);
      if (wasLeftOut) expect({ fail, opened: is.connection }).toEqual({ fail, opened: was.connection });
      else expect({ fail, ...is }).toEqual({ fail, ...was });
    }

    const inClear = new Set(stored.flatMap((connection) => Object.values(connection)));
    for (const version of [before, between]) {
      for (const connection of page) {
        for (const secret of secretTexts(connection, version)) {
          if (inClear.has(secret)) continue;
          expect({ fail, secret, readable: after.some((left) => Object.values(left).includes(secret)) }).toEqual({
            fail,
            secret,
            readable: false,
          });
        }
      }
    }

    // A connection the store holds nothing of is sealed by the classes there are, the only ones the server knows: a
    // field they call readable is stored as typed.
    const added = record("v3");
    for (const field of FIELDS) if (typeof added[field] === "number") delete added[field];
    const sealed = encryptConnections(OWNER, [added], state, away, stored);
    expect({ fail, refused: sealed.refused }).toEqual({ fail, refused: [] });
    for (const secret of secretTexts(added, between)) {
      expect(Object.values(sealed.connections[0] as Stored)).not.toContain(secret);
    }
    expect(decryptConnections(OWNER, sealed.connections, state, answers(between, true))).toEqual({
      connections: [added],
      omitted: [],
    });

    // A move and a re-seal leave every value as it opened, or leave the list as it is.
    const moved = rebindConnections(OWNER, "bob", stored, state, away, next() < 0.5);
    if (moved.kind === "rebound") {
      expect({ fail, ...decryptConnections("bob", moved.connections, state, served) }).toEqual({ fail, ...expected });
    }
    const resealed = resealConnections(OWNER, stored, away);
    for (const at of [0, 1]) {
      if (now.omitted.every(({ id }) => id !== stored[at]?.id)) {
        expect({ fail, ...opens(resealed.connections, at) }).toEqual({ fail, ...opens(stored, at) });
      } else expect(resealed.connections[at]).toEqual(stored[at] as Stored);
    }

    seen[now.omitted.length > 0 ? "kept" : "opened"]++;
    seen[written.refused.length > 0 ? "refused" : "sealed"]++;
    seen[moved.kind === "rebound" ? "moved" : "held"]++;
  }

  // Each way through the rule is taken often, so none of the cases above is empty.
  for (const [way, times] of Object.entries(seen)) expect([way, times > CASES / 20]).toEqual([way, true]);
  // The cases take longer than bun's default five seconds on a slow machine.
}, 60_000);
