/**
 * The two public schemas of tests/fixtures/agent/schema-ranking as a run captures them, and their questions.
 * NOTICE.txt beside them names the sources and their licences.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { AgentContextSnapshot, AgentInventoryObject } from "@/lib/agent/types";

const FOLDER = path.join(import.meta.dir, "../fixtures/agent/schema-ranking");

export interface RankingQuestion {
  readonly id: string;
  readonly language: string;
  readonly question: string;
  /** The tables a correct query needs. Of the names of one entry, either one is enough. */
  readonly tables: readonly (readonly string[])[];
}

/** One line of a schema file, its format described in scripts/reduce-ranking-schemas.ts. */
function tableOf(line: string): AgentInventoryObject {
  const [tableName, ...fields] = line.split("\t");
  const columns = fields.map((field) => {
    const [definition, ...targets] = field.split(" > ");
    const isPrimary = definition.endsWith(" pk");
    const at = definition.indexOf(" ");
    const type = definition.slice(at + 1, isPrimary ? -" pk".length : undefined);
    return { name: definition.slice(0, at), type, nullable: !isPrimary, isPrimary, targets };
  });
  return {
    name: `public.${tableName}`,
    kind: "table",
    columns: columns.map(({ name, type, nullable, isPrimary }) => ({ name, type, nullable, isPrimary })),
    indexes: [],
    foreignKeys: columns.flatMap((column) =>
      column.targets.map((target) => {
        const [table, referencedColumn] = target.split(".");
        return { columnName: column.name, referencedTable: `public.${table}`, referencedColumn };
      }),
    ),
  };
}

export function snapshotOf(objects: readonly AgentInventoryObject[]): AgentContextSnapshot {
  return {
    connectionId: "ranking",
    fingerprint: "ctx_0123456789abcdef",
    capturedAtMs: 1_766_466_000_000,
    objects,
    kinds: [{ id: "table", role: "relation", label: "Table", labelPlural: "Tables" }],
  };
}

export function rankingSchema(name: "gitlab" | "ofbiz"): AgentContextSnapshot {
  return snapshotOf(
    readFileSync(path.join(FOLDER, `${name}.txt`), "utf8")
      .trimEnd()
      .split("\n")
      .map(tableOf),
  );
}

export function rankingQuestions(name: "gitlab" | "ofbiz"): readonly RankingQuestion[] {
  return JSON.parse(readFileSync(path.join(FOLDER, `${name}-questions.json`), "utf8")) as RankingQuestion[];
}

/** A small inventory: each table by its name and its columns, `name type`, `pk` and `> table.column` as in the files. */
export function smallSchema(...lines: readonly string[]): AgentContextSnapshot {
  return snapshotOf(lines.map((line) => tableOf(line.replaceAll("; ", "\t"))));
}

/** The tables of a schema as they stand in another container, given by its levels, with their foreign keys inside it. */
export function placedIn(
  schema: AgentContextSnapshot,
  ...container: readonly string[]
): readonly AgentInventoryObject[] {
  const moved = (name: string): readonly string[] => [...container, name.replace(/^public\./, "")];
  return schema.objects.map((table) => ({
    ...table,
    name: moved(table.name).join("."),
    path: moved(table.name),
    foreignKeys: table.foreignKeys?.map((key) => ({ ...key, referencedTable: moved(key.referencedTable).join(".") })),
  }));
}
