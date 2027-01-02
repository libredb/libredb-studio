# The agent

The agent is the panel beside the editor that answers questions about a connected database.
This page is for the operator who runs Studio: when the agent is there, what it may do, what bounds it, and where its runs are kept.
How the panel looks and reads is in [AGENT_GUIDE.md](./AGENT_GUIDE.md), and what leaves the server for a model provider is in [AGENT_DATA_FLOW.md](./AGENT_DATA_FLOW.md).

Three words are used throughout.
A *run* is one question and everything done to answer it.
A *conversation* is the runs of questions that follow each other on one connection.
The *ledger* is where each run is recorded while it works.

## Turning it on

Nobody has to switch the agent on.
Studio derives it from two facts at run time: a model is configured, on **Admin, Settings** or through the `LLM_*` variables (see [llms/setup.md](./llms/setup.md)), and the run ledger has a writable directory.
Configuring a model is the opt-in.

`LIBREDB_AGENT_ENABLED` is the off-switch.
`false`, `off` or `0` removes the agent even with a model configured.
`true`, `on` or `1` are accepted and mean the default, which cannot conjure a model.
Any other value is logged as a warning and ignored.

With server storage, an administrator changes four settings on **Admin, Settings**, under **Agent**, without a restart: the agent's switch, AI on users' connections, the conversation context and the model call timeout, which is how long Studio waits for one answer of the model.
The first line of the card says whether the agent runs or what is in its way.
Before a save, the card says what turning the agent off does, and what turning AI on users' connections on or off does.
A variable in the environment wins and locks its field.
People who have Studio open see the agent come or go after they load the page again.

Three settings hold the agent off whatever else is set, and the switch for users' connections with it, because a run cannot yet carry what each of them needs:

- `GOVERNANCE_SOURCE` set (governance mode, see [GOVERNANCE.md](./GOVERNANCE.md)).
- `KUBERNETES_ACCESS_REVIEW` on.
- A sign-in mode other than `local` or `oidc` in `NEXT_PUBLIC_AUTH_PROVIDER`.

The agent runs only in the standalone app.
The npm package's library surface carries no agent, and `tests/unit/agent-package-boundary.test.ts` holds that.
In the app, the browser loads the panel and asks only `GET /api/agent/config`, `GET /api/agent/window` and the conversation it had open until the user sends a question or opens the dialog that schemas are chosen in.
The ledger, the run service, the tools and the model adapter are server-only, and the panel imports nothing from them but types.

`GET /api/agent/config` is the diagnosis.
It answers `{"enabled": true}` or `{"enabled": false, "reason": ...}` to every signed-in session, and an admin session also gets the detail sentence, the state of the model tuning file and the thread context setting.
The reasons, one per operator action:

| Reason | What to change |
| --- | --- |
| `GOVERNANCE_HOLD` | Governance mode is on; the agent does not run under it. |
| `ACCESS_REVIEW_HOLD` | The Kubernetes access review or a sign-in mode other than `local` or `oidc` is on. |
| `OPERATOR_DISABLED` | `LIBREDB_AGENT_ENABLED` is negative, in the environment or as a stored setting, or the runtime setting `agent.enabled` is false. |
| `NO_MODEL_CONFIGURED` | No valid `LLM_*` configuration; the detail names the problem. |
| `SETTINGS_UNKNOWN` | Studio does not know the stored value of `LIBREDB_AGENT_ENABLED` or of a setting of the model; the detail names the setting and what to do. |
| `LEDGER_UNAVAILABLE` | The ledger directory cannot be created or written; point `WORKFLOW_LOCAL_DATA_DIR` at a writable one. |
| `LEDGER_INCOMPATIBLE` | The ledger already there was written by a release this one cannot read; move it aside. |
| `UNSANCTIONED_WORLD_TARGET` | `WORKFLOW_TARGET_WORLD` has a value outside the two accepted ones. |
| `IMPLICIT_HOSTED_WORLD` | `VERCEL_DEPLOYMENT_ID` is set and `WORKFLOW_TARGET_WORLD` is not. |

### When the agent is off or a setting is not known

While the reason is `SETTINGS_UNKNOWN`, no question begins, and the agent's routes answer 503 with the sentence of the setting, so an open conversation stays in the panel.
A question that is being answered goes on with the configuration it began with.
A question that was accepted and not begun ends as failed with the reason `internal`, and the server log names the setting.

While the agent is switched off, held off or without a model, its routes answer 404 with the code `AGENT_OFF`, or `LLM_UNCONFIGURED` where no model is set up.
The panel then says that the agent is switched off, or that no model is set up, and keeps the conversation.
The conversations are listed again once the agent is on.
**Stop** works in all of these states; only under a hold is it off too.

Two switches also end a question that is being answered: `LIBREDB_AGENT_ENABLED`, and `LIBREDB_AI_ON_USER_CONNECTIONS` for a question on a connection the user keeps on the server.
Studio asks them before each request to the model and before each session a run opens on its connection, so a running statement ends first.
A question that was accepted and not begun ends the same way.
The run is recorded as failed, with the `stopReason` `agent-switched-off` or `own-connections-switched-off`, and the panel says which one it was.
Another server on the same store learns of a change at its next look at the settings, which it takes at most every 5 seconds.

A run nobody drives any more, because its process died, is taken over by the resume sweep.
The sweep has the stored settings checked while a setting is not known, and before it drives a run it has found.
It leaves the run for a later pass while the agent is off, and a run on a user's own connection also while the switch for those is not known.
A server that nobody uses and that knows the agent to be off learns only with its next request that the agent was switched on again.

## The context window

