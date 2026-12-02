import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ObjectTree } from "@/lib/api/object-tree";
import { isPackageFailure, packageFailureAnswer, studioFailureAnswer } from "@/lib/api/package-errors";
import { type ObjectRead, raisedByTreeRead, recordingRaised } from "@/lib/api/session-target";
import { machineColumns } from "@/lib/db/detailed-object";
import { ExecutionProfileError } from "@/lib/db/errors";
import {
  engineAuthor,
  isStudioRefusal,
  providerSentence,
  type ProviderTextScrub,
  type ProviderWords,
  scrubProviderText,
} from "@/lib/db/operations/provider-text";
import { declaredSessionModel, type EngineRecord, servedEngineRecord } from "@/lib/db/server-catalog";
import { containerDepth, isIndexesUnavailable, relationKindIds } from "@/lib/db/object-kinds";
import type { Container, DatabaseObject, ObjectDetail } from "@/lib/db/types";
import { hostCore } from "@/lib/provider-host/instance";
import {
  newMcpCorrelationId,
  recordMcpDecision,
  recordMcpOutcome,
  type McpCallRecord,
  type McpToolAuditReason,
} from "../audit";
import { mcpConnectionUnavailable } from "../availability";
import type { ManagedConnection } from "@/lib/seed";
import { metadataReadAnnotations } from "./annotations";
import {
  DATABASE_ARGUMENT_DESCRIPTION,
  databaseRequiredAnswer,
  type McpDatabaseChoice,
  McpDatabaseChoiceError,
  packageDatabaseChoice,
  providerInDatabase,
} from "./database-choice";
import {
  acquireWithinCall,
  MCP_TIMEOUT_BOUNDS_MS,
  metadataTargetWithinCall,
  mcpObjectTree,
  mcpTargetTree,
  type Raced,
  raceDeadline,
  treeReadWithinCall,
} from "./read-query-limits";
import { type McpStatementTool, mcpTablelessReadTool } from "./statement-arms";
import {
  MCP_CONNECTIONS_UNREADABLE,
  MCP_CONNECTIONS_UNREADABLE_TEXT,
  type McpConnectionContext,
  type McpReach,
  type McpToolCall,
  mcpTextScrub,
} from "../context";
import {
  engineError,
  engineMessage,
  MCP_CANCELLED_TEXT,
  MCP_ENGINE_ERROR_PREFIX,
  MCP_NOT_VISIBLE_TEXT,
  MCP_RESULT_CAP_BYTES,
  MCP_UNTRUSTED_NOTICE,
  ownWordsError,
  ownWordsFailure,
  packageWordsAnswer,
  providerTextError,
  recordOrRefuse,
  resultBytes,
  studioFailure,
  untrustedResult,
  utf8Length,
  type ToolResult,
} from "../output";

