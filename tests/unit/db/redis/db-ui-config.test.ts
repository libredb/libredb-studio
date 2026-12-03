/**
 * Redis's connection form facts: Redis's cases moved out of the shared test tests/unit/lib/db-ui-config.test.ts, under
 * their describe paths, with their titles, inputs, assertions and comments kept. "exposes the expected labels and
 * default ports" and "answers for the engines whose field set is not the networked default" are split: the shared file
 * keeps them on its other engines and these hold Redis's lines under the same titles. "redis names the ACL user,
 * because its provider authenticates with it" moved whole. The rules over every engine stay in that file. Redis's
 * switch removes tests/unit/db/redis/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { getDBConfig, takesConnectionField } from "@/lib/db-ui-config";

describe("db-ui-config", () => {
  describe("getDBConfig", () => {
    test("exposes the expected labels and default ports", () => {
      expect(getDBConfig("redis").defaultPort).toBe("6379");
    });
  });

  describe("the write list names every addressing field its provider reads", () => {
    describe("takesConnectionField", () => {
      test("answers for the engines whose field set is not the networked default", () => {
        // Redis takes both, which is the fix this round made.
        expect(takesConnectionField("redis", "user")).toBe(true);
        expect(takesConnectionField("redis", "database")).toBe(true);
      });
    });

    test("redis names the ACL user, because its provider authenticates with it", () => {
      // Pinned by name as well as by the rule above: this is the one the rule was written
      // for, and a rule can be weakened by a future edit without anyone noticing which
      // case it existed to catch. #502 taught `RedisProvider.connect()` to pass
      // `config.user` to ioredis as `username`, measured on both arms against
      // `redis:latest` (without it `ACL WHOAMI` answered `default` and a restricted
      // principal reported full health).
      expect(getDBConfig("redis").connectionFields).toContain("user");
    });
  });
});
