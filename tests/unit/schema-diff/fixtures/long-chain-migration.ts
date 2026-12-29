/**
 * Run as a child by `migration-order.test.ts`: writes the migration of `argv[2]` new tables, each referencing the next
 * in the reading's order, and prints the first and the last table it creates. The ordering walks the chain from its
 * first table, so a recursive walk overflowed the stack on a long one.
 */
import { generateMigrationSQL } from "@/lib/schema-diff/migration-generator";
import type { TableDiff } from "@/lib/schema-diff/types";

const count = Number(process.argv[2]);
const tables: TableDiff[] = Array.from({ length: count }, (_unused, index) => ({
  action: "added",
  tableName: `t${index}`,
  path: ["s", `t${index}`],
  columns: [{ action: "added", columnName: "next_id", targetType: "int", changes: [] }],
  indexes: [],
  foreignKeys:
    index + 1 < count
      ? [
          {
            action: "added",
            columnName: "next_id",
            targetReferencedTable: `t${index + 1}`,
            targetReferencedPath: ["s", `t${index + 1}`],
            targetReferencedColumn: "id",
            changes: [],
          },
        ]
      : [],
}));

const sql = generateMigrationSQL(
  { tables, summary: { added: count, removed: 0, modified: 0 }, hasChanges: true },
  undefined,
);
const created = [...sql.matchAll(/^CREATE TABLE "s"\."(t\d+)"/gm)].map((match) => match[1]);
console.log(JSON.stringify({ created: created.length, first: created[0], last: created.at(-1) }));
