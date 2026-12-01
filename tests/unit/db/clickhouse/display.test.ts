/**
 * ClickHouse's connection dialog facts: ClickHouse's cases moved out of the shared tests tests/unit/lib/db-ui-config.test.ts
 * and tests/unit/lib/db-ui-config-placement.test.ts, each with its title, describe path, inputs and assertions kept.
 * The rules over every engine's dialog stay in those files. ClickHouse's switch removes tests/unit/db/clickhouse/ whole
 * and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { connectionFieldPlaceholder, DB_UI_CONFIG, getDBConfig } from "@/lib/db-ui-config";

describe("db-ui-config", () => {
  describe("getDBConfig", () => {
    test("clickhouse exposes its label, HTTP port and connection fields", () => {
      expect(getDBConfig("clickhouse").label).toBe("ClickHouse");
      expect(getDBConfig("clickhouse").defaultPort).toBe("8123");
      expect(getDBConfig("clickhouse").connectionFields).toEqual([
        "host",
        "port",
        "user",
        "password",
        "database",
        "connectionString",
      ]);
    });
  });
});

describe("the labels and placeholders the dialog used to choose by type id", () => {
  test("ClickHouse's connection URI box keeps the MongoDB example it has always shown", () => {
    expect(connectionFieldPlaceholder(DB_UI_CONFIG.clickhouse, "connectionString", "")).toBe(
      "mongodb://localhost:27017/mydb  or  mongodb+srv://...",
    );
  });
});