A model server accepts a fixed number of tokens in one request: its context window.
Studio reads that number before each question, records it with the run and shows it in the panel with who stated it.
A number from a catalogue does not change, so that one is read once and kept until Studio restarts.

| Basis | Who stated it |
| --- | --- |
| `served` | The running server: llama.cpp, vLLM, SGLang, Ollama or LM Studio says what it runs the model with. |
| `declared` | A catalogue says what the model accepts: a hosted provider's model list, Gemini, Ollama Cloud, or Studio's own list for OpenAI's endpoint. |
| `setting` | `LLM_CONTEXT_WINDOW`. |
| `assumed` | Nobody. Studio works with 32,768 tokens and says so. |

`LLM_CONTEXT_WINDOW` lowers a served window and never raises it, because the server would refuse or cut what is longer.
Over a declared window it decides in both directions.
A value that is not a whole number above zero keeps the agent off, with the reason `NO_MODEL_CONFIGURED`.
The length a model was trained for is not used, because it does not say what the server gives.
Only Ollama Cloud's is, because it serves each model with all of it.

The size of the window decides what Studio does (`src/lib/agent/context/window/ranges.ts`):

| Window | What Studio does |
| --- | --- |
| 32,768 or more | Works. The agent is tested from here. |
| 16,384 to 32,767 | Works, with a standing line in the panel and how to raise the window. |
| Under 16,384 | Does not start. The panel sends nothing, says what to change and offers to read the window again. |

No setting moves these two numbers.

Ollama decides the size when it loads the model, so a model that is not in memory has no window yet.
A run loads the model first, for at most the time of one turn, and reads the window then.
If it is too small, the run fails with `context-window-too-small` before the first turn, and `run-finished.modelWindow.limitTokens` holds the size.
A llama.cpp router states no window before the model is loaded, so the first question counts on the assumed one.

