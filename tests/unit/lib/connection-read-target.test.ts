import { describe, expect, test } from "bun:test";
import { readTargetKey } from "@/lib/connection-read-target";
import type { DatabaseConnection } from "@/lib/types";
import { plantedClientCatalog } from "../../helpers/planted-client-catalog";

const catalog = plantedClientCatalog(["postgres"]).client;
const connection = (overrides: Partial<DatabaseConnection> = {}): DatabaseConnection => ({
  id: "conn-1",
  name: "Sales",
  type: "postgres",
  host: "db.internal",
  database: "sales",
  createdAt: new Date("2026-01-01"),
  ...overrides,
});

describe("readTargetKey", () => {
  test("moves with what a read reaches and not with how the connection is presented", () => {
    const key = readTargetKey(connection(), catalog);
    expect(readTargetKey(connection({ name: "Renamed", color: "#ff0000" }), catalog)).toBe(key);
    expect(readTargetKey(connection({ host: "other.internal" }), catalog)).not.toBe(key);
    expect(readTargetKey(connection({ database: "archive" }), catalog)).not.toBe(key);
  });

  test("a managed connection is its seed, whatever else the object carries", () => {
    const managed = connection({ managed: true, seedId: "sales" });
    expect(readTargetKey({ ...managed, host: "other.internal" }, catalog)).toBe(readTargetKey(managed, catalog));
    expect(readTargetKey({ ...managed, seedId: "archive" }, catalog)).not.toBe(readTargetKey(managed, catalog));
  });

  test("the active database of a server-level connection is part of what is reached", () => {
    for (const conn of [connection({ database: "" }), connection({ managed: true, seedId: "server" })]) {
      const shop = readTargetKey(conn, catalog, "shop");
      expect(readTargetKey(conn, catalog, "shop")).toBe(shop);
      expect(readTargetKey(conn, catalog, "analytics")).not.toBe(shop);
      expect(readTargetKey(conn, catalog)).not.toBe(shop);
    }
  });
});
