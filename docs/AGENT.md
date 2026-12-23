# The agent

The agent is the rail beside the editor that answers a question about a connected database.
This page is for the operator who runs Studio: when the agent is there, what it may do, what bounds it, and where its runs are kept.
How the rail looks and reads is in [AGENT_GUIDE.md](./AGENT_GUIDE.md), and what leaves the server for a model provider is in [AGENT_DATA_FLOW.md](./AGENT_DATA_FLOW.md).

## Turning it on

There is no switch to turn the agent on.
Studio derives it from two facts at run time: a model is configured through the `LLM_*` variables (see [llms/setup.md](./llms/setup.md)), and the run ledger has a writable directory.
Configuring a model is the opt-in.

`LIBREDB_AGENT_ENABLED` is the off-switch.
`false`, `off` or `0` removes the agent even with a model configured.
`true`, `on` or `1` are accepted and mean the default, which cannot conjure a model.
Any other value is logged as a warning and ignored.

Three settings hold the agent off whatever else is set, because a run cannot yet carry what each of them needs:

- `GOVERNANCE_SOURCE` set (governance mode, see [GOVERNANCE.md](./GOVERNANCE.md)).
- `KUBERNETES_ACCESS_REVIEW` on.
- A sign-in mode other than `local` or `oidc` in `NEXT_PUBLIC_AUTH_PROVIDER`.

The agent runs only in the standalone app.
The npm package's library surface carries no agent, and `tests/unit/agent-package-boundary.test.ts` holds that.
In the app, the browser loads the rail and asks only `GET /api/agent/config` and `GET /api/agent/window` until the user starts a run.
A browser that has stored a last run also reads that run's report and stream when the page loads.
The ledger, the run service, the tools and the model adapter are server-only, and the rail imports nothing from them but types.

`GET /api/agent/config` is the diagnosis.
It answers `{"enabled": true}` or `{"enabled": false, "reason": ...}` to every signed-in session, and an admin session also gets the detail sentence, the state of the model tuning file and the thread context setting.
The reasons, one per operator action:

| Reason | What to change |
| --- | --- |
| `GOVERNANCE_HOLD` | Governance mode is on; the agent does not run under it. |
| `ACCESS_REVIEW_HOLD` | The Kubernetes access review or a sign-in mode other than `local` or `oidc` is on. |
| `OPERATOR_DISABLED` | `LIBREDB_AGENT_ENABLED` is negative, or the runtime setting `agent.enabled` is false. |
| `NO_MODEL_CONFIGURED` | No valid `LLM_*` configuration; the detail names the problem. |
| `LEDGER_UNAVAILABLE` | The ledger directory cannot be created or written; point `WORKFLOW_LOCAL_DATA_DIR` at a writable one. |
| `LEDGER_INCOMPATIBLE` | The ledger already there was written by a release this one cannot read; move it aside. |
| `UNSANCTIONED_WORLD_TARGET` | `WORKFLOW_TARGET_WORLD` has a value outside the two accepted ones. |
| `IMPLICIT_HOSTED_WORLD` | `VERCEL_DEPLOYMENT_ID` is set and `WORKFLOW_TARGET_WORLD` is not. |

## The context window

A model server accepts a fixed number of tokens per request, its context window.
Studio asks the server for it before a run's first turn, records it with the run, and shows it under the model's name in the rail together with who stated it.

| Basis | Where the number comes from |
| --- | --- |
| `served` | What the server runs the model with now: llama.cpp, vLLM, SGLang, Ollama and LM Studio state it. |
| `declared` | What the model accepts, as a hosted provider's model list, Gemini, or Studio's own table for OpenAI's endpoint states it. |
| `setting` | `LLM_CONTEXT_WINDOW`. |
| `assumed` | 32,768 tokens, when nothing else is known. |

`LLM_CONTEXT_WINDOW` lowers a served window and never raises one, because the server refuses or cuts what is longer.
Over a declared window it decides, in both directions.
A value that is not a whole number above zero stops the agent, and `GET /api/agent/config` names it as `NO_MODEL_CONFIGURED`.
The length a model was trained for is never used, because it says nothing about what is served.

The model is looked up in the server's list by the exact name in `LLM_MODEL`.
A server that answers to any name, as llama.cpp does, states the window only for a name in its list.

A llama.cpp router, which loads a model on its first request, states no window before that, so the first question counts on the assumed one unless the model is loaded.

Ollama decides the size when it loads a model, so a model that is not in memory has no window yet and the rail says so.
A run loads it first, for at most the time limit of one turn, also when another program has it in memory with a size of its own.

What Studio does depends on the size of the window (`src/lib/agent/context/window/ranges.ts`):

| Window | What Studio does |
| --- | --- |
| 32,768 or more | Works. This is the size the agent is tested from. |
| 16,384 to 32,767 | Works, with a standing line in the rail and how to raise the window. |
| Under 16,384 | Does not start. The rail disables Start, says what to change and offers to read the window again. |

