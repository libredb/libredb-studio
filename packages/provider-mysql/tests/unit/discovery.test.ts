/**
 * MySQL's container discovery: the manifest states the images and the env key that recognise MySQL, MariaDB, Percona
 * and a MySQL-compatible image CapRover built, and `discoveredConnection` in src/discovery.ts builds the connection from
 * the keys Studio hands it. The cases are the MySQL rows of Studio's legacy mapping
 * (tests/unit/seed/discovery-fingerprint.test.ts, "mapToSeedConnection", at 460ba88b4), each restated as the answer the
 * function gives; every password is generated per case.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { checkFunctionAnswer, type DiscoveredContainer } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { discoveredConnection } from "../../src/discovery";
import record from "../../src/index";
import { MYSQL_FUNCTIONS } from "../../src/overlay";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

/** The answer for a container of `variant` holding `env`, held to the SDK's answer form. */
function answered(variant: string, env: Record<string, string>, matchedBy: "image" | "env" = "image") {
  const handed: DiscoveredContainer = Object.freeze({
    variant,
    matchedBy,
    env: Object.freeze(env),
    commandPasswordVariable: null,
  });
  const answer = discoveredConnection(handed);
  expect(checkFunctionAnswer("/discovery/connection", answer, [handed])).toEqual({ kind: "read", answer });
  return answer;
}

describe("MySQL's container discovery", () => {
  test("the manifest recognises MySQL, MariaDB and Percona by image, and a built image by the root password key", () => {
    expect(engine?.discovery).toEqual({
      variants: [
        { label: "MySQL", images: ["mysql"], envMatch: null },
        { label: "MariaDB", images: ["mariadb"], envMatch: null },
        { label: "Percona", images: ["percona", "percona/percona-server"], envMatch: null },
        { label: "MySQL-compatible", images: [], envMatch: "MYSQL_ROOT_PASSWORD" },
      ],
      envKeys: ["MYSQL_ROOT_PASSWORD"],
      connection: "discoveredConnection",
    });
    expect(engine?.connection.defaults.port).toBe(3306);
    expect(MYSQL_FUNCTIONS.mysql.discoveredConnection).toBe(discoveredConnection);
    expect(record.functions?.mysql?.discoveredConnection).toBe(discoveredConnection);
  });

  test("every variant connects as root on the mysql schema", () => {
    for (const [variant, matchedBy] of [
      ["MySQL", "image"],
      ["MariaDB", "image"],
      ["Percona", "image"],
      ["MySQL-compatible", "env"],
    ] as const) {
      const password = randomUUID();
      expect({ variant, answer: answered(variant, { MYSQL_ROOT_PASSWORD: password }, matchedBy) }).toEqual({
        variant,
        answer: { kind: "connection", fields: { user: "root", password, database: "mysql" } },
      });
    }
  });

  test("a container with no root password is answered missing MYSQL_ROOT_PASSWORD", () => {
    expect(answered("MySQL", {})).toEqual({ kind: "missing", key: "MYSQL_ROOT_PASSWORD" });
  });
});
