/**
 * PostgreSQL's container discovery: the manifest states the images and the env key that recognise the engine, and
 * `discoveredConnection` in src/discovery.ts builds the connection from the keys Studio hands it. The cases are the
 * PostgreSQL rows of Studio's legacy mapping (tests/unit/seed/discovery-fingerprint.test.ts, "mapToSeedConnection",
 * at 460ba88b4), each restated as the answer the function gives; every password is generated per case.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { checkFunctionAnswer, type DiscoveredContainer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { discoveredConnection } from "../../src/discovery";
import record from "../../src/index";
import { POSTGRES_FUNCTIONS } from "../../src/overlay";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

/** The container Studio hands for an image match, with `env` as its declared keys that hold a value. */
function container(env: Record<string, string>): DiscoveredContainer {
  return Object.freeze({
    variant: "PostgreSQL",
    matchedBy: "image",
    env: Object.freeze(env),
    commandPasswordVariable: null,
  });
}

/** The answer for `env`, held to the SDK's answer form. */
function answered(env: Record<string, string>) {
  const handed = container(env);
  const answer = discoveredConnection(handed);
  expect(checkFunctionAnswer("/discovery/connection", answer, [handed])).toEqual({ kind: "read", answer });
  return answer;
}

describe("PostgreSQL's container discovery", () => {
  test("the manifest recognises the official image and its extension images, and a built image by its password key", () => {
    expect(engine?.discovery).toEqual({
      variants: [
        {
          label: "PostgreSQL",
          images: [
            "postgres",
            "postgis/postgis",
            "timescale/timescaledb",
            "timescale/timescaledb-ha",
            "pgvector/pgvector",
          ],
          envMatch: "POSTGRES_PASSWORD",
        },
      ],
      envKeys: ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"],
      connection: "discoveredConnection",
    });
    expect(engine?.connection.defaults?.port).toBe(5432);
    expect(POSTGRES_FUNCTIONS.postgres.discoveredConnection).toBe(discoveredConnection);
    expect(record.functions?.postgres?.discoveredConnection).toBe(discoveredConnection);
  });

  test("the connection reads all three keys", () => {
    const password = randomUUID();
    expect(answered({ POSTGRES_USER: "app", POSTGRES_PASSWORD: password, POSTGRES_DB: "appdb" })).toEqual({
      kind: "connection",
      fields: { user: "app", password, database: "appdb" },
    });
  });

  test("the user defaults to postgres, and the database to the user", () => {
    const password = randomUUID();
    expect(answered({ POSTGRES_PASSWORD: password })).toEqual({
      kind: "connection",
      fields: { user: "postgres", password, database: "postgres" },
    });
    expect(answered({ POSTGRES_USER: "app", POSTGRES_PASSWORD: password })).toEqual({
      kind: "connection",
      fields: { user: "app", password, database: "app" },
    });
  });

  test("a container with no password is answered missing POSTGRES_PASSWORD", () => {
    expect(answered({ POSTGRES_USER: "app" })).toEqual({ kind: "missing", key: "POSTGRES_PASSWORD" });
    expect(answered({})).toEqual({ kind: "missing", key: "POSTGRES_PASSWORD" });
  });
});