/**
 * inspect_schema (#246): one connection's tables, their columns and, on request, their indexes,
 * behind the untrusted-content notice, because every name, type and default here is
 * database content someone else may have written.
 *
 * It lists the kinds an engine declares as relations and nothing else, and a kind whose names are withheld from
 * machine surfaces is never one (`relationKindIds`), so no such name reaches it. An engine that holds no relation at
 * all, as a Kubernetes cluster, whose kinds are all `config`, does not, is refused by name as soon as the connection
 * resolves, before anything is acquired, and the refusal names the statement tool that reads it, which its arm
 * declares (`holdsNoTables`), rather than answering an empty page.
 *
 * On an engine whose record offers execution profiles, a legacy engine's, it acquires under agent-operations, which
 * sends no statement and so is served on every such engine; an engine's granted agent readings decide only which
 * readings agent mode's `inspect_operations` offers, never this acquisition. On a provider package's engine, whose
 * record offers none, it reads the record's read-only metadata session instead (`metadataTargetWithinCall`, clause
 * C-66), opened through the package's own `open` under the read-only policy that sends no statement, so the package may
 * answer it less than it answers the editor, signed in as the seed's agent credential where the seed sets one (C-109);
 * a database named on the call is refused before that open (`packageDatabaseChoice`), since a package's record offers
 * no catalog session. A failure the package's open raised, and one a tree read of the package's session raised
 * (`recordingRaised`, `raisedByTreeRead`), is answered by the record (`packageFailureAnswer`, clause C-112), logged
 * once: behind the notice naming the package where its register row grants the package its own words, and in Studio's
 * sentence naming its code otherwise, a refused execution profile behind that notice in this tool's sentence, as a
 * legacy provider's is. Every other failure on a package's engine is Studio's own, a session that offers
 * no `objects.tree` (`FacetNotOfferedError`) or a defect of Studio's host among them, and is answered in Studio's words
 * with its error record, with no notice, no package named and no package log line (`studioFailure`). A package's
 * sentence in a schema answer, an index read's `unavailable`, reaches the client under the same grant
 * (`providerSentence`). The decision event is written before acquisition and the outcome after, and a call whose record
 * cannot be written runs nothing. The page is fitted to the result cap at a table boundary, and the column and index
 * caps count what they leave out instead of adding fake entries.
 *
 * The host core is read before anything else, so a call made before its install throws `HostCoreBootOrderError` by name,
 * with no record written and nothing opened (docs/providers/CONTRACT.md, clause C-82).
 *
 * One deadline, the call's start plus timeout_ms, covers every provider call, and none starts after it, while one
 * already started runs on. The open's scrub, the acquisition or the read-only metadata session's open, and the database
 * choice each run through `raceDeadline`; the acquisition and the read-only metadata session's open also hand the open
 * the call's wait (`acquireWithinCall`, `metadataTargetWithinCall`), so the host's open releases the call at its
 * deadline or when its request leaves (clause C-81), and the choice's catalog session open is bounded by that race
 * alone. Each container listing, each relation kind's listing and each table's description, and the choice's database
 * listing, is a host core tree call on the call's tree (`mcpTargetTree`, clause C-82), under the call's deadline and
 * the request's signal; a read the call stopped waiting for that fails afterwards is logged under `/api/mcp` by its
 * action, kind and code.
 * Foreign keys come from the description the call makes for columns or indexes anyway, so asking for them alone adds
 * a description only where the engine may declare keys.
 * The schema names are what the last container listing `chooseContainer` made answered, so asking for them sends
 * nothing more.
 */

export const InspectSchemaInputSchema = z.object({
  connection_id: z.string().min(1, "connection_id is required"),
  database: z.string().min(1).optional().describe(DATABASE_ARGUMENT_DESCRIPTION),
  schema: z.string().optional(),
  table: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).default(0),
  include_columns: z.boolean().default(true),
  include_indexes: z.boolean().default(false),
  include_foreign_keys: z
    .boolean()
    .default(false)
    .describe(
      "Also return each table's foreign keys, at most 25, each as column, referenced_table and referenced_column, with foreign_keys_omitted counting the rest, or unavailable on an engine Studio reads no foreign keys on. A composite key comes back as one row per column pair, since no constraint name is returned, and an empty list may also mean the connection's login cannot see the keys.",
    ),
  include_schema_names: z
    .boolean()
    .default(false)
    .describe(
      "Also return schema_names, the names schema can take here, in the engine's order: at most 100 names and 4 KiB of JSON, with schema_names_omitted counting the rest, and no name cut. Where the engine has a level above schemas, they are the ones under the container the session is in, or else the first listed; a connection with no schema level answers unavailable.",
    ),
  timeout_ms: z
    .number()
    .int()
    .min(MCP_TIMEOUT_BOUNDS_MS.min)
    .max(MCP_TIMEOUT_BOUNDS_MS.max)
    .default(MCP_TIMEOUT_BOUNDS_MS.max),
});

const InspectedTableSchema = z.object({
  name: z.string(),
  kind: z.string(),
  columns: z
    .array(
      z.object({
        name: z.string(),
        data_type: z.string(),
        is_nullable: z.boolean(),
        default_value: z.string().nullable(),
        is_primary_key: z.boolean(),
      }),
    )
    .optional(),
  columns_omitted: z.number().int(),
  indexes: z
    .union([
      z.array(z.object({ name: z.string(), columns: z.array(z.string()), is_unique: z.boolean() })),
      z.object({ unavailable: z.string() }),
    ])
    .optional(),
  indexes_omitted: z.number().int(),
  foreign_keys: z
    .union([
      z.array(z.object({ column: z.string(), referenced_table: z.string(), referenced_column: z.string() })),
      z.object({ unavailable: z.string() }),
    ])
    .optional(),
  foreign_keys_omitted: z.number().int().optional(),
});

