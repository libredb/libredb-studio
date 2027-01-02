# What leaves the machine

This page says what Studio sends to a model provider, when, and to whom.
It is for an operator or a security reviewer deciding whether to configure a model.
How the agent is turned on and bounded is in [AGENT.md](./AGENT.md), and the security controls it relies on are rows 3.4 and 3.5 of [SECURITY_CONTROLS.md](./SECURITY_CONTROLS.md).

## Where a request goes

Every model request goes to the one provider configured through `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`, `LLM_API_URL` and, for `openai` only, `LLM_MODEL_EFFORT`.
Each of them is a variable in the environment of the server or, with server storage, a value an administrator saved on **Admin, Settings**; the variable wins.
So an administrator chooses the server that receives the questions, the schema and the rows of every user, unless `LLM_API_URL` or `LLM_API_KEY` is in the environment.
With `DB_HTTP_BLOCK_PRIVATE_HOSTS` on, the page chooses only between the providers that have an address of their own on the internet.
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

The key, `LLM_API_KEY`, is the one credential that leaves: it authenticates the request to the provider and is in no prompt.

A model server may answer with a redirect, and Studio follows up to twenty of them (`src/lib/llm/utils/model-fetch.ts`).
Inside one origin, which is scheme, host and port, the next address gets the same headers.
Another origin gets only `Accept`, `Content-Type` and `User-Agent`, so the key stays with the origin it was set for, and the server's log names both origins.
A redirect with status 307 or 308 sends the question on, wherever it leads.
A server that moved to another origin, `https` in place of `http` included, therefore has to be named in `LLM_API_URL` itself.

## When nothing leaves

- With no model configured no AI feature reaches a model, and every agent route that reaches a run answers 404, except the one that stops it.
  A model is configured when the configuration validates, not when a key is set: `ollama`, and `custom` with an `LLM_API_URL`, need no key.
- `GET /api/agent/config` makes no model call.
- Opening the panel calls no model; the first model call happens when the user sends a question.
  It does ask the model server for the model's context window, as the next section says.
- Every other AI feature fires only on a control the user presses.

## The context window request

When the panel opens, when **Check again** is pressed, when an answer begins or ends, and before a run's first turn, the server asks where the model is served for the model's context window (`src/lib/agent/context/window/readers.ts`).
These are `GET` requests to the configured host with the credential of a model call, and they carry nothing of the user's and nothing from a database.
Ollama Cloud is asked with a `POST` instead, which carries the model's name.
A redirect is not followed.
A window that a provider's catalogue states is asked for once and kept until Studio restarts.

| `LLM_PROVIDER` | What is asked |
| --- | --- |
| `gemini` | The configured model's own entry, which has its name in the path. |
| `openai` | Nothing on `api.openai.com` and OpenAI's regional hosts below it, whose windows Studio ships as a table. Any other host is asked what `custom` is asked. |
| `ollama` | `/api/ps`, the models in memory. On Ollama Cloud, `https://ollama.com`, only the model's own entry, `/api/show`, whichever provider is set. |
| `custom` | The model list, then `/api/ps`, then `/api/v1/models`, until one states the window. |

Before a run's first turn only, a server that answers `/api/ps` as Ollama does is also sent `POST /api/generate`, which carries the model's name and no prompt, so that the model is loaded with the size the run gets.

## Before a run: the probe

Before a question that may read the database or the server's activity, the model is asked once to call a trivial tool (`PROBE_PROMPT` in `src/lib/agent/capability-probe.ts`).
The prompt is a fixed server string and carries nothing of the user's.
A positive answer is kept for the life of the process.
It is not asked before a question with **Only suggests queries**.

**Test connection** on **Admin, Settings** sends the same probe, to the address on the card, which may not be saved yet.
An operator who sets `LLM_API_URL` in the environment or sets `LIBREDB_STORED_SETTINGS=false` leaves the page no other address to ask.
With `DB_HTTP_BLOCK_PRIVATE_HOSTS` on, the page can still ask the own address of Gemini or OpenAI, and no typed one.

## What a run sends

