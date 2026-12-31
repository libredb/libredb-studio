/**
 * The tools Studio offers beside a workflow's own list: the two with which a run finds a table in the schema it was
 * given (#3885), and the one that reads another part of a stored result (#3886).
 *
 * The first two answer from the inventory the run captured (`context/context-tools.ts`), so they send no statement, need no
 * approval and cost no database budget. Which runs hold them is decided by `offeredTools` in `tools.ts`.
 */
import { z } from "zod";
import { SCHEMA_SEARCH_MAX_WORDS, SCHEMA_TOOL_MAX_TABLES } from "./context/context-tools";
import type { AgentToolDefinition } from "./tools";

/**
 * The names Studio offers beside a workflow's own list, which a provider package may not take for a tool of its own.
 *
 * The SDK refuses a package that takes one of them (`AGENT_RESERVED_TOOL_NAMES`), and
 * `tests/unit/lib/agent/tool-offer-census.test.ts` holds the two lists equal.
 */
export const STUDIO_OFFERED_TOOL_NAMES = Object.freeze(["search_schema", "describe_tables", "read_result"] as const);

export type StudioOfferedToolName = (typeof STUDIO_OFFERED_TOOL_NAMES)[number];

/** The two that read the captured inventory. */
export type AgentSchemaToolName = Exclude<StudioOfferedToolName, "read_result">;

/** Every character of a call is worked on for every table, and a name of several quoted parts stays far below this. */
const MAX_CHARACTERS = 500;

export const searchSchemaInput = z.strictObject({
  words: z.array(z.string().min(1).max(MAX_CHARACTERS)).min(1).max(SCHEMA_SEARCH_MAX_WORDS),
  limit: z.number().int().min(1).max(SCHEMA_TOOL_MAX_TABLES).optional(),
});

export const describeTablesInput = z.strictObject({
  tables: z.array(z.string().min(1).max(MAX_CHARACTERS)).min(1).max(SCHEMA_TOOL_MAX_TABLES),
});

export const SCHEMA_TOOL_DEFINITIONS = Object.freeze({
  search_schema: Object.freeze({
    name: "search_schema",
    description: `Find tables by words in their names and in the names of their columns. Pass the words the schema would use, in the language of its names, for example ["invoice", "customer"]. Where the schema inventory has several schemas, the name of one counts too, and alone it finds the tables in it, unless as many tables carry that word themselves. Answers with the names and their columns, the best match first. It reads the schema inventory of this run and sends nothing to the database.`,
    inputSchema: searchSchemaInput,
  }),
  describe_tables: Object.freeze({
    name: "describe_tables",
    description: `Describe tables by name: the columns with their types, the primary key, the columns that refer to other tables, and the indexes. A table too wide for one answer is cut, and its line says how many columns are left out. Pass the names as the schema inventory or search_schema writes them. It reads the schema inventory of this run and sends nothing to the database.`,
    inputSchema: describeTablesInput,
  }),
} satisfies Record<AgentSchemaToolName, AgentToolDefinition>);

export const readResultInput = z.strictObject({
  result: z.string().trim().min(1),
  from: z.number().int().min(1).optional(),
  rows: z.number().int().min(1).optional(),
  columns: z.array(z.string().min(1)).min(1).optional(),
});

export type ReadResultRequest = z.infer<typeof readResultInput>;

export const READ_RESULT_DEFINITION = Object.freeze({
  name: "read_result",
  description:
    "Read another part of a result this conversation already holds, for example r7. from is the first row to show, counted from 1, rows is how many, and columns names the columns to show. The answer is one part, and it says which rows it shows. It sends nothing to the database. To count, sum or rank rows, run a query instead.",
  inputSchema: readResultInput,
} satisfies AgentToolDefinition);

/** Said to a run that holds both tools, and to no other: a run is never told to call what it does not have. */
export const SCHEMA_TOOLS_USE = [
  "The schema inventory can name tables without their columns.",
  "Before you use such a table, call describe_tables for it, and never guess a column.",
  "When no name fits the question, call search_schema with the words the schema would use.",
  "The existing indexes of a table come from describe_tables too.",
].join(" ");

/** The same, for a run that files a report and cites the inventory in it. */
export const SCHEMA_TOOLS_RULE = `${SCHEMA_TOOLS_USE} What both answer is part of the schema inventory: cite it as the inventory.`;