const InspectSchemaOutputSchema = z.object({
  connection_id: z.string(),
  database: z.string().optional(),
  schema: z.string(),
  schema_names: z.union([z.array(z.string()), z.object({ unavailable: z.string() })]).optional(),
  schema_names_omitted: z.number().int().optional(),
  total_tables: z.number().int(),
  offset: z.number().int(),
  limit: z.number().int(),
  has_more: z.boolean(),
  next_offset: z.number().int().nullable(),
  tables: z.array(InspectedTableSchema),
});

export type InspectSchemaInput = z.infer<typeof InspectSchemaInputSchema>;
type InspectedTable = z.infer<typeof InspectedTableSchema>;
type PageResult = z.infer<typeof InspectSchemaOutputSchema>;

const INSPECT_SCHEMA_TITLE = "Inspect schema";
export const INSPECT_SCHEMA_DESCRIPTION = `List the tables of one connection with their columns and, on request, their indexes. Works on every engine that holds tables. An engine whose objects are not tables refuses it, and the refusal names the tool that reads it, as list_connections' read_tool does. Columns an engine only inferred from sampled data are left out, so a table may hold fields this list does not show. Pages with limit and offset; has_more and next_offset say when more tables exist. It opens the connection under Studio's operations profile, which sends no statement, so on some engines it does not prove the login read-only and may list a connection whose statement tool refuses that login. ${MCP_UNTRUSTED_NOTICE}`;

const MAX_COLUMNS = 50;
const MAX_INDEXES = 25;
const MAX_FOREIGN_KEYS = 25;
const FOREIGN_KEYS_UNAVAILABLE_TEXT = "Studio reads no foreign keys on this engine.";
const MAX_SCHEMA_NAMES = 100;
const MAX_SCHEMA_NAMES_BYTES = 4_096;
const NO_SCHEMA_LEVEL_TEXT =
  "This connection has no schema level: its tables are read at its root, and inspect_schema takes no schema.";
const SCHEMA_NOT_FOUND_TEXT =
  "This connection has no schema of that name. Call inspect_schema without schema to read the default one, or with include_schema_names set to true to list the schemas it can read.";
const FIRST_TABLE_OVER_CAP_TEXT =
  "The first table on this page is larger than the 32 KiB result limit on its own. Call inspect_schema again for it with limit 1 and include_columns, include_indexes, include_foreign_keys and include_schema_names set to false.";
const FIRST_TABLE_OVER_CAP_BARE_TEXT =
  "The first table on this page does not fit the 32 KiB result limit even without its columns and indexes, so it cannot be listed here.";

/** The timeout answer in this tool's words, since `timeoutText` speaks of a statement; more time is offered below the most. */
function inspectSchemaTimeoutText(timeoutMs: number): string {
  const more = timeoutMs < MCP_TIMEOUT_BOUNDS_MS.max ? `, or raise timeout_ms up to ${MCP_TIMEOUT_BOUNDS_MS.max}` : "";
  return `inspect_schema did not finish within timeout_ms (${timeoutMs} ms), and a read it already sent, or the connection it was opening, may still be running. Call it again with table naming one table or with a smaller limit${more}.`;
}

/** A call the deadline or the signal stopped between or during its provider calls. */
class InspectStopped extends Error {
  constructor(readonly reason: "mcp_timeout" | "mcp_cancelled") {
    super(reason);
  }
}

/** The route MCP's answers and logs name. */
const MCP_ROUTE = "/api/mcp";

/** The lead of a provider's execution profile refusal, before its own words behind the notice naming it. */
const PROFILE_REFUSED_LEAD = "inspect_schema cannot run on this connection: ";

/** One provider call of the call, raced against its signal and deadline: its value, its own error, or the stop. */
type Step = <T>(work: () => Promise<T>) => Promise<T>;

function deadlineStep(signal: AbortSignal, deadline: number): Step {
  return async (work) => stepOf(await raceDeadline(work, signal, deadline));
}