A question opens a run, and the [permission](./AGENT.md#the-permission-of-a-question) it was asked with decides what the run may read.
Each request of a run holds these parts, with any permission and on any engine; [How a request is built](./AGENT.md#how-a-request-is-built) has their order and when they are shortened:

1. The system instructions, which are server text only.
2. The objective, verbatim, at most 4,000 characters, and behind it the day it was asked on, in the time zone of the Studio server.
   What the person attached to it goes with it, fenced: at most four texts, errors, table names or statements, of at most 16,000 characters each and 16,000 more for the tab around a selection ([What a person attaches to a question](./AGENT.md#what-a-person-attaches-to-a-question)).
   The rows of a result are never attached.
3. When the run continues a conversation, its earlier questions, at most 10% of the window and 16,000 tokens ([A conversation and its questions](./AGENT.md#a-conversation-and-its-questions)).
   Each is the question, what the person attached to it, the queries its answer rests on, a fenced digest of each result and the answer.
   Only a question asked with **Can read data** is sent the digests; the others get the queries without them.
   A digest holds the row count and the column names.
   While the rows are held it also holds all of them where they fit 200 tokens with no cell cut, or else the smallest and largest value of each column of numbers or dates, and the first five rows with as many of the first columns as fit 200 tokens, or none where the first one alone does not fit.
   An answer can quote rows too.
   `LIBREDB_AGENT_THREAD_CONTEXT=false` turns this off, and so does a stored value of it that Studio does not know.
4. The schema inventory: the names of the objects and, for as many as fit, their column names, column types, keys and what the keys refer to, fenced, at most 20% of the model's context window and 24,000 tokens ([What the model sees of a schema](./AGENT.md#what-the-model-sees-of-a-schema)).
   A question limited to [chosen schemas](./AGENT.md#a-question-about-chosen-schemas) is sent the objects of those only.
   A foreign key of theirs names the table it refers to, also where that one is in another schema.
   It is also sent the names of at most 30 of the other schemas or databases, so that the model knows what it was not given, and the number of the rest.
   They are the names the agent's own database user is listed, where the connection has one, and otherwise the connection's own.
   A question about server activity is sent object and index names only, at most 6,000 characters (`OPERATIONS_INVENTORY_MAX_CHARS`).
   The server reads it before the first turn through the connection's provider; no row of a user table is read for it.
   A column type goes as the provider package writes it, so where that lists the labels of an enumeration, they are in it.
   No other value of a column is in it, unless the connection's setting for the values of columns is on and the question was asked with **Can read data**.
   Then a text column of at most 20 different values shows them behind its type, at most 240 characters for one column (`src/lib/agent/column-values.ts`).
   They come from the statistics the engine keeps, and only where the engine's provider package has a reading for them.
   A value that stands on more than one row can be among them whatever it is, a person's name or address included.
   A column named by a built-in masking rule never shows its values, nor does one named by the deployment's masking policy, also while masking is switched off.
   The browser sends the policy's names with the question, and the server adds those of the policy it holds, so a browser tab that was open before a rule was added cannot leave it out.
   Where the policy has a rule that is a pattern, not a plain column name, no values are sent.
   A question that says nothing about masking gets no values.
   A provider may work out a document collection's fields from a sample of stored documents: no value from them is sent, but such a field name is derived from data, and it is sent unless the provider marked it as `sampled`.
   When the reading cannot be taken, a server sentence saying why goes in its place.
   When only the foreign keys or the indexes could not be read, a sentence in the inventory names the part and the reason, which can be the engine's error text.
5. With **Only suggests queries**, the engine's own estimates of its tables, fenced, at most 3,000 characters: rows, and for a column its distinct values and share of nulls (`src/lib/agent/schema-stats.ts`).
   No table is scanned for them and they hold no value.

A question with one of the other two permissions also sends, for what the model asked for:

6. With **Can read data**, more of the same inventory, fenced: what `search_schema` and `describe_tables` find in it, index names included, and with `describe_tables` the values of columns where the inventory may show them, at most 5% of the window and 8,000 tokens per answer.
7. The part of the returned rows that fits 5% of the window, at most 8,000 tokens, with facts over all of them, fenced, or the engine's error text, or the server's refusal ([What the model sees of a result](./AGENT.md#what-the-model-sees-of-a-result)).
   Where not all rows fit, the part is the first rows and, where there is room beside them, the last one.
   The facts hold the smallest and largest value of each column of numbers or dates.
   A plan or a profile may take twice that.
   The model can ask for the other rows with `read_result`, also for those of an earlier question of the conversation while they are held.
8. The rows of each reading of the server that the engine's record lets the agent take, for a question about server activity and for one that can read data.
   A reading of the server's own sessions or slow statements can carry other users' statement text and user names.
9. In place of older steps, and on a resumed run of everything the run did before, a line for each: the result's name and row count, the names of its first 12 columns, fenced, and the statement the model wrote (`progressLines` in `src/lib/agent/investigation.ts`).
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
| `OPERATIONS_INVENTORY_MAX_CHARS` | 6000 | The names a question about server activity is sent. |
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
- Cell values from a table profile: it sends counts computed inside the database and no minimum or maximum (`src/lib/agent/table-profile.ts`).
- The session: a run's actor is in its ledger for authorization and in no prompt.

## Where prompts do not go

- Not into the server log: the SDK's default error handler, which would print the whole prompt, is replaced where Studio calls the SDK.
- Not into the audit trail: an agent audit event carries the operation id, an `agent:<role>` actor, the outcome, a reason code, the elapsed time and a correlation id, and never the statement.
- Not into the browser as provider text: a drive failure reaches the panel as a label. There are two exceptions.
  An administrator also sees what the model's server said, which the run stores up to 512 characters of ([API_DOCS.md](API_DOCS.md#what-the-models-server-said)); a message that repeats part of the question or of the rows is withheld there and in the server log.
  A provider package's own sentence for a read-only profile it refused is quoted beside the label only where the engine's manifest grants its own words, and after the credential scrub above.

What the model writes is stored on the server beside the run's ledger while it comes, and sent to the browser of the person who asked, after the same scrub (`src/lib/agent/answer-text.ts`).
The same place keeps short notes on the work: what the model wrote before a tool call, the tables it looked up in the schema, and that older messages are sent short.
The closing text of a run and the words the model gives a tool, such as a report's claims, a reason and a chart's caption, pass that scrub before the run's ledger takes them.
A statement the model wrote for the database is stored as it was sent.

## What is kept

Studio keeps each question, what was attached to it, the model's text, the statements it wrote and the answer in the run ledger, with no time limit.
The ledger is under `WORKFLOW_LOCAL_DATA_DIR`, or in the database `WORKFLOW_POSTGRES_URL` names.
The app has no delete: **New**, the limit of 50 in **History** and signing out remove nothing on the server.
An operator deletes it by removing that data.

The values of columns that were shown with the schema are not kept: the ledger holds how many columns had them, or that they could not be read, and a run that goes on after a stop reads them again.
The names of the columns that were left out are kept with the question.
The model's text and statements can repeat a value, as they can repeat a cell of a result.

## The other AI surfaces

Three routes reach the model outside the agent, each from a control the user presses, and each fences its context on the server (`src/lib/ai/prompt-fence.ts`):

| Feature | Route | What it sends |
| --- | --- | --- |
| The AI explanation of a visual plan | `POST /api/ai/explain` | The statement, its plan, the schema context and the engine type. |
| The query safety dialog | `POST /api/ai/query-safety` | The statement, a filtered schema context and the engine type, unless the engine's statement language declares that its statements are not sent (`vocabularySendsToModel` in `src/lib/db/destructive-commands.ts`). |
| Database documentation | `POST /api/ai/describe-schema` | Table names, row counts and column definitions. |
| The Data Profiler's AI summary | `POST /api/ai/describe-schema` | Per column: null percent, distinct count, and `min` and `max`, which are real values from the column; and the object's schema: each column's name, type, default and comment, its indexes and keys, and its size. |

The Data Profiler's `min` and `max` are the sharpest difference from the agent: they are values out of your data, masked only where the data masking configuration masks the column for the user; the embedded workspace masks none, as [EMBEDDING.md](EMBEDDING.md) states.
A host embedding Studio reaches the same checks, prompts and fence for a schema description through `describeSchema` of `@libredb/studio/providers` (`src/lib/ai/describe-schema.ts`).
A host that answers `onDescribeSchema` or `onAnalyzeSafety` with a model call of its own sends its own prompt instead, and must fence that context itself.

## Outside the model

Every other outbound connection of the server goes to a service the operator configured: the databases, the sign-in server, the model provider, a Vault that holds seed credentials, and the Kubernetes API where a feature uses it.
The server names a host itself as a default, and in one more case:

- With no `LLM_API_URL`, OpenAI's or Google's own endpoint for that provider, and `localhost` for `ollama`.
- With no address set for the Kubernetes API, `https://kubernetes.default.svc`, the one inside the cluster.
- With `LIBREDB_PROVIDER_INSTALL=store`, the server downloads the provider packages of its set from `https://registry.npmjs.org` ([PROVIDER_HOST.md](PROVIDER_HOST.md#installing-from-the-admin-screen)).
  No setting names another registry; a proxy can lead to a mirror.

The npx launcher downloads the release and its checksums from GitHub once per version, before the server exists (`releaseDownloadUrl` in `bin/lib/launcher-utils.mjs`).

## Checking this page

These searches list where database text is fenced, where a model is called, and which hosts the code names:

```bash
grep -rn "fenceUntrustedContent(" src/
grep -rn "streamText(\|generateText(" src/lib/agent/
grep -rn "createLLMProvider(" src/lib/ai/ src/app/api/ai/
grep -rn "https://" src/ bin/ scripts/providers-install.ts
```