No setting moves the two numbers.
A model that was not in memory shows its window only when a run loads it, so the drive refuses a small one too, before the first turn: the run ends as failed with the reason `context-window-too-small`, and `run-finished.modelWindow.limitTokens` holds the window.
The request that classifies a question and the capability probe are sent before that, and are short.
How to raise a window on Ollama and llama.cpp is in [llms/setup.md](./llms/setup.md#the-context-window).

Ollama drops what does not fit without an error, which the run's record marks as `silent`; Studio cannot see it, and therefore it asks for the window before each question and refuses a small one.

Under 32,768 tokens the answer of `GET /api/agent/window` has a field `fix`, the sentence that says how to raise the window.
An administrator's answer also names the address and the paths that were asked.

### The shares of the window

Each part of a request may take a stated share of the window `W` (`contextBudget` in `src/lib/agent/context/budget.ts`).
A share is a ceiling, all divisions round down, and there is one set of shares for every window and model.
A window that nobody stated is worked with as 32,768 tokens.

| Share | Rule | At 16,384 | At 32,768 | At 131,072 |
| --- | --- | --- | --- | --- |
| Reply | 15% of `W`, at most 16,384 | 2,457 | 4,915 | 16,384 |
| Input | `W` less the reply and 512, or the provider's own input limit less 512 when that is smaller | 13,415 | 27,341 | 114,176 |
| Shortening starts | 80% of the input, at most 128,000 | 10,732 | 21,872 | 91,340 |
| Schema | 20% of `W`, at most 24,000 | 3,276 | 6,553 | 24,000 |
| Names within the schema | half of the schema's share | 1,638 | 3,276 | 12,000 |
| One result | 5% of `W`, at most 8,000 | 819 | 1,638 | 6,553 |
| Earlier questions | 10% of `W`, at most 16,000 | 1,638 | 3,276 | 13,107 |

Everything in the table is held to its share.
Tokens are estimated from the text, with a margin of 20%, because the model's tokenizer is not known (`src/lib/agent/context/estimate.ts`).

### How a request is built

One function builds every request from what the run holds (`assembleRequest` in `src/lib/agent/context/assemble.ts`).
The parts stand in this order, what changes least first, so a model server can reuse what it computed for an equal beginning:

1. The instructions and the tools, or the contract that describes the tools in prose.
2. The names of the tables, or the whole schema where it fits.
3. The earlier questions of the conversation ([The conversation a run belongs to](#the-conversation-a-run-belongs-to)).
4. The tables chosen for this question, with their columns.
5. What Studio read beside the schema, such as row estimates, or why the schema could not be read.
   A later question of a run that files a report is also told here to file it.
   It is paid from the schema's share.
6. What the person attached to the question, one message for each.
7. The question.
8. The steps of this question, and what Studio said to the model between them.

Within one question the messages of a request grow at their end only, until its size passes the start of shortening.
The list of tools changes when the run is left with only the tools that finish it: that request is read from its beginning again, and it still holds `read_result`.
Then it is made smaller, down to half of what this question may use where that can be reached:

1. What Studio said between the steps is dropped, but for the last sentence, one that took tools away and one that answers a reply without a call.
   The oldest results become one line, such as `r2: 200 rows, 3 columns. read_result shows its rows again.`, with the names of their first 12 columns in the untrusted fence.
   The newest stay whole: one under 32,768 tokens, two from there and three from 100,000.
   So does every error, and every answer the model has not read yet, unless the request would not fit the input with all of them: then only the last one is sure to stay.
2. Where the size is still past the start of shortening, the oldest steps become one message, "Work so far in this question", with a line for each step from the run's own record.
   A resumed run starts with the same message for everything its earlier drives did.
   The message says once how to point at these results: as evidence in a run that files a report, and with a marker such as `[r1]` in one that ends in text and holds two results or more.
3. Where the rest is still larger than the input's share, the run ends with `context-overflow` and names the largest part, such as "The question itself is 31,000 tokens."
   The question and its attachments are never shortened.

No model writes a summary, and a call is never separated from its answer.
What such a line says is written again for each request: it names only a tool the run holds at that moment, and a result whose rows are no longer held is told as that.

The size of a request is what the model server reported for the last step, input and output, and the estimate of what came after it.
The reported size divided by the estimate corrects the estimates that follow, between 0.7 and 1.5; before the first report it is 1.2.
A size is never taken to be under 0.7 of its estimate, because some servers report only what they had not cached.
Where a server reports nothing, the estimate stands.
On a server that cuts silently each request also states how long the reply may be: the window less the request and 512.

The server log has a line for each request with the size of each part and what was left out, and none of its text.
The panel's run details say how much of the window the last request took, "Used 21,400 of 32,768 tokens.", which `run-finished.contextUse` holds.
The window is named only where the server or the setting stated it, or a refusal did; otherwise the line is "Used 21,400 tokens."

### What the model sees of a schema

A run reads the schema once, before the first turn, and each request states it in layers (`src/lib/agent/context/schema-block.ts`):

1. When a line for every table fits the schema's share, every table is described and nothing is ranked.
2. Otherwise the names of all tables come first, in at most half of the share.
   Names that do not fit are written as counts of the names that begin alike, such as `ci_* (63 tables)`, the most expensive ones first.
3. The rest of the share holds the lines of the tables closest to the question, the closest first.
   The ranking compares the words of the question with the names of tables and columns, and follows foreign keys from the tables it found (`src/lib/agent/context/rank.ts`).
   The words of the question before it in the conversation count half.
   It compares spelling and does not translate, so a question in another language than the schema's names finds less.
4. A last sentence says how many tables there are and how many are described.

A line is `orders(id int8 pk, customer_id int8 > customers.id, placed_at timestamptz)`: `pk` marks the primary key and `>` the column a foreign key refers to.
Nullability and indexes are not on it; `describe_tables` adds the indexes.
Notes before the first name say what was not read, what was inferred from sampled documents, and what the foreign keys do not say.
They take at most a third of the share, and those that do not fit are counted.

An Agent run that captured at least one object gets two tools over the same inventory, in every workflow but `operations`:

| Tool | What it answers |
| --- | --- |
| `search_schema` | Up to 20 tables whose names or columns match the given words, at most 30, the best match first, with the names of their columns. |
| `describe_tables` | The columns, keys and indexes of up to 20 tables by name, or the nearest names where one does not exist. |

They send nothing to the database, need no approval and spend none of the run's statements, so a call of them is not a step in the run's record.
What they answer is as old as the inventory.
A table too wide for one answer is cut, and its line counts the columns left out.
Where the inventory is not complete, both say so and call no table missing from the database.
A run whose schema could not be read has neither tool, and is told to read the engine's own catalog with a statement.
Plan mode gets the same schema and no tools.

### What the model sees of a result

A result is stored whole or refused.
The model sees a stated part of a whole stored result, and is told how much it does not see.

Every completed call that stored rows has a name, `r1`, `r2` and so on, and the numbers go on through a conversation.
The name is on the ledger's `tool-completed` event as `resultId`, beside `rowsShown`, the number of rows the model was first shown.
A run recorded before these fields has the same numbers, by the order of its events (`src/lib/agent/result-ids.ts`).
Every tool that takes a result takes its name; the ledger keeps the correlation id.

A data read is written in at most one result's share (`src/lib/agent/context/digest.ts`):

- The first lines say how many rows and columns there are and which rows are shown, that a part is not to be counted, summed or ranked, and how to read on.
- Facts over all stored rows come next: for each column the smallest and largest number or date, or else how many different values it has, and how many rows are empty in it.
- Then the column names and the rows, tab-separated, as many as fit.
  A cell ends after 200 characters with the number of characters left out, such as `[+1,840 characters]`.
  A binary value is its size and its first 16 bytes.
  Where not even one row fits, the columns that fit are shown and the others are named.
- At 200 rows a sentence says that a read returns no more and there may be more.

Plans, profiles, curated readings and server activity keep their JSON form, in at most twice that share, and are cut at a line or a key with the number of characters not shown.
Facts, cells and column names are database content and stay inside the fence.

Every run in Agent mode has one more tool:

| Tool | What it answers |
| --- | --- |
| `read_result` | Another part of a stored result of this conversation: from a row, a number of rows, or some of the columns. |

It sends nothing to the database, spends no statement and records no step.
It finds results of this conversation only, so a result of another person or another conversation is answered as one that does not exist.
A result of an earlier question can be read but not cited, because a report cites what its own run read.
An [answer in text](#an-answer-in-text) can point at any result of its conversation.

An identical statement in the same run sends nothing while its rows are held: the model gets the stored result again.
Where the rows are gone, the statement runs once more as a new step with a new name, and is charged like any other.

The rows are in the memory of the Studio process, for up to one hour after the run ends, and 180 results at most.
At that number the results of ended runs go first, the oldest first, and then the oldest of the run that is storing.
A restart drops them all, and the ledger keeps what was read but not the rows.

## Plan mode and Agent mode

A run is opened in one of two modes, and the mode is fixed for the run.

Plan mode gives the model no tools.
It opens on every connection, is grounded before its first turn by the server's own reads of the connection's catalog and statistics, runs no statement it drafts, writes nothing, and hands every statement it drafts to the user to run.

Agent mode lets the model read the database through the agent's own tools.
Each read goes through the audited operation pipeline (`executeAuditedOperation` in `src/lib/db/operations/execution.ts`): a policy decision, an audit event and budget accounting come before the provider is called.
A statement runs under the engine's read-only execution profile, which the engine's provider package implements.
Agent mode requires an engine whose record grants agent execution and whose provider implements the read-only execution profile; on any other engine a run that sends statements ends `engine-unsupported`.
The `operations` workflow is the exception: it composes no statement, so it opens in both modes on every engine whose record grants at least one curated reading.
The rail's posture strip says which mode applies on the connection in front of the user.

Agent mode also needs a model that can ask for a tool.
Before a run opens, the model is asked once to call one (`src/lib/agent/capability-gate.ts`).
A model that streams but answers in prose still runs: its tools are described to it in prose, and its reply is read back for one action.
A model the probe shows cannot be driven that way either is refused with that reason.
Plan mode is never probed, so such a model still serves Plan mode.

A run reads a connection the server opens itself: a seed connection, or a connection the user keeps in Studio's server storage where the operator allows it.
A connection kept only in the browser cannot be rebuilt on the server, and the rail disables Start on it.
Where an engine's grant requires it, the connection carries a read credential of its own (`agentUser` and `agentPassword`); see [SEED_CONNECTIONS.md](./SEED_CONNECTIONS.md#an-agent-credential).

A user's own stored connection is opened by the id `own:<id>`, from the signed-in user's own storage row only.
It needs `LIBREDB_AI_ON_USER_CONNECTIONS=true`, `STORAGE_PROVIDER` set to `sqlite` or `postgres`, custom connections on and none of the three holds above; the rail names each condition that is not met under Start.
The switch only adds reach: the agent still needs a model.
In the standalone app the user sets the connection's agent credential in the connection dialog's AI access panel, where the panel checks it against the engine's form as the server does.
Before it starts a run on such a connection, the rail pushes the browser's pending changes and starts only once the server took them.
It starts nothing while the browser copy is on hold or while the page never read the server's storage mode, and says why under Start, as it does for a push that failed.
Stop pressed while a run that replaces the open one waits for its push drops that replacement.
Each drive reads the connection from the store again: in `local` sign-in it first checks that the run's account still exists and is not disabled, and it stops the run as `connection-changed` when the connection's address, login or connection string is no longer the one the run started on.
A new password, name or colour does not stop it, except a new password inside a connection string: Studio compares a connection string whole, so that stops the run too.
A store that cannot be read at a drive ends the run as `internal`, and the server log names the cause.

## Workflows

Every run belongs to one workflow, and the workflow decides the tools, the instructions and the budget.
`POST /api/agent/classify` names the workflow an objective would open as, so the rail can ask what that workflow needs before the run exists.

| Workflow | What it answers |
| --- | --- |
| `investigation` | A question about the data, answered in text on a SQL engine and with a report of cited claims in another language. |
| `query-optimization` | Why a statement is slow, with plan evidence and a recommended change that is never run. |
| `database-assessment` | What is wrong with a schema, from the inventory and profile counts. |
| `operations` | The live state of the server, from the curated readings its engine declares. |
| `data-analysis` | A question whose answer is a result set, which may be handed to the editor. |

### A permission in place of mode and workflow

A request can name a `permission` instead, and the server decides the rest from it (`src/lib/agent/permission.ts`):

| Permission | Recorded as | Tools |
| --- | --- | --- |
| `read-data` | Agent mode, `investigation` | That workflow's tools, and the ones below. |
| `suggest-only` | Plan mode, `investigation` | None. |
| `server-activity` | Agent mode, `operations` | That workflow's tools. |

A `read-data` question also gets what other workflows hold: `profile_table` and the curated readings of the connection's language, and `inspect_operations` where the engine offers agent mode a reading (`offeredTools` in `src/lib/agent/tools.ts`).
A curated reading keeps the description its package gives it, and the rule and the notice of its own workflow are not applied.

A `suggest-only` question may need no statement: "What is in this database?" is answered from the schema.
So it is judged by a rule of its own, `agent-planning.2`, which asks only that the run ended in words.
A plan opened by mode and workflow keeps `agent-planning.1`, which asks for a statement or an explicit refusal.

The permission is written on the run, and a run opened by mode and workflow has none.
A request that names it together with `mode`, `workflowType`, `workflowSource`, `workflowReading` or `autoExecute` is refused, and so is a permission the engine cannot give, in the sentence a mode and workflow are refused with.

### What a person attaches to a question

A question can carry up to four `attachments` (`src/lib/agent/attachments.ts`), each a copy taken when it was sent:

| Kind | What it holds |
| --- | --- |
| `editor-text` | Text of an editor tab with its lines, and in `surrounding` the whole text of the tab where only a part was selected. |
| `query-error` | A statement that failed and the message it was answered with. |
| `object` | The address of a table, a view or a collection, and which of them it is. |
| `result` | The statement behind a result, and never its rows. |

The text of one attachment is at most 16,000 characters, a statement and its message together, and `surrounding` has 16,000 of its own.
The count is that of a JavaScript string, so an emoji is two characters.
Longer text is refused with its number and never cut.
Where `surrounding` is left out of a selection, the model is told that the rest of the tab is not attached because it is too long.
A tab is named with the SHA-256 of its text, so a reader of the conversation can tell whether it has changed since.

Each attachment is its own message in the request: one line that says where it comes from, such as "Attached by the person: Query 1, lines 4 to 9.", and the text in the untrusted fence.
A table that an attached statement names, or that is attached itself, counts as named in the question when the tables are chosen.
The attachments are stored on the run and shown with the question; an older Studio reads such a run without them.

### An answer in text

An `investigation` on a SQL engine is judged by the rule `agent-investigation.2`: it ends with the first turn that holds text and no tool call, and it has no `compose_report`.
The ending is the `run-finished` event with the stop reason `answered-in-text`, and it carries what the server adds (`src/lib/agent/text-answer.ts`):

| Field | What it holds |
| --- | --- |
| `answerText` | The text a person is shown and the next question is given, without its result markers. |
| `answerResult` | The result the answer opens with: the first one the text names with a marker such as `[r3]`, or else the last read that returned rows, or else the last read. Where the question read nothing itself, the earlier result it looked at last with `read_result`. |
| `answerFacts` | What the text cannot show: no query was run (a plan is none), the row count equals the limit, how many of the rows the model was shown in all its looks at them, a named result does not exist, the reply was cut. Each is there only when it is true. |
| `suggestedQueries` | Each query in a fenced block, as `read`, `change` or `unknown` by the engine's own classifier (`src/lib/agent/suggested-query.ts`). None is ever run. |

The evidence is the run's own `tool-completed` events, so the model does not list it.
Each result of a statement that has rows tells the model that the person sees them in a table below the answer; a plan, a profile and a reading of the server give their name only.
Only one of more than ten rows also tells it to call them "the rows below" and not to write them out, so the values of a short result stay in the answer.
The model hears of the marker from the second result of its run on, and at every result of an earlier question it looks at, and is asked to write it alone on the last line of the answer.
With one result of its own there is nothing to choose, and that result opens anyway.
What `read_result` showed is not on the ledger, so after a restart the number of rows the model was shown can be too low, and an earlier result opens only by its name.
A marker inside a fenced block or inline code, or straight after a letter as in `arr[r3]`, is a part of a query and stays.
A number in the text is not checked against the rows.

An empty turn is asked for the answer twice.
A turn that only announces a call, one that writes out a read query before anything was read, and one that is only JSON are asked about once each, whatever else the run was asked.
A text that ends in a fenced block of nothing but the arguments of a tool its request offered announces a call too, unless the words before it end with a question.
Each is the answer when it comes again, except a reply that is nothing but such arguments: that is a call no tool was named for, and the run ends as not answered.
Where only one offered tool takes them, the call is made; the same arguments again, with no other call between, are asked about as any other JSON.
Bare arguments inside a longer text are not run; a JSON call that names its tool is made wherever it stands.
A run that ends without a text ends as not answered.
In its last turns the model is asked for the answer and for no call, also after an empty turn or one that was cut.
A model at its tool-call ceiling is asked for the answer and keeps only `read_result`.
The calls of the turn that reaches it still run: a turn's calls are judged by the tools its own request offered.
A reply cut at the model server's length limit is kept, with the fact beside it.

## What bounds a run

Each workflow has one frozen row in `AGENT_WORKFLOW_BUDGETS` (`src/lib/agent/execution-policy.ts`):

| Workflow | Model turns | Statements | Database time | Wall clock |
| --- | --- | --- | --- | --- |
| `investigation` | 60 | 45 | 180 s | 900 s |
| `query-optimization` | 36 | 30 | 90 s | 450 s |
| `database-assessment` | 48 | 45 | 135 s | 630 s |
| `operations` | 20 | 18 | 80 s | 360 s |
| `data-analysis` | 60 | 42 | 180 s | 900 s |

Every statement in every workflow runs one at a time and is held to 10 seconds, 200 rows and 256 KiB.
The catalog statements that build a run's schema inventory are held to 50,000 rows and 16 MiB each instead, because their answer goes to the server and not to the model (`src/lib/db/inventory-bounds.ts`).
The policy of such a read is the workflow's own under the name `<version>.catalog`.
Where an engine's provider wires no interrupt, the time bound is checked when the statement returns, and a result past it is refused rather than served.
A read that would pass a bound is refused, never truncated, so a cited result is always the whole result; [the model may be shown a part of it](#what-the-model-sees-of-a-result).
The turns and the wall clock are sized together: a turn ceiling without the wall clock to reach it would be decoration, so each row's wall clock pays for its turns at the slow end of measured model latency.
The statement count covers the whole run across its drives, grounding reads and repairs included.
A run keeps its last turns back for its report: when 2 turns or 20 seconds of the wall clock are left, the model is told to compose its report, or to give its answer in text, with what it has.
A drive may try to repair 3 statements that failed at the database; a policy refusal spends none of them.
The model turns and the repairs are counted per drive, so a resumed run counts both again; the statement count, the database time and the wall clock cover the whole run.
An objective is at most 4,000 characters.

One model call may take `AGENT_MODEL_TURN_TIMEOUT_MS`, 90 seconds by default.
Raise it for a local model; a value that is not a positive whole number is ignored, and the value is capped below half the smallest workflow deadline.
`AGENT_MODEL_TUNING_PATH` points at a JSON file of per-model settings that replaces Studio's measured entry for each model it names; [llms/model-tuning.md](./llms/model-tuning.md) has the format.
A missing or invalid file is ignored, and `GET /api/agent/config` tells an admin which happened.

A model request that breaks in transport is sent again, at most twice in a drive.
A request the model server refuses as larger than its context window is never sent again as it was.
One smaller request is sent instead, and the two are one turn.
A limit the server states becomes the window for the rest of the drive, and nothing larger is sent.
Where the server does not also state the size it counted, or a request for that limit would be the same one or does not fit, at most three quarters of the size that was refused are filled, for the rest of the drive too.
When that is refused too, or nothing smaller can be sent, the run ends as failed with the reason `context-overflow`, and `run-finished.modelWindow` holds the window and the size of the request, in tokens, where the model server stated them.
A reply that is cut at the output limit is answered with one request to go on in agent mode; a cut plan ends the run as failed with the reason `model-output-limit`, and its text is kept but never read as a plan.
The panel shows the two numbers when the server gave both.
Studio recognises the refusal from the error's code, or from the known sentences of the common model servers (`src/lib/llm/context-overflow.ts`).

On an engine that bills every read, a run may spend at most 10,000 billed reads across its drives.

The grounding walk that builds a run's schema inventory reads at most 5,000 objects and issues at most 1,000 listings, one per container and object kind, the same bounds the object browser's inventory has (`src/lib/db/inventory-bounds.ts`).
When it stops at one, the run is told so in the same words the object browser uses: "inventory limit reached" or "container and kind pair limit reached".
Where the inventory is read by catalog statements, a refused read of the tables leaves the run without an inventory, and the run's record says why.
A refused read of the foreign keys or of the indexes costs that part only: the tables stand, a note in the inventory and the timeline name the part and the reason, and the opening of a Plan run says that every table was read and that part was not.
Such a refusal spends none of the run's repairs.
An inventory read by a catalog statement reports only the object kinds that statement saw: a kind the engine declares but the statement cannot see is absent, which does not mean the database holds none of it.

Starting a run spends one slot of the per-user AI rate limit (`RATE_LIMIT_AI_MAX` and `RATE_LIMIT_AI_WINDOW_SEC`), shared with the `/api/ai/*` routes, and so does pausing or resuming one.
Reading a conversation or a run, following its stream, its rows and Stop are counted in the limit of the queries (`RATE_LIMIT_QUERY_MAX` and `RATE_LIMIT_QUERY_WINDOW_SEC`).
That limit bounds how often runs start, not what one run costs; the rows above bound a run.

## Handing the answer to the editor (auto-execute)

A `data-analysis` run in Agent mode may hand its answer's statement to the editor.
The user consents before the run opens, and only where the workflow's variant on that engine can auto-execute.
The start request carries that consent as `autoExecute`, off when absent, and `POST /api/agent/runs` answers 400 to `true` in Plan mode, on another workflow, or where the engine's variant cannot auto-execute.

The statement gets a new tab, and no tab that is open changes; its rows arrive in the new tab, also when the user has gone to another one by then.
It is run there only when all three conditions of `src/lib/agent/auto-execute.ts` hold:

1. The run executed this exact statement itself.
2. The statement's plan reads as safe by the engine's verified plan reading; an unknown or partly read plan is risky.
3. The run measured that execution as taking at most 2 seconds.

Otherwise the new tab holds the statement unrun, with a warning naming the condition that failed.
No `LIMIT` is ever added to the statement: a read over a bound is refused, because a truncated result would be a different answer than the one the run cited.
An engine with no verified plan reading never meets condition 2, so its statement is always opened unrun.
While an object apply waits for its answer, no tab is opened and nothing is run, and the timeline entry says so.

`POST /api/agent/runs/<runId>/handover` replays the statement.
It takes no statement from the request: it reads the one the run recorded, and runs it under the engine's read-only profile with the editor's row limit, a 64 MiB result bound and no practical time limit.

## The conversation a run belongs to

A follow-up asked on the same connection continues the previous run's conversation.
When a question starts, the server reads the earlier ones from the ledgers of their runs and sends them to the model as what happened, oldest first (`src/lib/agent/context/history.ts`):

1. The question, after what the person attached to it.
2. Each query the answer rests on, as a real `run_read_query` call: the ones the answer names, or the last two.
   For an answer in text these are the result it opens with and the last two.
3. A digest as the answer to that call, fenced: `r3: 200 rows, columns name, department, title, amount. amount: 83290 to 136004.`
   After it Studio says how the rows can be had, in the words an old result of this question gets: `read_result shows its rows again.`
   The ranges of numbers and dates are there while the rows are held, which is an hour from the end of the run.
   After that, and after a restart of Studio, the digest has the count and the column names, and says that the rows are no longer held and that the statement can be run again.
4. The answer.
   A question that was stopped or ended without an answer says so instead.

A model that writes its calls as text gets the same exchanges in that form.
A run that has no `run_read_query`, such as one that only suggests queries, gets each query as a fenced block in the answer, and nothing about its rows.

The newest questions are sent in full while they fit their share of the window.
The ones before them become the question, the first 300 characters of the answer and, for a run that reads, the names of the results.
Of an attachment such a question keeps its line, "Attached by the person: Query 1, lines 4 to 9."
Older ones are counted in one line, "3 earlier questions are not shown", with their first words as far as they fit.
The run records how many questions were not sent in full (`run-finished.contextUse.earlierShortened`), a turn of the conversation route says it, and the panel says "Earlier messages were shortened for the model. You still see all."

The browser sends only the id of the run before, and the server checks that it is the same person's, on the same connection and database, and ended.
A run whose ledger this Studio cannot read is left out.
A run is told to count or filter an earlier result with a new query.
The earlier answers are text whatever tool recorded them, so a run that files a report is told right before the question to file this one too.
Its report cites only what this question read: a citation of an earlier result is refused, and the refusal says to leave the repeated claims out or to run that query again.

`LIBREDB_AGENT_THREAD_CONTEXT=false` makes every run open on its own, and the rail says so when a follow-up is not read as one.

## The run ledger

Every run is a durable record: its events, its statements' results and its answer or report.
The header of every Agent run names the goal rule it is judged by, and the rule decides its tools and its ending, so a run opened by an earlier release ends as that release ended it.
A header without a rule is one written before every run named it, and is read under the rule its workflow had then (`src/lib/agent/goal-rule-of-run.ts`).
A release that does not have the rule a header names keeps the run and does not open, drive or stop it, which is what an older Studio does with these runs after a downgrade.
The routes and the rail read the ledger, not process memory, so a run started by a process that has since died reports the same state.

`WORKFLOW_TARGET_WORLD` picks the backend, and only two values are accepted:

- `local` (the default): run state in one SQLite file, `world.db`, under `WORKFLOW_LOCAL_DATA_DIR`, so one instance only.
- `@workflow/world-postgres`: run state in a PostgreSQL database of its own, which `WORKFLOW_POSTGRES_URL` names.
  Unset, that backend connects to its own development default rather than refusing, so set it.
  The backend is not in the container image or the npx package, so it runs only from an image that adds it.

`WORKFLOW_LOCAL_DATA_DIR` defaults to `.workflow-data` under the working directory.
The container image sets it to `/app/data/workflow`, `docker-compose.yml` restates it, and the npx launcher uses `~/.libredb-studio/workflow-data`.
With OIDC sign-in a run and the history belong to the identity provider's subject, not to the display name ([OIDC.md](./OIDC.md#session-identity)).
The run history lists each user's 50 newest finished conversations; older ones leave the listing, not the ledger.
A question is written to the user's history index when it is asked and again when it ends, so `GET /api/agent/conversations` shows one that is still being answered.
The state of a question without an end comes from its own ledger: `working` while a drive holds an unexpired claim on it, or for 60 seconds after it was opened or resumed when none has claimed it yet, `stopped` when Stop was asked for or it is paused, and otherwise `failed`, because Studio stopped while the answer was being written.

Runs stored by the `local` backend of workflow 4 are not read after the upgrade to workflow 5.
When the 5.x backend creates `world.db` in a directory that still holds them, it logs once that runs recorded by an earlier version are no longer read and that their files can be deleted.
Those files are the `streams/` directory under `WORKFLOW_LOCAL_DATA_DIR`, which can be removed.
A `@workflow/world-postgres` deployment runs that package's `bootstrap` command against its database (`npx --package=@workflow/world-postgres@5.8.0 bootstrap`, which reads `WORKFLOW_POSTGRES_URL`) before the upgraded Studio starts.
Downgrading Studio to a release on workflow 4 is not supported.
An upgrade can also raise the schema of `world.db`, and an earlier release then refuses the file and names both schema versions, so copy `WORKFLOW_LOCAL_DATA_DIR` before an upgrade you may need to undo.

A run whose process died is resumed by a sweep on the `local` backend.
The sweep finds runs in the `agent-runs` stream, which holds the id of every run opened and nothing else.
The sweep looks every `LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS` (60 seconds by default) for running runs with no ledger activity for `LIBREDB_AGENT_STALE_RUN_AFTER_MS` (by default longer than the longest run deadline plus its claim grace), and drives each again.
A drive holds a durable claim, so two drives never run one run.
Resume is eventual: an orphaned run is picked up only after its claim expires.

## Deployment

The `local` backend is single-instance.
It keeps SQLite in WAL mode, as Studio's own SQLite storage does, so keep both on a local disk rather than a network filesystem such as NFS.
Mount a volume on `/app/data` in Docker, or keep `persistence.enabled` in the Helm chart, if run history should outlive the container.
The chart writes `WORKFLOW_LOCAL_DATA_DIR=/app/data/workflow`, mounts `/app/data` in every render, and refuses to render more than one replica while the agent can run; its README section "Agent Runtime" has the values (`agent.enabled`, `agent.threadContext`, `agent.modelTuning`).

A reverse proxy in front of Studio must let the run stream stay open: `GET /api/agent/runs/<runId>/stream` is newline-delimited JSON that stays open until the run ends.
An `investigation` or `data-analysis` run may last 900 seconds, far past a common proxy read timeout such as nginx's default of 60 seconds, so raise the proxy's timeout on that path.

## HTTP surface

Every route needs a signed-in session.

| Route | Method | What it does |
| --- | --- | --- |
| `/api/agent/config` | GET | Whether the agent runs here, and why not. Not rate limited. |
| `/api/agent/window` | GET | The configured model and its context window. Not rate limited; the answer is kept for 5 seconds. |
| `/api/agent/classify` | POST | The workflow an objective would open as. |
| `/api/agent/conversations` | GET | The caller's conversations with the state of each, from the moment the first question is asked, newest first. |
| `/api/agent/conversations/<conversationId>` | GET | One conversation with its turns. The id is the id of its first run. |
| `/api/agent/runs` | GET | The finished conversations the caller's session can reopen, newest first. |
| `/api/agent/runs` | POST | Opens a run and drives it. |
| `/api/agent/runs/<runId>` | GET | The run's status and events, from the ledger, without the objects of a schema capture. |
| `/api/agent/runs/<runId>` | PATCH | Pauses a running run or resumes a paused one. |
| `/api/agent/runs/<runId>` | DELETE | Asks the run to stop. |
| `/api/agent/runs/<runId>/stream` | GET | The run's timeline as newline-delimited JSON, until the run ends, with the answer's text while it is written. |
| `/api/agent/runs/<runId>/artifacts/<correlationId>` | GET | The rows of one result the run cited. |
| `/api/agent/runs/<runId>/handover` | POST | Replays the answer's statement, as above. |
| `/api/agent/runs/<runId>/results/<resultId>/read` | POST | Reads the rows of one result again, as below. |

### One question at a time in a conversation

`POST /api/agent/runs` with a `conversationId` asks a further question of that conversation, and without one starts a conversation.
The model gets the earlier questions as [The conversation a run belongs to](#the-conversation-a-run-belongs-to) describes, also where the last run was stopped or its process died.
Where they cannot be handed over, because the connection now reads another database or an operator switched the context off, the question is asked in the same conversation without them and `thread.declined` says why.

While a run of the conversation works, a second question is answered 409 with its id in `workingRunId`, and nothing is stored.
The same holds for a question that names an earlier run in `previousRunId`, as the panel asks.
A paused question that a later one continued cannot be resumed, because the later one's results were named without it: 409, and it is asked again.
A run works while it has not ended and a drive holds a claim on it that has not expired, or for 60 seconds after it was opened or resumed where no drive has claimed it yet.
A paused run and a run that was asked to stop do not work, so Stop always frees a conversation, also when the run's process is gone.
Resuming a paused question is asking it again, so it is answered 409 too while another question of the conversation works.
Checking and opening are one step within a Studio process.
Two replicas can let two questions pass, and both are then kept and shown in their order.

A conversation stays on its connection and database, so a question on another one is refused.
Another person's conversation is answered with the same 404 as one that does not exist.

### Stopping a run

`DELETE /api/agent/runs/<runId>` writes the wish to stop on the run's ledger, and from then on the run ends as `cancelled`, also when an answer, a report or a failure arrives after it.
What it had read and said until then stays.

Where the process that is asked also drives the run, the model call under way is aborted at once, and nothing the model asked for in it is done (`src/lib/agent/run-stops.ts`).
A drive in another process reads the wish between two turns and before each database step, so there a model call goes on until it is answered or its time is over.
A statement the database is already running is waited for, for at most the 10 seconds a statement has, and so is a model that is being loaded into its server's memory before the first turn.

### Reading the rows of an answer again

A result's rows are held in memory for up to an hour, and its statement stays on the ledger.
`POST /api/agent/runs/<runId>/results/<resultId>/read` runs that statement again and answers its rows, the time of the reading and what a grid needs to mask them.
It takes nothing from the request's body.

The statement runs as a run's own does: through the statement guard, on a read-only session, for at most 10 seconds, 200 rows and 256 KiB, with audit entries of its own.
The run's budget is not asked, and its ledger does not change.

The connection is opened as the person is signed in now, so one who may not open it any more gets the answer of a connection that was never theirs.
Every other refusal says why, in `reason`:

| `reason` | Status | When |
| --- | --- | --- |
| `no-statement` | 409 | The result is a plan, a table profile or a curated reading, so no statement of the answer read it. |
| `connection-changed` | 409 | The connection no longer points at the database the run read, an operator's connection included. |
| `not-allowed` | 409 | Agent mode may not read the engine any more, or the statement guard refuses the statement now. |
| `statement-failed` | 400 | The database refused the statement now, or it answered more than one reading may. |

### The text of an answer while it is written

The text of every model turn is stored while it comes, on a stream of the run beside its ledger (`agent-text-<runId>`, `src/lib/agent/answer-text.ts`), in batches of 400 characters or what came within 250 milliseconds.
It is no ledger event and no run reasons from it: when the run has ended, its ledger says what the answer is.
A turn that turns out not to be the answer, because it called a tool or because the run went on, is ended with a line that says so.

The text is scrubbed of the connection's secrets as provider text is, and the ledger records the text of a turn as the stream shows it.
The words the model gives a tool, such as a report's claims, are scrubbed when they are recorded (`src/lib/agent/model-words.ts`); a statement is stored as it was written, because it is run again by it.
A secret can fall on the border of two batches, so an end of the text that can be the beginning of one is held back until more of the text says that it is not, or the turn ends.
Where the end holds an escape or a control character, which can hide a part of a secret, as many characters as the longest form of a secret has are held back.
A turn that did not end by itself, because it was stopped, broke, ran out of time or reached its length limit, can have been cut inside a secret: what is held back of it is neither shown nor recorded.
When a turn's text holds a secret, Studio's sentence takes the place of the rest of that turn's text.

The same stream holds the notes on the work, each with its time (`AgentRunNote` in `src/lib/agent/types.ts`): a look into the schema (`schema-looked-up`), what the model wrote before a tool call (`text-before-call`) and that older messages are sent short from here on (`request-shortened`).
They are no ledger events, because an older release refuses a ledger with a kind it does not know, and none of them reaches the model or counts as evidence.
A note stands before a ledger entry of the same time or a later one.

## Operations and the audit stream

Every read a run makes resolves to one registered operation, and its audit event's action is the operation's id.
An operator filters or denies by that id.
Risk class R0 is metadata, R1 a bounded data read; nothing above R1 can be registered.

The operations Studio's own modules define:

| Descriptor | Risk class | Access level | Cost | Needs approval |
| --- | --- | --- | --- | --- |
| `sql.query.read` | R1 | `data-read` | `heavy` | No |
| `sql.explain.estimate` | R0 | `metadata-read` | `light` | No |
| `sql.explain.analyze` | R1 | `data-read` | `heavy` | Yes |
| `sql.table.profile` | R1 | `data-read` | `heavy` | No |
| `db.operations.read` | R0 | `metadata-read` | `light` | No |
| `db.schema.read` | R0 | `metadata-read` | `heavy` | No |

A statement language a provider package declares adds its own operations: `<language>.query.read` for a statement the model writes in that language, and `<language>.<reading>.read` for each curated reading the language declares.
Each is risk class R1, `data-read`, and needs no approval; the package's manifest names the language and its readings.

`db.operations.read` is the curated reading of the `operations` workflow.
A reading of the server's own sessions or slow statements returns other users' statement text and user names, which cannot be redacted without answering a different question.
An operator who does not want that denies this one operation id, and every other agent read still runs.

## What the removed AI panels did that a run does not

Studio once had an NL2SQL panel and an AI Autopilot panel; the agent replaced both.
`tests/evals/legacy-surface-coverage.test.ts` drives both panels' happy paths as agent runs and asserts them against the ledger.
What a user lost:

- An embedded user has no AI at all, because the agent is standalone-only (`tests/unit/agent-package-boundary.test.ts`).
- A model that cannot call tools drove both panels; Agent mode asks such a model for its tools in prose and refuses one it cannot drive that way (`src/lib/agent/capability-gate.ts`), and Plan mode still serves it.
- One click ran the model's statement, writes and DDL included; a run reads only, and the editor runs a statement only under the auto-execute conditions above.
- The Autopilot report carried a score and maintenance advice; a run answers in text beside the reads the server attaches, or with claims that each cite a result or the context it captured, and the server does not check the text of either against the rows.

## Variables

| Variable | Default | What it sets |
| --- | --- | --- |
| `LIBREDB_AGENT_ENABLED` | derived | The off-switch. |
| `LIBREDB_AGENT_THREAD_CONTEXT` | on | Whether a follow-up continues its conversation. |
| `AGENT_MODEL_TURN_TIMEOUT_MS` | 90000 | How long one model call may take. |
| `AGENT_MODEL_TUNING_PATH` | none | A per-model settings file. |
| `WORKFLOW_TARGET_WORLD` | `local` | The ledger backend. |
| `WORKFLOW_LOCAL_DATA_DIR` | `.workflow-data` | Where the `local` backend writes. |
| `VERCEL_DEPLOYMENT_ID` | none | Read only to refuse an implicit hosted backend. |
| `LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS` | 60000 | How often the resume sweep runs. |
| `LIBREDB_AGENT_STALE_RUN_AFTER_MS` | derived | How old a running run must be before the sweep claims it. |
| `LIBREDB_AI_ON_USER_CONNECTIONS` | off | Whether a run may read a connection a user keeps in server storage. |

`LIBREDB_AGENT_ENABLED`, `LIBREDB_AGENT_THREAD_CONTEXT`, `AGENT_MODEL_TURN_TIMEOUT_MS`, `VERCEL_DEPLOYMENT_ID`, `LIBREDB_AGENT_STALE_RUN_AFTER_MS` and `LIBREDB_AI_ON_USER_CONNECTIONS` are read on each use.
`WORKFLOW_TARGET_WORLD`, `WORKFLOW_LOCAL_DATA_DIR`, `AGENT_MODEL_TUNING_PATH` and `LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS` take effect at the next start: the workflow runtime builds its backend once per process from `WORKFLOW_TARGET_WORLD` and `WORKFLOW_LOCAL_DATA_DIR`, the tuning file is read once, and the sweep's interval is set when the server starts.
Each variable is described with an example in `.env.example`.