/** A raced step's value, its own error thrown, or the stop thrown as `InspectStopped`. */
function stepOf<T>(raced: Raced<T>): T {
  if (raced.kind === "settled") return raced.value;
  if (raced.kind === "failed") throw raced.error;
  throw new InspectStopped(raced.kind === "timeout" ? "mcp_timeout" : "mcp_cancelled");
}

/** One tree read of the call, its end answered as a raced step's: its value, its own error, or the stop. */
function treeStep(signal: AbortSignal): Step {
  return async (read) => stepOf(await treeReadWithinCall(read, signal));
}

/** The database choice, its listing's stop thrown as `InspectStopped`. */
function choiceOf(choice: McpDatabaseChoice): Exclude<McpDatabaseChoice, { readonly kind: "cancelled" | "timeout" }> {
  if (choice.kind === "cancelled" || choice.kind === "timeout") return stepOf<never>(choice);
  return choice;
}

/**
 * The refusal of an engine that holds no table, naming it by its record's display name, a legacy engine's connection
 * form label, and the statement tool that reads it.
 */
function tablelessText(engine: EngineRecord, tool: McpStatementTool): string {
  return `${engine.displayName} holds no table for inspect_schema to list. Read this connection with ${tool}.`;
}

/** Where a level was listed, `listed` is what its last listing answered: the deepest one, or the empty one above it. */
type ContainerChoice =
  | { readonly kind: "root" }
  | { readonly kind: "found"; readonly container: Container; readonly listed: readonly Container[] }
  | { readonly kind: "none"; readonly listed: readonly Container[] }
  | { readonly kind: "not-found" };

/**
 * The container the page is read from: at each level above the deepest the one the session is in,
 * or the first listed, and at the deepest the named schema, preferring an exact match and falling
 * back to case-insensitive, or the same default. An engine that declares no level is read at its root;
 * a level that lists nothing leaves nothing to read.
 */
async function chooseContainer(tree: ObjectTree, schema: string | undefined, step: Step): Promise<ContainerChoice> {
  const depth = containerDepth(tree.objectModel);
  const wanted = schema?.toLowerCase();
  if (depth === 0) return wanted === undefined ? { kind: "root" } : { kind: "not-found" };
  let parent: readonly string[] | undefined;
  for (let level = 0; ; level += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each level lists inside the container the level above chose.
    const containers = await step(() => tree.listContainers(parent));
    const deepest = level === depth - 1;
    const named = deepest && wanted !== undefined;
    const chosen = named
      ? (containers.find((candidate) => candidate.name === schema) ??
        containers.find((candidate) => candidate.name.toLowerCase() === wanted))
      : (containers.find((candidate) => candidate.isSessionDefault === true) ?? containers[0]);
    if (chosen === undefined) return named ? { kind: "not-found" } : { kind: "none", listed: containers };
    if (deepest) return { kind: "found", container: chosen, listed: containers };
    parent = chosen.path;
  }
}

/**
 * One table of the page. `declaresForeignKeys` is the provider's editor gate (`ProviderCapabilities.declaresForeignKeys`),
 * read off the provider the call holds, and on a provider package's engine its declared object model's
 * `declaresForeignKeys` (clause M-89), read off its record: false only where the model states false, as the editor gate
 * reads an absent claim. `words` is how a provider's sentence in the
 * answer reaches the client (`providerSentence`).
 */
async function inspectTable(
  tree: ObjectTree,
  declaresForeignKeys: boolean,
  object: DatabaseObject,
  args: InspectSchemaInput,
  step: Step,
  words: ProviderWords,
): Promise<InspectedTable> {
  const readsForeignKeys = args.include_foreign_keys && declaresForeignKeys;
  const detail =
    args.include_columns || args.include_indexes || readsForeignKeys
      ? await step(() => tree.describeObject(object.path, object.kind))
      : null;
  // Before the cap and the count: a column the engine only inferred from sampled data is named by the data, so it
  // never reaches a client, and `columns_omitted` keeps meaning "beyond the 50-column cap".
  const columns = machineColumns(detail?.columns ?? []);
  const indexesUnavailable = isIndexesUnavailable(detail?.indexes);
  const indexes = Array.isArray(detail?.indexes) ? detail.indexes : [];
  return {
    name: object.name,
    kind: object.kind,
    ...(args.include_columns
      ? {
          columns: columns.slice(0, MAX_COLUMNS).map((column) => ({
            name: column.name,
            data_type: column.type,
            is_nullable: column.nullable,
            default_value: column.defaultValue ?? null,
            is_primary_key: column.isPrimary,
          })),
        }
      : {}),
    columns_omitted: args.include_columns ? Math.max(0, columns.length - MAX_COLUMNS) : 0,
    ...(args.include_indexes
      ? {
          indexes: indexesUnavailable
            ? // The provider's sentence for a refused index read, under the record's grant of its words, then
              // scrubbed, redacted and cut as an engine message is.
              { unavailable: engineMessage(providerSentence(words, detail.indexes.unavailable), words.scrub) }
            : indexes
                .slice(0, MAX_INDEXES)
                .map((index) => ({ name: index.name, columns: [...index.columns], is_unique: index.unique })),
        }
      : {}),
    indexes_omitted: args.include_indexes && !indexesUnavailable ? Math.max(0, indexes.length - MAX_INDEXES) : 0,
    ...(args.include_foreign_keys ? foreignKeysOf(readsForeignKeys ? detail : null) : {}),
  };
}

