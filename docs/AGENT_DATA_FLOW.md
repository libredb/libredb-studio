# What leaves the machine

This page says what Studio sends to a model provider, when, and to whom.
It is for an operator or a security reviewer deciding whether to configure a model.
How the agent is turned on and bounded is in [AGENT.md](./AGENT.md), and the security controls it relies on are rows 3.4 and 3.5 of [SECURITY_CONTROLS.md](./SECURITY_CONTROLS.md).

## Where a request goes

Every model request goes to the one provider configured through `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`, `LLM_API_URL` and, for `openai` only, `LLM_MODEL_EFFORT`.
`LLM_CONTEXT_WINDOW` is read by Studio and sent nowhere.
The agent and the other AI features read that configuration through the same code (`src/lib/llm`, and `src/lib/agent/model-adapter.ts` for the agent).

| `LLM_PROVIDER` | Where the agent's requests go |
| --- | --- |
| `gemini` | `LLM_API_URL` when set, Google's own endpoint otherwise. |
| `openai` | The Responses API under `LLM_API_URL`, `https://api.openai.com/v1` when unset; every call is sent with `store: false`. |
| `ollama`, `custom` | `LLM_API_URL` followed by `/chat/completions`. |

Three properties hold by construction (`src/lib/agent/provider-registry.ts`):

- Every setting is passed to the model SDK explicitly, so the SDK's own environment variables, such as `OPENAI_API_KEY`, never authenticate a run.
- A keyless Ollama gets a fixed placeholder token, and a keyless custom endpoint gets no `Authorization` header.
- A model is never named by a bare id, so the AI SDK's hosted gateway is never reached.

`LLM_API_KEY` is the one credential that leaves: it authenticates the request to the provider and is in no prompt.

## When nothing leaves

- With no model configured there is no agent and no AI feature; every agent route that reaches a run answers 404.
  A model is configured when the configuration validates, not when a key is set: `ollama`, and `custom` with an `LLM_API_URL`, need no key.
- `GET /api/agent/config` makes no model call.
- Opening the rail calls no model; the first model call happens when the user presses Start.
  It does ask the model server for the model's context window, as the next section says.
- Every other AI feature fires only on a control the user presses.

## The context window request

When the rail opens, when a run in it changes its state, and before a run's first turn, the server asks where the model is served for the model's context window (`src/lib/agent/context/window/readers.ts`).
These are `GET` requests to the configured host with the credential of a model call, and they carry nothing of the user's and nothing from a database.
A redirect is not followed.

| `LLM_PROVIDER` | What is asked |
| --- | --- |
| `gemini` | The configured model's own entry, which has its name in the path. |
| `openai` | Nothing on `api.openai.com` and OpenAI's regional hosts below it, whose windows Studio ships as a table. Any other host is asked what `custom` is asked. |
| `ollama` | `/api/ps`, the models in memory. |
| `custom` | The model list, then `/api/ps`, then `/api/v1/models`, until one states the window. |

Before a run's first turn only, a server that answers `/api/ps` as Ollama does is also sent `POST /api/generate`, which carries the model's name and no prompt, so that the model is loaded with the size the run gets.

## Before a run: the probe

Before an Agent-mode run opens, the model is asked once to call a trivial tool (`PROBE_PROMPT` in `src/lib/agent/capability-probe.ts`).
The prompt is a fixed server string and carries nothing of the user's.
A positive answer is kept for the life of the process.
Plan mode is never probed.

## The classification, before any run

When the user presses Start with the workflow left on Automatic, the objective leaves before a run exists.
`POST /api/agent/classify` asks the model to name one of the workflows that open on the connection (`classifyAgentWorkflow` in `src/lib/agent/workflow-classifier.ts`).

It sends a fixed system text listing those workflows, and the objective verbatim as the user message.
No database content is in it: no catalog is read and no connection is opened.
It is one call with no tools and no retries, at most 16 output tokens (1024 for `openai`, whose reasoning counts against the cap), and 8 seconds; on any failure the run opens as an unclassified investigation.
Naming the workflow under Advanced skips the call.

## What a run sends

