/**
 * MySQL's own migration DDL functions (src/migration-ddl.ts), the functions its manifest names at
 * `migrationDdl.dropIndex` and `migrationDdl.dropForeignKey`, called as Studio's server calls them, with names quoted
 * as MySQL's `identifierBacktickDoubled` quotes them. Each statement is the line the legacy writers wrote for the golden
 * diff (tests/unit/db/migration-ddl/golden/mysql.txt at a3e79b594).
 */
import { describe, expect, test } from "bun:test";
import { checkFunctionAnswer, readFunctionSlots } from "@libredb/provider-sdk/calls";
import type { MigrationIndex } from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import { mysqlDropForeignKey, mysqlDropIndex } from "../../src/migration-ddl";

const [engine] = manifestJson.engines;

/** `answer`, given for `args`, held to the form and bound of `slot`. */
function held(
  slot: Parameters<typeof checkFunctionAnswer>[0],
  answer: string | readonly string[],
  args: readonly unknown[],
) {
  expect(checkFunctionAnswer(slot, answer, args)).toEqual({ kind: "read", answer } as const);
}

const TABLE = "`app`.`orders`";

describe("MySQL's migration DDL", () => {
  test("drops an index with ON its table and a foreign key with DROP FOREIGN KEY", () => {
    const index: MigrationIndex = {
      name: "`ix_old`",
      qualifiedName: "`app`.`ix_old`",
      unique: false,
      columns: ["`old`"],
    };
    expect(mysqlDropIndex(index, TABLE)).toBe("DROP INDEX `ix_old` ON `app`.`orders`;");
    held("/migrationDdl/dropIndex", mysqlDropIndex(index, TABLE), [index, TABLE]);
    expect(mysqlDropForeignKey("`fk_orders_customer_id`", TABLE)).toBe(
      "ALTER TABLE `app`.`orders` DROP FOREIGN KEY `fk_orders_customer_id`;",
    );
    held("/migrationDdl/dropForeignKey", mysqlDropForeignKey("`fk`", TABLE), ["`fk`", TABLE]);
  });

  test("the manifest names both functions, declines no change, and the function table serves them", () => {
    expect(engine.migrationDdl).toMatchObject({
      dropIndex: "mysqlDropIndex",
      dropForeignKey: "mysqlDropForeignKey",
    });
    // No slot of the migration is a declined change.
    expect(JSON.stringify(engine.migrationDdl)).not.toContain('"decline"');
    const names = readFunctionSlots(engine).names;
    expect(names).toContainEqual({ slot: "/migrationDdl/dropIndex", name: "mysqlDropIndex" });
    expect(names).toContainEqual({ slot: "/migrationDdl/dropForeignKey", name: "mysqlDropForeignKey" });
    expect(record.functions?.mysql?.mysqlDropIndex).toBe(mysqlDropIndex);
    expect(record.functions?.mysql?.mysqlDropForeignKey).toBe(mysqlDropForeignKey);
  });
});
