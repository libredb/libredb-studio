import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { containerListKey } from "@/lib/container-list-key";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Which edits of a typed connection leave a list of its server's names standing: those that only name, show or limit
 * the connection, and the listed field itself. Every other edit can name another server or another login.
 */

const CONNECTION = {
  id: "c1",
  name: "Sales",
  type: "acmelisted",
  host: "db.example.test",
  port: 5432,
  user: "reader",
  password: randomUUID(),
  database: "crm",
  createdAt: new Date(0),
  ssl: { mode: "require" },
  sshTunnel: { enabled: true, host: "bastion.example.test", port: 22, username: "ops", authMethod: "password" },
  tenantRegion: "eu",
} as DatabaseConnection;

const KEY = containerListKey(CONNECTION, "database");

function keyWith(edit: Record<string, unknown>): string {
  return containerListKey({ ...CONNECTION, ...edit }, "database");
}

describe("containerListKey", () => {
  test.each<[string, unknown]>([
    ["id", "c2"],
    ["createdAt", new Date(1)],
    ["name", "Other"],
    ["environment", "production"],
    ["color", "#ffffff"],
    ["group", "Team"],
    ["queryTimeout", 5000],
    ["skipObjectScan", true],
    ["readOnly", true],
    ["mcp", true],
    ["agentUser", "agent"],
    ["agentPassword", randomUUID()],
    ["agentColumnValues", true],
    ["database", "shop"],
  ])("an edit of %s keeps the key", (field, value) => {
    expect(keyWith({ [field]: value })).toBe(KEY);
  });

  test.each<[string, unknown]>([
    ["type", "acmeother"],
    ["host", "other.example.test"],
    ["port", 5433],
    ["user", "writer"],
    ["password", randomUUID()],
    ["ssl", { mode: "verify-full" }],
    ["sshTunnel", undefined],
    ["tenantRegion", "us"],
  ])("an edit of %s changes the key", (field, value) => {
    expect(keyWith({ [field]: value })).not.toBe(KEY);
  });

  test("the listed field is the one named, not a field of a fixed name", () => {
    const listed = containerListKey(CONNECTION, "tenantRegion");
    expect(containerListKey({ ...CONNECTION, tenantRegion: "us" } as DatabaseConnection, "tenantRegion")).toBe(listed);
    expect(containerListKey({ ...CONNECTION, database: "shop" }, "tenantRegion")).not.toBe(listed);
  });
});