`GET /api/agent/window` answers what the panel shows, and never loads a model.
Under 32,768 tokens its field `fix` says how to raise the window.
An administrator's answer also names the address and the paths that were asked.
What each model server states, and how to set it, is in [llms/setup.md](./llms/setup.md#the-context-window).

### The shares of the window

Every part of a request has a share of the window `W` (`contextBudget` in `src/lib/agent/context/budget.ts`).
A share is the most a part may take, and the same rules hold for every model.

| Share | Rule | At 16,384 | At 32,768 | At 131,072 |
| --- | --- | --- | --- | --- |
| Reply | 15% of `W`, at most 16,384 | 2,457 | 4,915 | 16,384 |
| Input | `W` less the reply, or the provider's own input limit where that is smaller, and less 512 | 13,415 | 27,341 | 114,176 |
| Shortening starts | 80% of the input, at most 128,000 | 10,732 | 21,872 | 91,340 |
| Schema | 20% of `W`, at most 24,000 | 3,276 | 6,553 | 24,000 |
| Names within the schema | half of the schema's share | 1,638 | 3,276 | 12,000 |
| One result, or one answer of a schema tool | 5% of `W`, at most 8,000 | 819 | 1,638 | 6,553 |
| Earlier questions | 10% of `W`, at most 16,000 | 1,638 | 3,276 | 13,107 |

Everything in the table is held to its share.
Studio does not know the model's tokenizer, so it estimates tokens from the text and adds 20% (`src/lib/agent/context/estimate.ts`).

### How a request is built

One function builds every request from what the run holds (`assembleRequest` in `src/lib/agent/context/assemble.ts`).
What changes least stands first, so that a model server can reuse what it computed for an equal beginning:

1. The instructions and the tools.
2. The names of the tables, or the whole schema where it fits.
3. The earlier questions of the conversation ([A conversation and its questions](#a-conversation-and-its-questions)).
4. The tables chosen for this question, with their columns.
5. What Studio read beside the schema, such as row estimates.
6. What the person attached, one message each.
7. The question, and behind it the day it was asked on.
8. The steps of this question.

The day is read in the time zone of the Studio server, which is UTC in the images unless `TZ` is set, so around midnight the person or the database can be on another day.

Within one question a request only grows at its end, until it passes the size where shortening starts.
One change comes earlier: when a run is left with only the tools that finish it and `read_result`, its list of tools is another one, so the server reads that request from its beginning again.
At the size where shortening starts it is made smaller in this order, so that several steps fit before it has to be done again:

1. The oldest results become one line each, such as `r2: 200 rows, 3 columns. read_result shows its rows again.`, with the names of their first 12 columns.
   The newest stay whole: one under 32,768 tokens, two from there, three from 100,000.
   So do errors, and every answer the model has not read yet.
2. If that is not enough, the oldest steps become one message, "Work so far in this question", with a line for each result or finding from the run's own record.
   It says once how to point at these results: as evidence in a report, or with a marker such as `[r1]` in an answer in text.
3. If the rest still does not fit the input, results the model has not read are shortened too, all but the newest.
4. If it does not fit even then, the run fails with `context-overflow` and names the largest part.

The question and its attachments are never shortened, and no model writes a summary.

The size of a request is what the server reported for the last step and an estimate of what came after it.
What the server reports also corrects the estimate, by a factor between 0.7 and 1.5.
On a server that cuts without an error, each request also states how long the reply may be, so that a long reply does not push out the beginning.
That is at most 32,768 tokens, with the model's thinking in it.

A server can still refuse a request as too large.
Studio then sends one smaller request, and never the same one again.
A limit the server names becomes the window for the rest of the drive.
If the server does not also name the size it counted, the next request is at most three quarters of the refused one.
If that is refused too, or nothing smaller can be sent, the run fails with `context-overflow`, and `run-finished.modelWindow` holds the numbers the server stated.
Studio knows such a refusal by its error code or by the sentences of the common model servers (`src/lib/llm/context-overflow.ts`).

The server log has one line for each request with the size of each part, and none of its text.
The steps under an answer name the model and how much of the window the last request took, "Model: qwen3:8b, used 21,400 of 32,768 tokens", from `run-finished.contextUse`.
The window is named only where the server or the setting stated it, or a refusal did.

### What the model sees of a schema

Studio reads the schema once, before the first turn, and shows it in layers (`src/lib/agent/context/schema-block.ts`).
If every table with its columns fits the schema's share, the model sees all of them.
Otherwise it sees:

1. The names of all tables, in at most half of the share.
   Where they do not fit, names that begin alike become a count, such as `ci_* (63 tables)`.
   Where that is not enough either, only the number of tables in each schema is given.
2. The tables closest to the question, with their columns, as many as fit.
3. How many tables there are and how many are described, and which tools find the others.

The closest tables are found by comparing the words of the question with the names of tables and columns, and then by following foreign keys (`src/lib/agent/context/rank.ts`).
Where the question writes the name of the schema or the database a table is in, the table counts twice, and four times where it writes both.
The name of a schema or database that holds every table changes nothing.
A name of a single word counts only where that schema has more tables than carry the word themselves, so a schema called `product` does not take over every question about products.
If the question holds nothing else that matches a table, the tables of the schema it names are the ones chosen, whatever the question before it was about.
The question before it in the conversation counts half.
Words are compared by their spelling and not translated, so a question in another language than the names finds less.

A table is one line: `orders(id int8 pk, customer_id int8 > customers.id, placed_at timestamptz)`.
`pk` is the primary key, and `>` points to the column a foreign key refers to.
Notes before the first name say what could not be read and what was inferred from samples.

Where the connection allows it, a question asked with **Can read data** also shows the values of text columns that hold few: `state text in ('closed', 'opened')`.
Studio reads them from the engine's statistics with one more statement and scans no table for them, so a new or a rare value can be missing, and the text says so.
A column that a masking rule names shows none ([AGENT_DATA_FLOW.md](AGENT_DATA_FLOW.md#what-a-run-sends) has the rules).
If every table fits only without the values, none are shown.
Where the tables are chosen by the question, their lines show the values, so fewer tables can be described: about a fifth fewer with one or two short lists for a table, far fewer with long ones; every name stays in the list, and `describe_tables` answers any of them.
When the values cannot be read, the question goes on without them and the steps under the answer say so.

With **Can read data** the model can look up the rest, wherever the schema holds at least one object:

| Tool | What it answers |
| --- | --- |
| `search_schema` | Up to 20 tables that match the given words, the best match first, with the names of their columns. Where the schema inventory has several schemas, the name of one counts too, and alone it finds the tables in it, unless as many tables carry that word themselves. |
| `describe_tables` | Up to 20 tables by name, with columns, keys and indexes, and the values of columns where the schema may show them, or the nearest names where one does not exist. |

Both read the schema Studio already holds, so they send nothing to the database and spend no statement.
Where that schema is not complete, they say so and do not call a table missing.
With **Only suggests queries** the model gets the same schema and no tools.

### What the model sees of a result

Studio stores a result whole or refuses it.
The model sees as much of it as one result's share allows, and is told what it does not see.

Each stored result has a name, `r1`, `r2` and so on, and the numbers go on through a conversation.
In the ledger the name is `resultId` on the `tool-completed` event, beside `rowsShown`, the number of rows the model was shown.

The rows of a query are written like this (`src/lib/agent/context/digest.ts`):

- First, how many rows and columns there are and which rows are shown.
  Where only a part is shown, the model is told not to count, sum or rank from it.
- Then, for more than one row, facts over all stored rows: for each column the smallest and largest number or date, or how many different values it has, and how many rows are empty in it.
- Then the rows, as many as fit.
  Where not all of them fit, the first ones are followed by a line that says which are left out, and by the last row of the result, because a model can take the last row it sees for the last one there is.
  The last row is left out where the columns do not all fit, or where fewer than two first rows would stay beside it.
  A cell ends after 200 characters and says how many are left out, and a binary value is shown as its first 16 bytes and its size.

A read returns at most 200 rows, and at exactly 200 the model is told that there may be more.
Plans, profiles and server readings stay JSON, in at most twice the share.
Everything that comes from the database stands inside the untrusted fence.

In every question that reads, server activity included, `read_result` shows another part of a stored result: from a row, a number of rows, or some of the columns.
It shows that part alone, without the last row, so page by page covers every row once.
It reads only results of the same conversation, sends nothing to the database and spends no statement.
A report can cite only what its own run read, and an [answer in text](#an-answer-in-text) can point at any result of its conversation.

The same statement again in one run sends nothing while its rows are held.

Rows are held in the memory of the Studio process for up to one hour after the run ends, and 180 results at most.
When there is no room, results of ended runs go first, the oldest first.
A restart drops all rows, and the ledger keeps the statements and not the rows.

## Reading data and only suggesting queries

What the agent may do is the [permission](#the-permission-of-a-question) the person chose for the question, and it does not change while the question is answered.
A run records it as a mode too: `planning` for **Only suggests queries**, and `agent` for the other two.

With **Only suggests queries** the model has no tools.
The question opens on every connection, is grounded before its first turn by the server's own reads of the connection's catalog and statistics, runs no statement it drafts, writes nothing, and hands every statement it drafts to the user to run.

With **Can read data** the model reads the database through the agent's own tools.
Each read goes through the audited operation pipeline (`executeAuditedOperation` in `src/lib/db/operations/execution.ts`): a policy decision, an audit event and budget accounting come before the provider is called.
A statement runs under the engine's read-only execution profile, which the engine's provider package implements.
This needs an engine whose record grants agent execution and whose provider implements the read-only execution profile; on any other engine such a question is refused with `engine-unsupported` before a run opens.
**Reads server activity** composes no statement, so it opens on every engine whose record grants at least one curated reading.
The panel's permission menu says what the agent may do on the connection in front of the user.

These two need a model that can ask for a tool.
Before a run opens, the model is asked once to call one (`src/lib/agent/capability-gate.ts`).
A model that streams but answers in prose still runs: its tools are described to it in prose, and its reply is read back for one action.
A model the probe shows cannot be driven that way either is refused with that reason.
**Only suggests queries** is never probed, so such a model still serves it.

A run reads a connection the server opens itself: a seed connection, or a connection the user keeps in Studio's server storage where the operator allows it.
A connection kept only in the browser cannot be rebuilt on the server, and the panel sends no question to it.
Where an engine's grant requires it, the connection carries a read credential of its own (`agentUser` and `agentPassword`); see [SEED_CONNECTIONS.md](./SEED_CONNECTIONS.md#an-agent-credential).

A user's own stored connection is opened by the id `own:<id>`, from the signed-in user's own storage row only.
It needs `LIBREDB_AI_ON_USER_CONNECTIONS` on, in the environment or on **Admin, Settings**, `STORAGE_PROVIDER` set to `sqlite`, `libredb` or `postgres`, custom connections on and none of the three holds above; the panel names each condition that is not met.
Where Studio does not know the stored value of that switch, the agent stays off such connections, and the panel says that instead.
The switch only adds reach: the agent still needs a model.
In the standalone app the user sets the connection's agent credential in the connection dialog's AI access panel, where the panel checks it against the engine's form as the server does.
Before a question on such a connection is sent, the browser's pending changes are pushed, and the question goes only once the server took them.
Nothing is sent while the browser copy is on hold or while the page never read the server's storage mode, and the panel says why, as it does for a push that failed.
Each drive reads the connection from the store again: in `local` sign-in it first checks that the run's account still exists and is not disabled, and it stops the run as `connection-changed` when the connection's address, login or connection string is no longer the one the run started on.
A new password, name or colour does not stop it, except a new password inside a connection string: Studio compares a connection string whole, so that stops the run too.
A store that cannot be read at a drive ends the run as `internal`, and the server log names the cause.

## Workflows

Every run belongs to one workflow, and the workflow decides the tools, the instructions and the budget.
The [permission](#the-permission-of-a-question) of a question names it, so no model is asked for it: a question opens as `investigation` or `operations`.
The other three stay for the runs an earlier Studio opened, which are resumed under their own rules.

| Workflow | What it answers |
| --- | --- |
| `investigation` | A question about the data, answered in text on a SQL engine and with a report of cited claims in another language. |
| `query-optimization` | Why a statement is slow, with plan evidence and a recommended change that is never run. |
| `database-assessment` | What is wrong with a schema, from the inventory and profile counts. |
| `operations` | The live state of the server, from the curated readings its engine declares. |
| `data-analysis` | A question whose answer is a result set, shown as a table or a chart. |

### The permission of a question

A question names a `permission`, and the server decides the mode and the workflow from it (`src/lib/agent/permission.ts`):

| Permission | Recorded as | Tools |
| --- | --- | --- |
| `read-data` | `agent`, `investigation` | That workflow's tools, and the ones below. |
| `suggest-only` | `planning`, `investigation` | None. |
| `server-activity` | `agent`, `operations` | That workflow's tools. |

A `read-data` question also gets what the other workflows hold: `profile_table` and the curated readings of the connection's language, and `inspect_operations` where the engine offers the agent a reading (`offeredTools` in `src/lib/agent/tools.ts`).
A curated reading keeps the description its package gives it, and the rule and the notice of its own workflow are not applied.

A `suggest-only` question may need no statement: "What is in this database?" is answered from the schema.
So it is judged by a rule of its own, `agent-planning.2`, which asks only that the run ended in words.
A plan an earlier Studio opened keeps `agent-planning.1`, which asks for a statement or an explicit refusal.

The permission is written on the run, and a run of an earlier Studio has none.
A request without a permission is refused, and so is one the engine cannot give.

### A question about chosen schemas

A request can limit its question to some schemas or databases with `containers`, whatever the engine calls them.
Without it a question is about everything the connection reaches, as before.
The choice is not a permission: what the agent may read is still decided by the rights of its database user.
It says what the question is about, so that the schema fits and an answer about one schema does not come from another one.

- **The names** must be ones the agent's own user sees, and an unknown one is refused before the run exists.
  Where that list cannot be read, a question that reads data is refused with the failure, and one that only suggests queries is asked as it was sent.
- **The schema** is read for the chosen ones only.
  Where it is read with catalog statements, up to five schemas are read one by one, each kind of statement within the limits of one, and a schema that does not fit is left out by name while the others are read.
  More than five are taken out of the rows of the whole database.
- **The model** reads in the first note of the schema what the question is limited to and what else there is, and Studio's own sentence before it says to write every table name in full.
  The sentence also says what to answer where nothing is found: that only this part was looked at and that another one can hold it.
  Where the answer is text, a result that holds nothing says so again, because a small model kept to it only where it read it twice.
  Where no schema could be read, that sentence names the chosen ones itself, at most ten of them.
  An earlier question of the conversation keeps a line that says what it was limited to.
- **A query** that names a table of a schema that was listed and not chosen is not sent, and neither is `EXPLAIN` of it.
  A name without its schema is refused too where it can mean a table of a schema the question does not cover, and the refusal shows how to write it in full.
  The statement of a question that only suggests queries is not refused: the panel lists a name of a schema that was not chosen as one the question did not cover.
  Where no schema could be read, nothing is marked.
  The queries that the answer to a question that reads data suggests are compared with nothing.

Studio judges a query by the names it reads in it (`src/lib/agent/statement-containers.ts`).
It does so for SQL, and for another language where the engine's package reads the names of a request.
On any other engine a question cannot be limited, because Studio could not hold its requests to the choice.
A name with a schema Studio does not know, such as that of a system catalog, is sent, and a view or a function of a chosen schema can read tables of another one.
`profile_table` and `describe_tables` answer for the tables of the chosen schemas only.
A question about server activity cannot be limited, because the server's readings are about all of it.

### What a person attaches to a question

A question can carry up to four `attachments` (`src/lib/agent/attachments.ts`), each a copy taken when it was attached:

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
For text of the editor the model is also told what to write in one fenced block when it suggests a replacement: only the selected part, the whole query of a tab, or the whole statement that failed.
A tab is named with the SHA-256 of its text, so a reader of the conversation can tell whether it has changed since.
The browser decides from the stored attachment whether the answer's one query can take the place of that text (`src/lib/agent/replacement.ts`), and the server writes nothing into the editor.

Each attachment is its own message in the request: one line that says where it comes from, such as "Attached by the person: Query 1, lines 4 to 9.", and the text in the untrusted fence.
A table that an attached statement names, or that is attached itself, counts as named in the question when the tables are chosen.
Where the question is limited to [chosen schemas](#a-question-about-chosen-schemas) and an attached table is in none of them, its line says so, and the table is still attached.
The attachments are stored on the run and shown with the question; an older Studio reads such a run without them.

### An answer in text

An `investigation` on a SQL engine is judged by the rule `agent-investigation.2`: it ends with the first turn that holds text and no tool call, and it has no `compose_report`.
The ending is the `run-finished` event with the stop reason `answered-in-text`, and it carries what the server adds (`src/lib/agent/text-answer.ts`):

| Field | What it holds |
| --- | --- |
| `answerText` | The text a person is shown and the next question is given, without its result markers. |
| `answerResult` | The result the answer opens with: the first one the text names with a marker such as `[r3]`, or else the last read that returned rows, or else the last read. Where the question read nothing itself, the earlier result it looked at last with `read_result`. |
| `answerFacts` | What the text cannot show: no query was run (a plan is none), the row count equals the limit, how many of the rows the model was shown in all its looks at them, a named result does not exist, the reply was cut. Each is there only when it is true. |
| `suggestedQueries` | Each query in a fenced block, as `read`, `change` or `unknown` by the engine's own classifier (`src/lib/agent/suggested-query.ts`). A part of a query that is `unknown` by itself is read as it would stand in the tab, where the tab went along with the selection. None is ever run. |

The evidence is the run's own `tool-completed` events, so the model does not list it.
Each result of a statement that has rows tells the model that the person sees them in a table below the answer; a plan, a profile and a reading of the server give their name only.
Only one of more than ten rows also tells it that the person sees all of them, to call them "the rows below" and not to write them out, so the values of a short result stay in the answer.
The model hears of the marker from the second result of its run on, and at every result of an earlier question it looks at, and is asked to write it alone on the last line of the answer.
With one result of its own there is nothing to choose, and that result opens anyway.
A result that holds nothing, no row or one row of only zeros, nulls and falses, asks the model to look at the values of the column before it says that there is none, because the column can hold another word than the one the query compared it with.
The last row of a read that was shown in part is counted as if it followed the first ones, so after a further read the number of rows the model was shown can be off by one.
What `read_result` showed is not on the ledger, so after a restart the number of rows the model was shown can be too low, and an earlier result opens only by its name.
A marker inside a fenced block or inline code, or straight after a letter as in `arr[r3]`, is a part of a query and stays.
A number in the text is not checked against the rows.

An empty turn is asked for the answer twice.
A turn that only announces a call, one that writes out a read query before anything was read, and one that is only JSON or a pair of brackets, such as `[2026-11-01]` where the name of a result belongs, are asked about once each, whatever else the run was asked.
A query written for a question with text of the editor or a failed query attached is the answer, and is not asked about.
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
Where no answer about the tables stays within them, the run goes on without a schema and its record says that it was too large; a question about fewer [chosen schemas](#a-question-about-chosen-schemas) can still be read.
The policy of such a read is the workflow's own under the name `<version>.catalog`.
Where an engine's provider wires no interrupt, the time bound is checked when the statement returns, and a result past it is refused rather than served.
A read that would pass a bound is refused, never truncated, so a cited result is always the whole result; [the model may be shown a part of it](#what-the-model-sees-of-a-result).
The turns and the wall clock are sized together: a turn ceiling without the wall clock to reach it would be decoration, so each row's wall clock pays for its turns at the slow end of measured model latency.
The statement count covers the whole run across its drives, grounding reads and repairs included.
A run keeps its last turns back for its report: when 2 turns or 20 seconds of the wall clock are left, the model is told to compose its report, or to give its answer in text, with what it has.
A drive may try to repair 3 statements that failed at the database; a policy refusal spends none of them.
The model turns and the repairs are counted per drive, so a resumed run counts both again; the statement count, the database time and the wall clock cover the whole run.
An objective is at most 4,000 characters.

One model call may take `AGENT_MODEL_TURN_TIMEOUT_MS`, 90 seconds by default and also while its stored value is not known.
Raise it for a local model; a value that is not a positive whole number is ignored, and the value is capped below half the smallest workflow deadline.
A model's own `turnTimeoutMs` ([llms/model-tuning.md](./llms/model-tuning.md)) wins over it, and a question under way keeps the value it began with.
`AGENT_MODEL_TUNING_PATH` points at a JSON file of per-model settings that replaces Studio's measured entry for each model it names; [llms/model-tuning.md](./llms/model-tuning.md) has the format.
A missing or invalid file is ignored, and `GET /api/agent/config` tells an admin which happened.

A model request that breaks in transport is sent again, at most twice in a drive.
A request the model server refuses for its size is followed by [one smaller request](#how-a-request-is-built), and the two are one turn.
A reply whose last 4,000 characters hold nothing new, every 40 of them stood in it before, is stopped, and the model is asked again.
It is told why, unless it is being asked for its answer anyway.
That happens once in a drive, in agent mode, and only while a turn and the time for it are left; what the model writes then is taken as it comes.
A reply that is cut at the output limit is answered with one request to go on where the model reads; a cut plan ends the run as failed with the reason `model-output-limit`, and its text is kept but never read as a plan.

On an engine that bills every read, a run may spend at most 10,000 billed reads across its drives.

The grounding walk that builds a run's schema inventory holds at most 10,000 objects and 200,000 columns and issues at most 1,000 listings, one per container and object kind (`src/lib/db/inventory-bounds.ts`).
It reads the database and schema the connection has open first, and the tables and views of every container before any other kind, such as procedures.
An object kind of one container whose names do not fit what is left is left out whole, and the walk goes on with the next one; only one that no inventory could hold gives its first names.
The names of all schemas of a database are read before their columns, except those of the open schema, and then the columns from the smallest schema to the largest, until the first table whose columns do not fit.
A schema of more than 500 tables is taken to be as wide as its first 500, so the columns also end where that estimate reaches the bound.
The tables after that point are in the inventory by name, and each is marked as one whose columns were not read.
When the time of the walk ends, the run keeps what was read before, but such a reading is not kept for later questions.
A note at the top of the inventory then names what is missing: at most 30 containers with how many objects of each kind they hold, the number of the others, how many tables stand by name only, and that the reading ended where it did.
A smaller context window gets fewer of the names, and at the smallest none, but always the number of containers and of tables without columns.
The panel says the same under the answer, and a name of a suggested query that is not in such an inventory is listed as not in the part that was read, not as unknown.
Where the inventory is read by catalog statements, a refused read of the tables leaves the run without an inventory, and the run's record says why.
Of chosen schemas that are read one by one, a refused read costs that schema only, unless none of them could be read.
A refused read of the foreign keys or of the indexes costs that part only: the tables stand, a note in the inventory names the part and the reason, the panel names the part under the answer, and the opening of a question that only suggests queries says that every table was read and that part was not.
Such a refusal spends none of the run's repairs.
An inventory read by a catalog statement reports only the object kinds that statement saw: a kind the engine declares but the statement cannot see is absent, which does not mean the database holds none of it.

Starting a run spends one slot of the per-user AI rate limit (`RATE_LIMIT_AI_MAX` and `RATE_LIMIT_AI_WINDOW_SEC`), shared with the `/api/ai/*` routes, and so does pausing or resuming one.
Reading a conversation or a run, following its stream, its rows and Stop are counted in the limit of the queries (`RATE_LIMIT_QUERY_MAX` and `RATE_LIMIT_QUERY_WINDOW_SEC`).
The AI limit bounds how often runs start, not what one run costs; the rows above bound a run.

## A conversation and its questions

A conversation is a row of runs on one connection and database, one run for each question, and its id is the id of the first.
`POST /api/agent/runs` with a `conversationId` asks a further question of that conversation, and without one starts a conversation.
Each question has its own permission, so one that only suggests can follow one that read data.
The browser sends only the id, and the server checks that the conversation is the same person's and on the same connection and database.
A question on another connection or database is refused, and another person's conversation is answered with the same 404 as one that does not exist.

### What the model gets of the earlier questions

When a question starts, also after one that was stopped or whose process died, the server reads the earlier ones from the ledgers of their runs and sends them to the model as what happened, oldest first (`src/lib/agent/context/history.ts`):

1. The question, after what the person attached to it and, where it was limited to [chosen schemas](#a-question-about-chosen-schemas), a line with at most ten of their names.
2. Each query the answer rests on, as a real `run_read_query` call: the ones the answer names, or the last two.
   For an answer in text these are the result it opens with and the last two.
3. A digest as the answer to that call, fenced: `r3: 200 rows, columns name, department, title, amount. amount: 83290 to 136004.`
   After it Studio says how the rows can be had, in the words an old result of this question gets: `read_result shows its rows again.`
   Where all rows of the result fit 200 tokens and no cell is cut, the rows stand there in place of the ranges, as a read shows them, and nothing is said about reading them again.
   Otherwise the first five rows, which the card shows too, follow the ranges, with as many of the first columns as fit 200 tokens, and no rows where the first column alone does not fit.
   Without them a model that is asked about "the first two" makes up their keys.
   The rows or the ranges are there while the rows are held, which is an hour from the end of the run.
   After that, and after a restart of Studio, the digest has the count and the column names, and says that the rows are no longer held and that the statement can be run again.
4. The answer.
   A question that was stopped or ended without an answer says so instead.

A model that writes its calls as text gets the same exchanges in that form.
A run that has no `run_read_query`, such as one that only suggests queries, gets each query as a fenced block in the answer, and nothing about its rows.

The newest questions are sent in full while they fit [their share of the window](#the-shares-of-the-window).
The ones before them become the question, the first 300 characters of the answer and, for a run that reads, the names of the results.
Of an attachment such a question keeps its line, "Attached by the person: Query 1, lines 4 to 9."
Older ones are counted in one line, "3 earlier questions are not shown", with their first words as far as they fit.
The run records how many questions were not sent in full (`run-finished.contextUse.earlierShortened`), a turn of the conversation route says it, and the panel says "Earlier messages were shortened for the model. You still see all."

A run whose ledger this Studio cannot read is left out.
A run is told to count or filter an earlier result with a new query.
The earlier answers are text whatever tool recorded them, so a run that files a report is told right before the question to file this one too.
Its report cites only what this question read: a citation of an earlier result is refused, and the refusal says to leave the repeated claims out or to run that query again.

`LIBREDB_AGENT_THREAD_CONTEXT=false` sends no earlier question to the model, and the panel says so.
It is the same while Studio does not know the stored value of that setting.
Where the earlier questions cannot be handed over, because of that setting or because the connection was pointed at another database since, the question is asked in the same conversation without them and `thread.declined` says why.

### One question at a time

While a question of the conversation is being answered, a second one is answered 409 with the id of the first in `workingRunId`, and nothing is stored.
A run works while it has not ended and a drive holds a claim on it that has not expired, or for 60 seconds after it was opened or resumed where no drive has claimed it yet.
A paused run and a run that was asked to stop do not work, so Stop always frees a conversation, also when the run's process is gone.

Resuming a paused question is asking it again, so it is answered 409 too while another question of the conversation works.
A paused question that a later one continued cannot be resumed, because the later one's results were named without it: 409, and it is asked again.

Checking and opening are one step within a Studio process.
Two replicas can let two questions pass, and both are then kept and shown in their order.

## The run ledger

Every run is a durable record: its events, its statements with the size of each result, and its answer or report.
The rows are not in it.
The schema that was read from the database for a question is in its record, compressed, so a resumed question goes on with it without reading the schema again.
A release up to 2.7.0 shows a conversation recorded this way and reads the schema again when it resumes one of its questions.
Its panel no longer says which parts of such a schema were not read.
Studio reads the records of earlier releases as before.
The header of every run that reads names the goal rule it is judged by, and the rule decides its tools and its ending, so a run opened by an earlier release ends as that release ended it.
A header without a rule is one written before every run named it, and is read under the rule its workflow had then (`src/lib/agent/goal-rule-of-run.ts`).
A release that does not have the rule a header names keeps the run and does not open, drive or stop it, which is what an older Studio does with these runs after a downgrade.
The routes and the panel read the ledger, not process memory, so a run started by a process that has since died reports the same state.

`WORKFLOW_TARGET_WORLD` picks the backend, and only two values are accepted:

- `local` (the default): run state in one SQLite file, `world.db`, under `WORKFLOW_LOCAL_DATA_DIR`, so one instance only.
- `@workflow/world-postgres`: run state in a PostgreSQL database of its own, which `WORKFLOW_POSTGRES_URL` names.
  Unset, that backend connects to its own development default rather than refusing, so set it.
  The backend is not in the container image or the npx package, so it runs only from an image that adds it.

`WORKFLOW_LOCAL_DATA_DIR` defaults to `.workflow-data` under the working directory.
The container image sets it to `/app/data/workflow`, `docker-compose.yml` restates it, and the npx launcher uses `~/.libredb-studio/workflow-data`.
The Linux packages, Homebrew, the snap, the Windows packages and the desktop app use `workflow-data` in the directory of `STORAGE_SQLITE_PATH`, with PostgreSQL storage too.
With OIDC sign-in a run and the history belong to the identity provider's subject, not to the display name ([OIDC.md](./OIDC.md#session-identity)).
A run history listing holds at most 50 conversations, the user's newest; older ones leave the listing, not the ledger.
A line of the history index names the connection and, where the connection reaches a whole server, the database (`catalog`).
A listing of one database, or of every other one, is filtered before that bound, so newer conversations about another database never hide the ones asked for.
A line an earlier Studio wrote names no database, so on a connection that reaches a whole server its conversation is listed among the others until a further question is asked in it.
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
| `/api/agent/containers` | POST | The schemas or databases [a question can be limited to](#a-question-about-chosen-schemas), as the agent's own user is listed them. Starts no run. |
| `/api/agent/containers/counts` | POST | How many tables and views some of them hold. Starts no run. |
| `/api/agent/conversations` | GET | The caller's conversations with the state of each, from the moment the first question is asked, newest first: all of them, those about one database, or those about every other one. |
| `/api/agent/conversations/<conversationId>` | GET | One conversation with its turns. The id is the id of its first run. |
| `/api/agent/runs` | GET | The finished conversations of the caller, newest first, from the history index alone and without the state of each: for a script that wants only what has ended. The panel reads `/api/agent/conversations`. |
| `/api/agent/runs` | POST | Opens a run and drives it. |
| `/api/agent/runs/<runId>` | GET | The run's status and events, from the ledger, without the objects of a schema capture. |
| `/api/agent/runs/<runId>` | PATCH | Pauses a running run or resumes a paused one. |
| `/api/agent/runs/<runId>` | DELETE | Asks the run to stop. |
| `/api/agent/runs/<runId>/stream` | GET | The run's timeline as newline-delimited JSON, until the run ends, with the answer's text while it is written. |
| `/api/agent/runs/<runId>/artifacts/<correlationId>` | GET | The rows of one result the run read, while they are held. |
| `/api/agent/runs/<runId>/results/<resultId>/read` | POST | Reads the rows of one result again, as below. |

### Stopping a run

`DELETE /api/agent/runs/<runId>` writes the wish to stop on the run's ledger, and from then on the run ends as `cancelled`, also when an answer, a report or a failure arrives after it.
What it had read and said until then stays.

It works also while the agent is off or a setting is not known ([when the agent is off](#when-the-agent-is-off-or-a-setting-is-not-known)).

Where the process that is asked also drives the run, the model call under way is aborted at once, and nothing the model asked for in it is done (`src/lib/agent/run-stops.ts`).
A drive in another process reads the wish between two turns and before each database step, so there a model call goes on until it is answered or its time is over.
The run then waits in the background for a statement the database is already running, for at most the 10 seconds a statement has, and for a model that is being loaded into its server's memory before the first turn.
The panel does not wait: the question reads as stopped, and the next one can be asked.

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
| `not-allowed` | 409 | The agent may not read the engine any more, or the statement guard refuses the statement now. |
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

The same stream holds the notes on the work, each with its time (`AgentRunNote` in `src/lib/agent/types.ts`): a look into the schema (`schema-looked-up`), what the model wrote before a tool call (`text-before-call`), that older messages are sent short from here on (`request-shortened`) and that a run that went on could not read the values of columns again (`column-values-unread`).
They are no ledger events, because an older release refuses a ledger with a kind it does not know, and none of them reaches the model or counts as evidence.
A note stands after a step that ended at that very time (`tool-completed`, `tool-refused`), and before every other entry of that time and every entry of a later one.

## Operations and the audit stream

Every read a run makes resolves to one registered operation, and its audit event's action is the operation's id.
An operator filters the audit stream by that id.
No setting refuses a single operation.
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
A reading of the server's own sessions or slow statements returns other users' statement text and user names, and with a session who its statement says sent it, which cannot be redacted without answering a different question.
What the connection's login may see bounds it: give the connection an [agent credential](./SEED_CONNECTIONS.md#an-agent-credential) that cannot read other users' sessions where that matters.

## What the removed AI panels did that a run does not

Studio once had an NL2SQL panel and an AI Autopilot panel; the agent replaced both.
`tests/evals/legacy-surface-coverage.test.ts` drives both panels' happy paths as agent runs and asserts them against the ledger.
What a user lost:

- An embedded user has no AI at all, because the agent is standalone-only (`tests/unit/agent-package-boundary.test.ts`).
- A model that cannot call tools drove both panels; the agent asks such a model for its tools in prose and refuses one it cannot drive that way (`src/lib/agent/capability-gate.ts`), and **Only suggests queries** still serves it.
- One click ran the model's statement, writes and DDL included; a run reads only, and the editor runs a statement only when the user runs it.
- The Autopilot report carried a score and maintenance advice; a run answers in text beside the reads the server attaches, or with claims that each cite a result or the context it captured, and the server does not check the text of either against the rows.

## Variables

| Variable | Default | What it sets |
| --- | --- | --- |
| `LIBREDB_AGENT_ENABLED` | derived | The off-switch. |
| `LIBREDB_AGENT_THREAD_CONTEXT` | on | Whether the model is sent the earlier questions of a conversation. |
| `LLM_CONTEXT_WINDOW` | what the server states | How many tokens the agent may count on; also a field on **Admin, Settings**. |
| `AGENT_MODEL_TURN_TIMEOUT_MS` | 90000 | The model call timeout: how long one model call may take. |
| `AGENT_MODEL_TUNING_PATH` | none | A per-model settings file. |
| `WORKFLOW_TARGET_WORLD` | `local` | The ledger backend. |
| `WORKFLOW_LOCAL_DATA_DIR` | `.workflow-data` | Where the `local` backend writes. |
| `WORKFLOW_POSTGRES_URL` | the backend's own | The database of the `@workflow/world-postgres` backend. |
| `VERCEL_DEPLOYMENT_ID` | none | Read only to refuse an implicit hosted backend. |
| `LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS` | 60000 | How often the resume sweep runs. |
| `LIBREDB_AGENT_STALE_RUN_AFTER_MS` | derived | How old a running run must be before the sweep claims it. |
| `LIBREDB_AI_ON_USER_CONNECTIONS` | off | Whether a run may read a connection a user keeps in server storage. |

`LIBREDB_AGENT_ENABLED`, `LIBREDB_AGENT_THREAD_CONTEXT`, `AGENT_MODEL_TURN_TIMEOUT_MS` and `LIBREDB_AI_ON_USER_CONNECTIONS` are read from the environment first, then from the settings saved on **Admin, Settings** ([STORAGE.md](STORAGE.md#the-settings-tables)).
They are read on each use, as `LLM_CONTEXT_WINDOW`, `VERCEL_DEPLOYMENT_ID` and `LIBREDB_AGENT_STALE_RUN_AFTER_MS` are.
`WORKFLOW_TARGET_WORLD`, `WORKFLOW_LOCAL_DATA_DIR`, `AGENT_MODEL_TUNING_PATH` and `LIBREDB_AGENT_RESUME_SWEEP_INTERVAL_MS` take effect at the next start: the workflow runtime builds its backend once per process from `WORKFLOW_TARGET_WORLD` and `WORKFLOW_LOCAL_DATA_DIR`, the tuning file is read once, and the sweep's interval is set when the server starts.
Each variable is described with an example in `.env.example`.
