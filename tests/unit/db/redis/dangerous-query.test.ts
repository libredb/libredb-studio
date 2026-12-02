/**
 * The editor's confirmation gate (`isDangerousQuery`) on Redis's commands: Redis's cases moved out of the shared test
 * tests/components/QuerySafetyDialog.test.tsx (describe "isDangerousQuery"), each with its title, describe path, inputs,
 * assertions and comments kept, the Redis rows of its shared tables as tables of their own so each printed title is
 * exact, and the Redis line of "does not prompt for non-SQL query text whose escaped quote a SQL reader cannot resolve"
 * under a title of its own. The rules over every engine stay in that file, held on MongoDB's rows and the file's
 * stand-in vocabulary row. Redis's switch removes tests/unit/db/redis/ whole and names each title here in its case
 * table.
 */
import { describe, expect, test } from "bun:test";
import { isDangerousQuery } from "../../../helpers/browser-gate-by-type";

describe("isDangerousQuery", () => {
  test("Redis's argument parsing resolves an escaped quote a SQL reader cannot, so the gate does not prompt", () => {
    // A READ whose argument carries the same escaped quote. This case used to be
    // `SET k "a\"b"`, which the non-SQL vocabulary now prompts for on its own merits
    // (S8) - so the escaped quote is asserted through a command that asks for nothing.
    expect(isDangerousQuery('GETRANGE k "a\\"b" 0 1', "redis")).toBe(false);
  });

  test.each<[string, "redis", string]>([
    ["a Redis FLUSHALL", "redis", "FLUSHALL"],
    ["a Redis DEL", "redis", "DEL session:1"],
    ["a Redis DEL in the JSON form", "redis", '{"command":"DEL","args":["session:1"]}'],
  ])("prompts for %s", (_label, type, query) => {
    expect(isDangerousQuery(query, type)).toBe(true);
  });

  test.each<[string, "redis", string]>([
    ["a Redis SCAN", "redis", "SCAN 0 MATCH session:* COUNT 50"],
    ["a Redis HGETALL", "redis", "HGETALL user:1"],
  ])("does not prompt for %s", (_label, type, query) => {
    expect(isDangerousQuery(query, type)).toBe(false);
  });

  // An empty tab is not a command, and both call sites hand this predicate the buffer
  // as it stands - so the unreadable-asks rule must not fire on nothing.
  test.each<["redis"]>([["redis"]])("does not prompt for an empty %s buffer", (type) => {
    expect(isDangerousQuery("", type)).toBe(false);
  });

  // The change is prometheus's own row, not a new order for every non-SQL type: the SQL
  // keyword test still reads a Redis buffer in front of the Redis vocabulary, as the
  // MongoDB row pins for MongoDB.
  test("still prompts for a destructive keyword under redis", () => {
    expect(isDangerousQuery("DROP TABLE users", "redis")).toBe(true);
  });

  /**
   * The narrowing that keeps this from becoming a false-prompt machine on the two
   * dialects whose text is not SQL: a `;` in a Mongo document or a Redis command
   * separates nothing, so a fragment cut there is invented (#427) - and the
   * multi-statement route is a SQL route those never take.
   *
   * Written so that removing the narrowing changes the answer. The first fixture of
   * this test put the `;` inside quotes, where the splitter cuts nothing under any
   * grammar, so both arms produced one fragment either way and the assertion held
   * with the guard deleted.
   */
  test("does not cut a Redis buffer at a `;` outside quotes to invent a fragment to prompt about", () => {
    // A Redis key may contain a `;`, and this is one command - `GET`, a read. Cut
    // under the SQL grammar the same text is `GET migration` plus
    // `drop table users`, and that second, invented fragment is a write: measured
    // here as two fragments from `splitStatements`, the second of which
    // `isDangerousQuery` alone calls dangerous.
    expect(isDangerousQuery("GET migration;drop table users", "redis")).toBe(false);
  });
});
