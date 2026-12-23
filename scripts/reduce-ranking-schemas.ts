/**
 * Reduces two public schemas to names, types and keys, for the tests of the agent's table ranking (#3885):
 * `tests/fixtures/agent/schema-ranking/NOTICE.txt` names the sources, their commits and their licences.
 *
 * Usage, with files taken from those commits:
 *   bun scripts/reduce-ranking-schemas.ts gitlab <db/structure.sql> <output file>
 *   bun scripts/reduce-ranking-schemas.ts ofbiz <checkout of ofbiz-framework> <output file>
 *
 * The output holds one line for each table, its fields separated by tabs: the name, then each column as
 * `name type`, ` pk` where it belongs to the primary key, and ` > table.column` for each foreign key it is part of.
 */
import { Glob } from "bun";

interface ReducedColumn {
  readonly name: string;
  readonly type: string;
}

interface ReducedTable {
  readonly name: string;
  readonly columns: ReducedColumn[];
  primaryKey: readonly string[];
  /** Pairs of a column and the `table.column` it refers to. */
  readonly references: (readonly [string, string])[];
}

const list = (text: string): string[] => text.split(",").map((part) => part.trim().replaceAll('"', ""));

/** A `pg_dump` structure file. A partition lives in a schema of its own, so a qualified name is left out. */
function reduceStructureFile(sql: string): ReducedTable[] {
  const tables = new Map<string, ReducedTable>();
  for (const [, name, body] of sql.matchAll(/^CREATE TABLE ([\w.]+) \(\n([^]*?)\n\)[^;]*;$/gm)) {
    if (name.includes(".")) continue;
    const columns = body
      .split("\n")
      .map((line) => line.trim().replace(/,$/, ""))
      .filter((line) => line !== "" && !line.startsWith("CONSTRAINT "))
      .map((line) => {
        const at = line.indexOf(" ");
        const type = line.slice(at + 1).split(/ DEFAULT | NOT NULL| GENERATED | COLLATE /)[0];
        return { name: line.slice(0, at).replaceAll('"', ""), type: type.trim() };
      });
    tables.set(name, { name, columns, primaryKey: [], references: [] });
  }
  const alter =
    /^ALTER TABLE (?:ONLY )?([\w.]+)\n    ADD CONSTRAINT \S+ (PRIMARY|FOREIGN) KEY \(([^)]*)\)(?: REFERENCES ([\w.]+)\(([^)]*)\))?/gm;
  for (const [, name, kind, columns, target, targetColumns] of sql.matchAll(alter)) {
    const table = tables.get(name);
    if (table === undefined) continue;
    if (kind === "PRIMARY") table.primaryKey = list(columns);
    else if (tables.has(target)) addReference(table, list(columns), target, list(targetColumns));
  }
  return [...tables.values()];
}

function addReference(table: ReducedTable, columns: string[], target: string, targetColumns: string[]): void {
  columns.forEach((column, index) => table.references.push([column, `${target}.${targetColumns[index]}`]));
}

/** The name OFBiz gives an entity's table or a field's column where the model states none: `orderId` is `order_id`. */
const columnName = (name: string): string => name.replace(/(?<!^)([A-Z])/g, "_$1").toLowerCase();

const attribute = (tag: string, name: string): string | undefined => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** The entity model of a checkout: each `entity` is a table, and a `one` relation is a foreign key. Views are left out. */
async function reduceEntityModel(checkout: string): Promise<ReducedTable[]> {
  const read = async (path: string) => (await Bun.file(`${checkout}/${path}`).text()).replace(/<!--[^]*?-->/g, "");
  const types = new Map(
    [...(await read("framework/entity/fieldtype/fieldtypepostgres.xml")).matchAll(/<field-type-def [^>]*>/g)].map(
      ([tag]) => [attribute(tag, "type"), attribute(tag, "sql-type")!.toLowerCase()],
    ),
  );
  const paths = [...new Glob("{applications,framework}/*/entitydef/*entitymodel*.xml").scanSync(checkout)]
    .filter((path) => !path.endsWith("entitymodel_test.xml"))
    .sort();
  const models = await Promise.all(paths.map(read));
  const entities = models.flatMap((model) => [...model.matchAll(/<(entity|extend-entity) ([^>]*)>([^]*?)<\/\1>/g)]);
  const tables = new Map<string, ReducedTable>();
  for (const [, element, head] of entities) {
    const entity = attribute(head, "entity-name")!;
    if (element !== "entity") continue;
    const name = attribute(head, "table-name")?.toLowerCase() ?? columnName(entity);
    tables.set(entity, { name, columns: [], primaryKey: [], references: [] });
  }
  const columns = new Map<string, string>();
  for (const [, , head, body] of entities) {
    const entity = attribute(head, "entity-name")!;
    const table = tables.get(entity)!;
    for (const [tag] of body.matchAll(/<field [^>]*>/g)) {
      const field = attribute(tag, "name")!;
      const name = attribute(tag, "col-name")?.toLowerCase() ?? columnName(field);
      const type = types.get(attribute(tag, "type"));
      if (type === undefined) throw new Error(`${entity}.${field} has a type the model does not define`);
      columns.set(`${entity}.${field}`, name);
      table.columns.push({ name, type });
    }
    const key = [...body.matchAll(/<prim-key [^>]*>/g)].map(([tag]) =>
      columns.get(`${entity}.${attribute(tag, "field")}`)!,
    );
    table.primaryKey = [...table.primaryKey, ...key];
  }
  for (const [, , head, body] of entities) {
    const entity = attribute(head, "entity-name")!;
    for (const [, relation, maps] of body.matchAll(/<relation ([^>]*[^/])>([^]*?)<\/relation>/g)) {
      const target = attribute(relation, "rel-entity-name")!;
      if (attribute(relation, "type") !== "one" || !tables.has(target)) continue;
      const pairs = [...maps.matchAll(/<key-map [^>]*>/g)].map(([tag]) => {
        const field = attribute(tag, "field-name")!;
        return [field, attribute(tag, "rel-field-name") ?? field] as const;
      });
      addReference(
        tables.get(entity)!,
        pairs.map(([field]) => columns.get(`${entity}.${field}`)!),
        tables.get(target)!.name,
        pairs.map(([, field]) => columns.get(`${target}.${field}`)!),
      );
    }
  }
  return [...tables.values()];
}

function line(table: ReducedTable): string {
  const columns = table.columns.map((column) => {
    const references = table.references.filter(([name]) => name === column.name).map(([, target]) => ` > ${target}`);
    const key = table.primaryKey.includes(column.name) ? " pk" : "";
    return `${column.name} ${column.type}${key}${[...new Set(references)].join("")}`;
  });
  return [table.name, ...columns].join("\t");
}

const [schema, source, output] = process.argv.slice(2);
if ((schema !== "gitlab" && schema !== "ofbiz") || source === undefined || output === undefined) {
  throw new Error("usage: bun scripts/reduce-ranking-schemas.ts gitlab|ofbiz <source> <output file>");
}
const reduced =
  schema === "gitlab" ? reduceStructureFile(await Bun.file(source).text()) : await reduceEntityModel(source);
const sorted = reduced.toSorted((left, right) => (left.name < right.name ? -1 : 1));
await Bun.write(output, `${sorted.map(line).join("\n")}\n`);
const count = (of: (table: ReducedTable) => number) => sorted.reduce((sum, table) => sum + of(table), 0);
console.log(
  `${sorted.length} tables, ${count((table) => table.columns.length)} columns, ${count((table) => table.references.length)} foreign key columns`,
);
