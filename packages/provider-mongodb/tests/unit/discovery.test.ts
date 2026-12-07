/**
 * MongoDB's container discovery: the manifest states the image and the env key that recognise the engine, and
 * `discoveredConnection` in src/discovery.ts builds the connection from the keys Studio hands it. The cases are the
 * MongoDB rows of Studio's legacy mapping (tests/unit/seed/discovery-fingerprint.test.ts, "mapToSeedConnection", at
 * 460ba88b4), each restated as the answer the function gives; every password is generated per case.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { checkFunctionAnswer, type DiscoveredContainer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { discoveredConnection } from "../../src/discovery";
import { MONGODB_FUNCTIONS } from "../../src/functions";
import record from "../../src/index";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

/** The answer for `env`, held to the SDK's answer form. */
function answered(env: Record<string, string>) {
  const handed: DiscoveredContainer = Object.freeze({
    variant: "MongoDB",
    matchedBy: "image",
    env: Object.freeze(env),
    commandPasswordVariable: null,
  });
  const answer = discoveredConnection(handed);
  expect(checkFunctionAnswer("/discovery/connection", answer, [handed])).toEqual({ kind: "read", answer });
  return answer;
}

describe("MongoDB's container discovery", () => {
  test("the manifest recognises the official image, and a built image by the root password key", () => {
    expect(engine?.discovery).toEqual({
      variants: [{ label: "MongoDB", images: ["mongo"], envMatch: "MONGO_INITDB_ROOT_PASSWORD" }],
      envKeys: ["MONGO_INITDB_ROOT_USERNAME", "MONGO_INITDB_ROOT_PASSWORD"],
      connection: "discoveredConnection",
    });
    expect(engine?.connection.defaults?.port).toBe(27017);
    expect(MONGODB_FUNCTIONS.mongodb.discoveredConnection).toBe(discoveredConnection);
    expect(record.functions?.mongodb?.discoveredConnection).toBe(discoveredConnection);
  });

  test("the connection is the root user against the admin database, with no database of its own", () => {
    const password = randomUUID();
    const answer = answered({ MONGO_INITDB_ROOT_USERNAME: "root", MONGO_INITDB_ROOT_PASSWORD: password });
    expect(answer).toEqual({ kind: "connection", fields: { user: "root", password, authSource: "admin" } });
  });

  test("a container missing the user or the password is answered missing that key, the user first", () => {
    expect(answered({ MONGO_INITDB_ROOT_PASSWORD: randomUUID() })).toEqual({
      kind: "missing",
      key: "MONGO_INITDB_ROOT_USERNAME",
    });
    expect(answered({ MONGO_INITDB_ROOT_USERNAME: "root" })).toEqual({
      kind: "missing",
      key: "MONGO_INITDB_ROOT_PASSWORD",
    });
    expect(answered({})).toEqual({ kind: "missing", key: "MONGO_INITDB_ROOT_USERNAME" });
  });
});