/** The described table's first 25 keys with the rest counted, or unavailable where no description read them (null). */
function foreignKeysOf(detail: ObjectDetail | null): Pick<InspectedTable, "foreign_keys" | "foreign_keys_omitted"> {
  if (detail === null) return { foreign_keys: { unavailable: FOREIGN_KEYS_UNAVAILABLE_TEXT } };
  const keys = detail.foreignKeys;
  return {
    foreign_keys: keys.slice(0, MAX_FOREIGN_KEYS).map((key) => ({
      column: key.columnName,
      referenced_table: key.referencedTable,
      referenced_column: key.referencedColumn,
    })),
    foreign_keys_omitted: Math.max(0, keys.length - MAX_FOREIGN_KEYS),
  };
}

/** The listed names in the provider's order while 100 and 4 KiB of JSON hold, the rest counted; no name is cut. */
function schemaNamesOf(listed: readonly Container[]): Pick<PageResult, "schema_names" | "schema_names_omitted"> {
  const names: string[] = [];
  let bytes = utf8Length("[]");
  for (const container of listed) {
    const cost = utf8Length(JSON.stringify(container.name)) + (names.length === 0 ? 0 : 1);
    if (names.length === MAX_SCHEMA_NAMES || bytes + cost > MAX_SCHEMA_NAMES_BYTES) break;
    names.push(container.name);
    bytes += cost;
  }
  return { schema_names: names, schema_names_omitted: listed.length - names.length };
}

/** One page of tables, behind the notice naming `author`, the provider that relayed them. */
function pageResult(
  args: InspectSchemaInput,
  container: Container | null,
  names: Pick<PageResult, "schema_names" | "schema_names_omitted">,
  total: number,
  tables: readonly InspectedTable[],
  cutByCap: boolean,
  author: string,
): ToolResult {
  const hasMore = cutByCap || args.offset + tables.length < total;
  return untrustedResult(
    {
      connection_id: args.connection_id,
      ...(args.database === undefined ? {} : { database: args.database }),
      schema: container?.name ?? "default",
      ...names,
      total_tables: total,
      offset: args.offset,
      limit: args.limit,
      has_more: hasMore,
      next_offset: hasMore ? args.offset + tables.length : null,
      tables: [...tables],
    },
    author,
  );
}

/**
 * The objects the page is read from: every kind the engine declares with the relation role, in
 * declared order, because not every engine has a "table" kind. MongoDB lists collections and
 * views, Redis keyspaces, the search engines indexes, and a LibreDB store holds collections and
 * keyspaces beside its tables. Each object is later described under its own kind. Each kind is its own tree read, all
 * of them concurrent, and the first failure is the listing's.
 */
async function listRelations(tree: ObjectTree, container: readonly string[]): Promise<DatabaseObject[]> {
  const kinds = relationKindIds(tree.objectModel);
  return (await Promise.all(kinds.map((kind) => tree.listObjects(container, kind)))).flat();
}