Each request of a run holds these parts, in either mode and on any engine; [How a request is built](./AGENT.md#how-a-request-is-built) has their order and when they are shortened:

1. The system instructions, which are server text only.
2. The objective, verbatim, at most 4,000 characters.
   What the person attached to it goes with it, fenced: at most four texts, errors, table names or statements, of at most 16,000 characters each and 16,000 more for the tab around a selection ([What a person attaches to a question](./AGENT.md#what-a-person-attaches-to-a-question)).
   The rows of a result are never attached.
3. When the run continues a conversation, its earlier questions, at most 10% of the window and 16,000 tokens ([The conversation a run belongs to](./AGENT.md#the-conversation-a-run-belongs-to)).
   Each is the question, what the person attached to it, the queries its answer rests on, a fenced digest of each result and the answer.
   A digest holds the row count and the column names and, while the rows are held, the smallest and largest value of each column of numbers or dates.
   It never holds the rows, but an answer can quote them.
   `LIBREDB_AGENT_THREAD_CONTEXT=false` turns this off.
4. The schema inventory: the names of the objects and, for as many as fit, their column names, column types, keys and what the keys refer to, fenced, at most 20% of the model's context window and 24,000 tokens ([What the model sees of a schema](./AGENT.md#what-the-model-sees-of-a-schema)).
   The `operations` workflow is sent object and index names only, at most 6,000 characters (`OPERATIONS_INVENTORY_MAX_CHARS`).
   The server reads it before the first turn through the connection's provider; no row of a user table is read for it.
   A provider may work out a document collection's fields from a sample of stored documents: no value from them is sent, but such a field name is derived from data.
   When the reading cannot be taken, a server sentence saying why goes in its place.
   When only the foreign keys or the indexes could not be read, a sentence in the inventory names the part and the reason, which can be the engine's error text.

An Agent-mode run also sends, for each call the model asked for:

5. More of the same inventory, fenced: what `search_schema` and `describe_tables` find in it, index names included, at most 5% of the window and 8,000 tokens per answer.
6. The part of the returned rows that fits 5% of the window, at most 8,000 tokens, with facts over all of them, fenced, or the engine's error text, or the server's refusal ([What the model sees of a result](./AGENT.md#what-the-model-sees-of-a-result)).
   The facts hold the smallest and largest value of each column of numbers or dates.
   A plan or a profile may take twice that.
   The model can ask for the other rows with `read_result`, also for those of an earlier question of the conversation while they are held.
7. In the `operations` workflow, the rows of each curated reading the engine declares.
   A reading of the server's own sessions or slow statements can carry other users' statement text and user names.
8. In place of older steps, and on a resumed run of everything the run did before, a line for each: the result's name and row count, the names of its first 12 columns, fenced, and the statement the model wrote (`progressLines` in `src/lib/agent/investigation.ts`).
   The rows are not sent again unless the model asks for them.

Everything derived from the database is wrapped in an untrusted-content fence before it reaches a prompt (`src/lib/ai/untrusted-content.ts`), so a name or a value written into the database is never read as Studio's instruction.
A model's own earlier messages are sent back defanged the same way.
The fence marks text as data; it does not stop a model from being persuaded by it, which is why every write is refused by the engine and not by the model.

## How much can leave

The frozen execution policies bound one run's egress (`AGENT_WORKFLOW_BUDGETS` in `src/lib/agent/execution-policy.ts`):

| Bound | Value | What it caps |
| --- | --- | --- |
| `maxResultRows` and `maxResultBytes` | 200 rows and 256 KiB | One read. The model is shown the part of it that fits. |
| `maxStatementsPerRun` | 18-45, by workflow | Reads per run across its drives, grounding reads and repairs included. |
| `contextBudget` | 20% and 5% of the window, at most 24,000 and 8,000 tokens | The schema inventory, and one answer from it or one result. |
| `OPERATIONS_INVENTORY_MAX_CHARS` | 6000 | The names an `operations` run is sent. |
| `AGENT_MAX_OBJECTIVE_LENGTH` | 4000 | The objective. |
| `AGENT_MAX_ATTACHMENTS` and `AGENT_MAX_ATTACHED_CHARACTERS` | 4 and 16000 | What a person attaches to it. |
| `maxModelTurns` | 20-60, by workflow | Model calls per drive. |

The server's own catalog reads may answer up to 50,000 rows and 16 MiB each; their rows stay on the server, and what the model gets of them is the schema inventory above.
A read over a bound is refused, not truncated, so a stored result is whole, and the model is told which part of it it sees.
The rows are counted after the driver returned them, so an oversized read is still paid for at the database.
Each row's bytes are counted by the provider and again by Studio (`holdReadOnlyRows` in `src/lib/db/operations/read-only-statement.ts`).

## What never leaves

- Database credentials.
  A run stores a connection id and no credential (`src/lib/agent/state-guard.ts`), and no message carries a host, a port, a user or a password.
  A provider's error text could echo one, so Studio withholds any provider error, warning or notice that holds a credential of the connection, in plain, base64, URL-encoded or JSON-escaped form, before it reaches a prompt, the ledger, a response or a log line (`src/lib/db/operations/provider-text.ts`).
  It does not catch a secret that is only part of a value, an echo in another letter case, or database rows, which are never scrubbed.
- A column a provider only inferred from stored rows and marked `sampled`: `machineColumns` (`src/lib/db/detailed-object.ts`) removes it before any model or MCP client sees the schema.
- Cell values from a profile: the `database-assessment` profile sends counts computed inside the database and no minimum or maximum (`src/lib/agent/table-profile.ts`).
- The session: a run's actor is in its ledger for authorization and in no prompt.

## Where prompts do not go

- Not into the server log: the SDK's default error handler, which would print the whole prompt, is replaced where Studio calls the SDK.
- Not into the audit trail: an agent audit event carries the operation id, an `agent:<role>` actor, the outcome, a reason code, the elapsed time and a correlation id, and never the statement.
- Not into the browser as provider text: a drive failure reaches the rail as a label, and the provider's message stays in the server log after the credential scrub above.
  The one exception is a provider package's own sentence for a read-only profile it refused: the rail quotes it beside the label only where the engine's manifest grants its own words, and after the same scrub.

What the model writes is stored on the server beside the run's ledger while it comes, and sent to the browser of the person who asked, after the same scrub (`src/lib/agent/answer-text.ts`).
The same place keeps short notes on the work: what the model wrote before a tool call, the tables it looked up in the schema, and that older messages are sent short.
The closing text of a run and the words the model gives a tool, such as a report's claims, a reason and a chart's caption, pass that scrub before the run's ledger takes them.
A statement the model wrote for the database is stored as it was sent.

## The other AI surfaces

Three routes reach the model outside the agent, each from a control the user presses, and each fences its context on the server (`src/lib/ai/prompt-fence.ts`):

| Feature | Route | What it sends |
| --- | --- | --- |
| The AI explanation of a visual plan | `POST /api/ai/explain` | The statement, its plan, the schema context and the engine type. |
| The query safety dialog | `POST /api/ai/query-safety` | The statement, a filtered schema context and the engine type, unless the engine's statement language declares that its statements are not sent (`vocabularySendsToModel` in `src/lib/db/destructive-commands.ts`). |
| Database documentation | `POST /api/ai/describe-schema` | Table names, row counts and column definitions. |
| The Data Profiler's AI summary | `POST /api/ai/describe-schema` | Per column: null percent, distinct count, and `min` and `max`, which are real values from the column; and the object's schema, each column's name, type, default and comment. |

The Data Profiler's `min` and `max` are the sharpest difference from the agent: they are values out of your data, masked only where the data masking configuration masks the column for the user; the embedded workspace masks none, as [EMBEDDING.md](EMBEDDING.md) states.
A host embedding Studio reaches the same checks, prompts and fence for a schema description through `describeSchema` of `@libredb/studio/providers` (`src/lib/ai/describe-schema.ts`).
A host that answers `onDescribeSchema` or `onAnalyzeSafety` with a model call of its own sends its own prompt instead, and must fence that context itself.

## Outside the model

Every other outbound connection of the server goes to a host the operator configured: the databases, the OIDC issuer, the model provider.
The one host the server names itself is OpenAI's default base URL, used only with `LLM_PROVIDER=openai` and no `LLM_API_URL` (`DEFAULT_API_URLS` in `src/lib/llm/utils/config.ts`).
The npx launcher downloads the release and its checksums from GitHub once per version, before the server exists (`releaseDownloadUrl` in `bin/lib/launcher-utils.mjs`).

## Checking this page

These searches list every place the claims above rest on:

```bash
grep -rn "fenceUntrustedContent(" src/
grep -rn "streamText(\|generateText(" src/lib/agent/ src/lib/llm/
grep -rn "https://" src/ bin/
```
