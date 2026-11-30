/**
 * The seed file's refusals of an agent credential on a libSQL connection, read through `SeedConnectionSchema`; the
 * rules over every engine are tests/unit/seed/types.test.ts. Each environment reference is built at run time.
 */
import { describe, expect, it } from "bun:test";
import { SeedConnectionSchema } from "@/lib/seed/types";

/** A seed file's reference to the environment variable `name`. */
const reference = (name: string): string => ["${", name, "}"].join("");

describe("SeedConnectionSchema: an agent credential on libSQL", () => {
  const base = (fields: Record<string, unknown> = {}) => ({
    id: "store",
    name: "Store",
    type: "libsql",
    host: "db.example.test",
    roles: ["admin"],
    ...fields,
  });
  const issues = (fields: Record<string, unknown> = {}) =>
    (SeedConnectionSchema.safeParse(base(fields)).error?.issues ?? []).map((issue) => [
      issue.path.join("."),
      issue.message,
    ]);

  it("refuses an agent credential beside connectionString, naming the fields the engine takes from its own row", () => {
    expect(
      issues({ connectionString: reference("LIBSQL_URL"), agentPassword: reference("LIBSQL_AGENT_TOKEN") }),
    ).toEqual([
      [
        "connectionString",
        'Seed connection "store" sets an agent credential beside connectionString, which the provider ignores for the agent: move the value into the separate fields a libsql seed takes (host, port, user, password), or remove the agent credential.',
      ],
    ]);
  });

  it("refuses an agent secret beside a literal user on an engine that would sign in with both", () => {
    const refusal =
      "Seed connection \"store\" sets an agent credential beside user: the libsql provider keeps the connection's user beside the agent's secret and signs in with both, which has no read-only form, so every agent profile would be refused. Remove user from this connection, or remove the agent credential.";
    expect(issues({ user: "owner", agentPassword: reference("LIBSQL_AGENT_TOKEN") })).toEqual([
      ["agentPassword", refusal],
    ]);
    expect(issues({ user: reference("LIBSQL_USER"), agentPassword: reference("LIBSQL_AGENT_TOKEN") })).toEqual([]);
    expect(issues({ agentPassword: reference("LIBSQL_AGENT_TOKEN") })).toEqual([]);
  });
});
