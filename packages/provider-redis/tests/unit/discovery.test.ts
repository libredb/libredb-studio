/**
 * The container discovery of Redis and its compatible servers: the manifest states the images and env keys that
 * recognise KeyDB, Redis, Valkey and Dragonfly, KeyDB before Redis so a built image holding both keys is KeyDB, and
 * `discoveredConnection` in src/discovery.ts reads each one's password from the keys Studio hands it. The cases are the
 * Redis-family rows of Studio's legacy mapping and its Valkey flag reader (tests/unit/seed/discovery-fingerprint.test.ts,
 * "mapToSeedConnection" and "valkeyPasswordOf", at 460ba88b4), each restated as the answer the function gives; every
 * password is generated per case.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { checkFunctionAnswer, type DiscoveredConnection, type DiscoveredContainer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { discoveredConnection, valkeyPasswordOf } from "../../src/discovery";
import { REDIS_FUNCTIONS } from "../../src/functions";
import record from "../../src/index";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

/** The answer for a container of `variant`, held to the SDK's answer form. */
function answered(
  variant: string,
  env: Record<string, string>,
  { matchedBy = "image", commandPasswordVariable = null }: Partial<Omit<DiscoveredContainer, "variant" | "env">> = {},
) {
  const handed: DiscoveredContainer = Object.freeze({
    variant,
    matchedBy,
    env: Object.freeze(env),
    commandPasswordVariable,
  });
  const answer = discoveredConnection(handed);
  expect(checkFunctionAnswer("/discovery/connection", answer, [handed])).toEqual({ kind: "read", answer });
  return answer;
}

/** A connection on database 0, with `password` where one is given. */
function connection(password?: string): DiscoveredConnection {
  return { kind: "connection", fields: password === undefined ? { database: "0" } : { password, database: "0" } };
}

describe("the container discovery of Redis and its compatible servers", () => {
  test("the manifest recognises KeyDB, Redis, Valkey and Dragonfly, in that order", () => {
    expect(engine?.discovery).toEqual({
      variants: [
        { label: "KeyDB", images: ["eqalpha/keydb"], envMatch: "KEYDB_PASSWORD" },
        { label: "Redis", images: ["redis"], envMatch: "REDIS_PASSWORD" },
        { label: "Valkey", images: ["valkey/valkey"] },
        { label: "Dragonfly", images: ["dragonflydb/dragonfly"] },
      ],
      envKeys: ["REDIS_PASSWORD", "VALKEY_EXTRA_FLAGS", "KEYDB_PASSWORD", "DFLY_requirepass"],
      connection: "discoveredConnection",
      commandPasswordFlag: "--requirepass",
    });
    expect(engine?.connection.defaults?.port).toBe(6379);
    expect(REDIS_FUNCTIONS.redis.discoveredConnection).toBe(discoveredConnection);
    expect(record.functions?.redis?.discoveredConnection).toBe(discoveredConnection);
  });

  test("Redis reads the password of the variable its command names, and none where no command names one", () => {
    const password = randomUUID();
    expect(answered("Redis", { REDIS_PASSWORD: password }, { commandPasswordVariable: "REDIS_PASSWORD" })).toEqual(
      connection(password),
    );
    // The official image ignores REDIS_PASSWORD; only a --requirepass $NAME command makes it the password.
    expect(answered("Redis", { REDIS_PASSWORD: password })).toEqual(connection());
    expect(answered("Redis", {}, { commandPasswordVariable: "REDIS_PASSWORD" })).toEqual(connection());
  });

  test("a built image with REDIS_PASSWORD is Redis only where a command names a password variable", () => {
    const password = randomUUID();
    expect(answered("Redis", { REDIS_PASSWORD: password }, { matchedBy: "env" })).toEqual({ kind: "not-matched" });
    expect(
      answered("Redis", { REDIS_PASSWORD: password }, { matchedBy: "env", commandPasswordVariable: "REDIS_PASSWORD" }),
    ).toEqual(connection(password));
  });

  test("Valkey reads the password from VALKEY_EXTRA_FLAGS as written, quotes included", () => {
    const password = randomUUID();
    expect(answered("Valkey", { VALKEY_EXTRA_FLAGS: `--requirepass '${password}' --maxmemory 1gb` })).toEqual(
      connection(`'${password}'`),
    );
    const unset: Record<string, string>[] = [{}, { VALKEY_EXTRA_FLAGS: "--maxmemory 1gb" }];
    for (const env of unset) {
      expect(answered("Valkey", env)).toEqual(connection());
    }
  });

  test("KeyDB reads KEYDB_PASSWORD, by image and on a built image", () => {
    const password = randomUUID();
    expect(answered("KeyDB", { KEYDB_PASSWORD: password })).toEqual(connection(password));
    expect(answered("KeyDB", { KEYDB_PASSWORD: password }, { matchedBy: "env" })).toEqual(connection(password));
    expect(answered("KeyDB", {})).toEqual(connection());
  });

  test("Dragonfly reads DFLY_requirepass, and no other spelling reaches it", () => {
    const password = randomUUID();
    expect(answered("Dragonfly", { DFLY_requirepass: password })).toEqual(connection(password));
    expect(answered("Dragonfly", {})).toEqual(connection());
  });
});

describe("valkeyPasswordOf", () => {
  test("reads the token after --requirepass as written, up to the next blank", () => {
    const token = randomUUID();
    for (const [flags, password] of [
      [`--requirepass ${token}`, token],
      [`--maxmemory 1gb --requirepass ${token} --appendonly yes`, token],
      [`--requirepass    ${token}`, token],
      [`--requirepass\t${token}`, token],
      // The official image expands VALKEY_EXTRA_FLAGS unquoted, so quotes reach valkey-server as part of the password.
      [`--requirepass "${token}"`, `"${token}"`],
      [`--requirepass '${token}'`, `'${token}'`],
      [`--requirepass "${token}" --maxmemory 1gb`, `"${token}"`],
      ['--requirepass ""', '""'],
      [`--requirepass p=${token}$$`, `p=${token}$$`],
    ]) {
      expect({ flags, password: valkeyPasswordOf(flags as string) }).toEqual({ flags, password });
    }
  });

  test("finds no password without the flag and its value", () => {
    for (const flags of [
      "",
      "--maxmemory 1gb",
      "--requirepass",
      "--requirepass   ",
      "--requirepassword value",
      "x--requirepass value",
    ]) {
      expect({ flags, password: valkeyPasswordOf(flags) }).toEqual({ flags, password: undefined });
    }
  });
});