async function readPage(
  tree: ObjectTree,
  declaresForeignKeys: boolean,
  args: InspectSchemaInput,
  signal: AbortSignal,
  step: Step,
  words: ProviderWords,
  author: string,
): Promise<{ readonly result: ToolResult; readonly failure?: McpToolAuditReason }> {
  const choice = await chooseContainer(tree, args.schema, step);
  if (choice.kind === "not-found")
    return { result: ownWordsError(SCHEMA_NOT_FOUND_TEXT), failure: "mcp_schema_not_found" };
  const names = !args.include_schema_names
    ? {}
    : choice.kind === "root"
      ? { schema_names: { unavailable: NO_SCHEMA_LEVEL_TEXT } }
      : schemaNamesOf(choice.listed);
  const container = choice.kind === "found" ? choice.container : null;
  const objects = choice.kind === "none" ? [] : await step(() => listRelations(tree, container?.path ?? []));
  const wanted = args.table?.toLowerCase();
  const filtered = wanted === undefined ? objects : objects.filter((object) => object.name.toLowerCase() === wanted);
  const tables: InspectedTable[] = [];
  for (const object of filtered.slice(args.offset, args.offset + args.limit)) {
    if (signal.aborted) return { result: ownWordsError(MCP_CANCELLED_TEXT), failure: "mcp_cancelled" };
    // oxlint-disable-next-line no-await-in-loop -- one table at a time, so the page stops at the result cap.
    const table = await inspectTable(tree, declaresForeignKeys, object, args, step, words);
    if (
      resultBytes(pageResult(args, container, names, filtered.length, [...tables, table], false, author)) >
      MCP_RESULT_CAP_BYTES
    ) {
      if (tables.length > 0)
        return { result: pageResult(args, container, names, filtered.length, tables, true, author) };
      const bare =
        !args.include_columns && !args.include_indexes && !args.include_foreign_keys && !args.include_schema_names;
      return {
        result: ownWordsError(bare ? FIRST_TABLE_OVER_CAP_BARE_TEXT : FIRST_TABLE_OVER_CAP_TEXT),
        failure: "mcp_result_too_large",
      };
    }
    tables.push(table);
  }
  return { result: pageResult(args, container, names, filtered.length, tables, false, author) };
}

/** The tree a call reads its page from, or the answer that ended the call before one was built. */
type CallTree =
  | { readonly kind: "tree"; readonly tree: ObjectTree; readonly declaresForeignKeys: boolean }
  | { readonly kind: "answered"; readonly result: ToolResult; readonly failure: McpToolAuditReason };

/**
 * The call of a provider package's session a failure is answered by (`packageFailureAnswer`): the read-only metadata
 * session's open, then its tree reads, with every value the session's tree function raised (`recordingRaised`).
 */
type PackageCall =
  | { readonly call: "open" }
  | { readonly call: "tree read"; readonly raised: ReadonlyMap<unknown, ObjectRead> };

/**
 * The tree of a connection whose record offers execution profiles: the provider acquired under agent-operations
 * within the call, in the database the call names on a connection that reaches a whole server (#1530), and its object
 * tree within the call (`mcpObjectTree`).
 */
async function profiledTree(
  args: InspectSchemaInput,
  call: McpToolCall,
  connection: ManagedConnection,
  deadline: number,
  step: Step,
  scrub: ProviderTextScrub,
  author: string,
): Promise<CallTree> {
  const acquired = stepOf(await acquireWithinCall(call, connection, "agent-operations", deadline));
  // The race bounds the choice's catalog session open, which no tree read reaches; its listing ends at the same
  // deadline and signal on the host, whichever settles first.
  const choice = choiceOf(await step(() => providerInDatabase(acquired, args.database, call.signal, deadline)));
  if (choice.kind === "provider-refused") {
    return {
      kind: "answered",
      result: providerTextError("The database could not be opened: ", choice.error, scrub, author),
      failure: "mcp_execution_failed",
    };
  }
  // The databases the call could name are database content: behind the notice naming the provider, never spliced
  // into Studio's sentence.
  if (choice.kind === "database-required") {
    return { kind: "answered", result: databaseRequiredAnswer(choice, author), failure: "mcp_execution_failed" };
  }
  return {
    kind: "tree",
    tree: mcpObjectTree(choice.provider, call.signal, deadline),
    declaresForeignKeys: choice.provider.getCapabilities().declaresForeignKeys !== false,
  };
}

