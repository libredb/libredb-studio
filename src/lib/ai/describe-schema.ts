/**
 * The AI description of a database's schema, for `POST /api/ai/describe-schema` and for an embedding host's own route.
 *
 * One module holds the request's checks, both prompts and the fence around the schema context, so the route and
 * `describeSchema` of `@libredb/studio/providers` cannot answer differently (#3750, control 0.11). It opens no database
 * connection: the context is text the caller already holds.
 */

import { fenceForPrompt } from "@/lib/ai/prompt-fence";
import { createLLMProvider } from "@/lib/llm";
import { MAX_SCHEMA_CONTEXT_CHARS } from "@/lib/llm/types";

/** What a schema description is written from. */
export interface SchemaDescriptionInput {
  /** `table` describes one table; `full`, and no mode, writes an overview of the whole schema. */
  readonly mode?: "table" | "full";
  /** The schema as text, at most 30,000 characters (`MAX_SCHEMA_CONTEXT_CHARS`). */
  readonly schemaContext: string;
  /** The engine's type id, at most 64 characters; the prompt names SQL without one. */
  readonly databaseType?: string;
}

export interface SchemaDescriptionOptions {
  /** Ends the model's request, and the stream it answers, when it aborts: a host route passes its request's own. */
  readonly signal?: AbortSignal;
}

/** A request the description refuses in its own sentence: 400 for a malformed member, 413 for a context past the budget. */
export class SchemaDescriptionRefusal extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413,
  ) {
    super(message);
    this.name = "SchemaDescriptionRefusal";
  }
}

const tablePrompt = (databaseType: string): string =>
  `You are a database documentation expert. Given a table schema, generate clear, concise documentation.

For each table, provide:
1. **Purpose**: What this table stores and its role in the system
2. **Key Columns**: Brief description of important columns
3. **Relationships**: Detected foreign keys and relationships
4. **Usage Notes**: Common query patterns or important constraints

Format as markdown. Be concise but informative. Database type: ${databaseType}.`;

const overviewPrompt = (databaseType: string): string =>
  `You are a database documentation expert. Generate comprehensive database documentation.

Given the full schema, provide:
1. **Database Overview**: High-level summary of the database's purpose
2. **Entity Relationship Summary**: How tables relate to each other
3. **Table Descriptions**: Brief purpose of each table (one line each)
4. **Data Flow**: How data typically flows through the system
5. **Key Observations**: Naming conventions, patterns, potential issues

Format as clean markdown. Be concise. Database type: ${databaseType}.`;

/**
 * The model's documentation of `input`, in markdown, as the byte stream the configured model answers (`LLM_*`).
 *
 * A caller hands it on whole as a response's body. The input often arrives as a browser's JSON, so its members are
 * checked here whatever their declared types say, before any model is asked. It asks the model on every call and holds no
 * session and no rate limit, which are the calling route's.
 *
 * @throws SchemaDescriptionRefusal for an input it does not describe; the model client's own error otherwise.
 */
export async function describeSchema(
  input: SchemaDescriptionInput,
  options?: SchemaDescriptionOptions,
): Promise<ReadableStream<Uint8Array>> {
  const { schemaContext, databaseType, mode } = input;
  if (typeof schemaContext !== "string" || !schemaContext) {
    throw new SchemaDescriptionRefusal("Schema context is required and must be a string.", 400);
  }
  if (databaseType !== undefined && (typeof databaseType !== "string" || databaseType.length > 64)) {
    throw new SchemaDescriptionRefusal("Database type must be a string of at most 64 characters.", 400);
  }
  if (schemaContext.length > MAX_SCHEMA_CONTEXT_CHARS) {
    throw new SchemaDescriptionRefusal("The schema context is too large for AI documentation.", 413);
  }

  const provider = await createLLMProvider();
  const systemPrompt = mode === "table" ? tablePrompt : overviewPrompt;
  return provider.stream({
    messages: [
      { role: "system", content: systemPrompt(databaseType || "SQL") },
      { role: "user", content: `Generate documentation for:\n\n${fenceForPrompt(schemaContext, "describe-schema")}` },
    ],
    signal: options?.signal,
  });
}