/**
 * The tree of a provider package's connection: the database choice made before any open (`packageDatabaseChoice`), the
 * record's read-only metadata session opened within the call (`metadataTargetWithinCall`), and its object tree within
 * the call (`mcpTargetTree`) over the session's tree recording what it raised, with whether `engine`'s declared object
 * model claims foreign keys. `failing` names the package's call a failure is answered by while each runs.
 */
async function packageTree(
  engine: EngineRecord,
  args: InspectSchemaInput,
  call: McpToolCall,
  connection: ManagedConnection,
  deadline: number,
  failing: { current?: PackageCall },
): Promise<CallTree> {
  packageDatabaseChoice(args.database);
  failing.current = { call: "open" };
  const target = stepOf(await metadataTargetWithinCall(call, connection, deadline));
  const raised = new Map<unknown, ObjectRead>();
  failing.current = { call: "tree read", raised };
  return {
    kind: "tree",
    tree: mcpTargetTree(recordingRaised(target, raised), call.signal, deadline),
    declaresForeignKeys: declaredSessionModel(engine)?.declaresForeignKeys !== false,
  };
}

/**
 * The answer to `error`, a failure of `failing`'s call of `engine`'s package, or null for a failure the package's call
 * did not raise or that is Studio's own (`isPackageFailure`): the record's answer (`packageFailureAnswer`, which logs it
 * once), behind the notice naming the package where its register row grants the package its own words, and in
 * Studio's sentence with its error record otherwise. A refused execution profile on a granted engine is the package's
 * own refusal at any call of its session, the open or the tree read, so it reads in this tool's sentence behind the
 * notice, as a legacy provider's refusal does, and never as the database's failure.
 */
function packageAnswer(
  engine: EngineRecord,
  failing: PackageCall | undefined,
  error: unknown,
  scrub: ProviderTextScrub,
  author: string,
): ToolResult | null {
  if (failing === undefined || !isPackageFailure(engine, error)) return null;
  if (failing.call === "tree read" && !raisedByTreeRead(failing.raised, error)) return null;
  const answered = packageFailureAnswer(engine, failing.call, error, scrub, MCP_ROUTE);
  if (answered instanceof ExecutionProfileError && engine.grants.ownWords === "scrubbed")
    return providerTextError(PROFILE_REFUSED_LEAD, answered, scrub, author);
  return packageWordsAnswer(engine, answered, scrub, author);
}

export async function inspectSchema(args: InspectSchemaInput, call: McpToolCall): Promise<ToolResult> {
  // First: a call made before the host core is installed throws by name, with no record written and nothing opened, so
  // Studio's boot-order defect is never answered as the database's error.
  hostCore();
  const deadline = Date.now() + args.timeout_ms;
  const step = deadlineStep(call.signal, deadline);
  const record: McpCallRecord = {
    action: "inspect_schema",
    user: call.context.caller.username,
    correlationId: newMcpCorrelationId(),
  };
  const refuse = (reason: McpToolAuditReason, text: string) =>
    recordOrRefuse(() => recordMcpDecision(record, reason)) ?? ownWordsError(text);

  if (call.signal.aborted) return refuse("mcp_cancelled", MCP_CANCELLED_TEXT);
  const connection = await call.context.resolve(args.connection_id);
  if (connection === MCP_CONNECTIONS_UNREADABLE)
    return refuse("mcp_connections_unreadable", MCP_CONNECTIONS_UNREADABLE_TEXT);
  if (connection === null) return refuse("mcp_connection_not_visible", MCP_NOT_VISIBLE_TEXT);

  const resolved: McpCallRecord = { ...record, connectionName: connection.seedId };
  // Ahead of any acquisition and of the tableless check: a connection no MCP open can serve for this caller, one whose
  // type names no provider included, is refused with the sentence list_connections lists it with, so no provider is
  // built for an open that would be refused and no per-engine fact is read for a type that names no engine.
  const unavailable = mcpConnectionUnavailable(call.context.caller, connection);
  if (unavailable !== null)
    return recordOrRefuse(() => recordMcpDecision(resolved, "mcp_execution_failed")) ?? ownWordsError(unavailable);
  // Ahead of any acquisition too, so no provider is built or dialled for an engine with no table to list.
  const tableless = mcpTablelessReadTool(connection.type);
  if (tableless !== null)
    return (
      recordOrRefuse(() => recordMcpDecision(resolved, "mcp_execution_failed")) ??
      ownWordsError(tablelessText(servedEngineRecord(connection.type), tableless))
    );
  const unrecorded = recordOrRefuse(() => recordMcpDecision(resolved));
  if (unrecorded !== null) return unrecorded;

  const startedAt = Date.now();
  const finish = (result: ToolResult, failure?: McpToolAuditReason): ToolResult =>
    recordOrRefuse(() => recordMcpOutcome(resolved, Date.now() - startedAt, failure)) ?? result;

  // Availability refused every type the catalog serves no record of, so the record is read.
  const engine = servedEngineRecord(connection.type);
  // The listed connection's own values until the open has read Vault; then the open's scrub, over its secrets as
  // resolved, which every provider text this call answers with passes.
  let scrub = mcpTextScrub(connection, engine);
  const author = engineAuthor(engine);
  const failing: { current?: PackageCall } = {};
  try {
    scrub = await step(() => call.context.textScrub(connection));
    const opened = engine.offers.executionProfiles
      ? await profiledTree(args, call, connection, deadline, step, scrub, author)
      : await packageTree(engine, args, call, connection, deadline, failing);
    if (opened.kind === "answered") return finish(opened.result, opened.failure);
    if (call.signal.aborted) return finish(ownWordsError(MCP_CANCELLED_TEXT), "mcp_cancelled");
    const words: ProviderWords = { scrub, ownWords: engine.grants.ownWords, route: MCP_ROUTE };
    const { result, failure } = await readPage(
      opened.tree,
      opened.declaresForeignKeys,
      args,
      call.signal,
      treeStep(call.signal),
      words,
      author,
    );
    return finish(result, failure);
  } catch (caught) {
    // A failure that is not the package's is answered as Studio's own, a socket egress refusal from core's record of it.
    const error = studioFailureAnswer(caught);
    if (error instanceof InspectStopped) {
      const text = error.reason === "mcp_timeout" ? inspectSchemaTimeoutText(args.timeout_ms) : MCP_CANCELLED_TEXT;
      return finish(ownWordsError(text), error.reason);
    }
    const answered = packageAnswer(engine, failing.current, error, scrub, author);
    if (answered !== null) return finish(answered, "mcp_execution_failed");
    // Studio's own database choice refusal, raised in this tool layer: its words, with no failure record.
    if (error instanceof McpDatabaseChoiceError) {
      return finish(ownWordsError(scrubProviderText(scrub, error.message)), "mcp_execution_failed");
    }
    // On a package's engine, what the package's call did not raise is Studio's own, never the package's or the
    // database's.
    if (!engine.offers.executionProfiles) return finish(studioFailure(error, scrub), "mcp_execution_failed");
    // #1462: the agent-operations profile runs the same role check as agent-read-only
    // (factory.ts), so a superuser seed refuses here too. A refusal Studio wrote reads in
    // Studio's words, scrubbed - no notice, no "The database refused or failed the call:"
    // prefix; one a provider wrote comes behind a notice naming that provider, exactly as
    // run_read_query answers each.
    if (error instanceof ExecutionProfileError && !isStudioRefusal(error)) {
      return finish(providerTextError(PROFILE_REFUSED_LEAD, error, scrub, author), "mcp_execution_failed");
    }
    if (error instanceof ExecutionProfileError) {
      return finish(ownWordsFailure(scrubProviderText(scrub, error.message), error, scrub), "mcp_execution_failed");
    }
    return finish(engineError(MCP_ENGINE_ERROR_PREFIX, error, scrub, author), "mcp_execution_failed");
  }
}

/** Its hints are the reached engines' (`metadataReadAnnotations`); without a reach, the read-only hints. */
export function registerInspectSchema(server: McpServer, context: McpConnectionContext, reach?: McpReach): void {
  server.registerTool(
    "inspect_schema",
    {
      title: INSPECT_SCHEMA_TITLE,
      description: INSPECT_SCHEMA_DESCRIPTION,
      inputSchema: InspectSchemaInputSchema,
      outputSchema: InspectSchemaOutputSchema,
      annotations: metadataReadAnnotations(reach),
    },
    (args, ctx) => inspectSchema(args, { context, signal: ctx.mcpReq.signal }),
  );
}
