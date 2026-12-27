# Configuring a model for the agent

An administrator sets the model on **Admin, Settings**, under **AI model**, or in the environment of the server.
The [roster](README.md) lists the models Studio measured.

## On the page

The page can save settings when Studio keeps its data on the server: with `STORAGE_PROVIDER` set to `sqlite`, `libredb` or `postgres` ([STORAGE.md](../STORAGE.md)).

1. Choose the provider: Google Gemini, OpenAI, Ollama, or any other server with an OpenAI-compatible API.
2. Type what it needs: a key for Gemini and OpenAI, the address for an OpenAI-compatible server, and the model where the default is not the one you want.
3. Press **Test connection** and read whether the model works, or what to change.
4. Save, open a connection and ask the agent.

A saved value needs no restart.
People who have Studio open see the change to the agent after they load the page again.

- Changing the key, the provider or the address needs a sign-in from the last 10 minutes; **Sign in again** on the card leads to one.
- The key is never shown again.
  It is stored for the provider and the address it was typed for, and a save that changes either without a new key removes it.
- A variable in the environment wins over a value saved on the page: its field is locked and names the variable.
  With `LLM_API_KEY` in the environment, a provider and an address saved on the page are not used either.
  Whoever moves the key into the environment moves `LLM_PROVIDER` and `LLM_API_URL` with it; without them Studio uses the default provider and its address.
- With `DB_HTTP_BLOCK_PRIVATE_HOSTS` on, the address can only be set in the environment.

The rest of this page names the variables; on the page the same settings are fields.

### Test connection

The test asks the model once, with what the card shows and before anything is saved.
It sends one fixed sentence and offers one tool, with no question, schema or row, and a paid model bills that request.
Where the page cannot be changed, it asks the model that is in use.

- A green check: the model answered piece by piece and called the tool, which is what the agent needs.
- An amber triangle: the model works with a limit. It called no tool, so the agent asks it for each step as text.
- A red cross: the test failed, and the sentence says what to check, such as the key, the model's name or the address.

The first test of a local model can take a minute, because the server loads the model.
A result goes when a field of the card changes.
Once somebody else has saved settings, nothing is tested until **Load again** has read them.
The test does not measure the [context window](#the-context-window).

## From the environment to the page

Settings that stand in the environment, such as in a `.env` file, move to Studio in three steps on **Admin, Settings**.
You can stop after each one: until a line is gone and Studio has restarted, the environment goes on winning.

1. Choose **Copy all to Studio**, or **Copy to Studio** on one card, and copy the values.
   Nothing changes by it, because a line in the environment wins over a value saved in Studio.
2. Delete the lines the page names under **Lines that can go**, and only those.
   A line deleted before its value was copied leaves the default in force.
3. Restart Studio.
   The same values are in force then, and their fields can be changed.

Several Studio servers can share one store.
A server without these lines uses the copied values at once.
Delete the lines of every server and restart them all.

A line under **Lines to correct** holds a value that cannot be used or copied as it is written.
Correct it in the environment, or delete it where the page says so.

In a container the lines change only with a new container.
Studio's data directory has to be on a volume that lasts, or the copied values go with the old one.
Keep the key somewhere until the model answers.

The key goes together with its provider and its address: delete `LLM_API_KEY` first, or in one step with `LLM_PROVIDER` and `LLM_API_URL`.
If the lines of the provider and the address are gone and the line of the key is still there, the saved provider and address are not used, as [On the page](#on-the-page) says.
If you copied the key too, delete the line of `LLM_API_KEY`.
Otherwise put the lines of `LLM_PROVIDER` and `LLM_API_URL` back.
Then restart Studio.

A copy needs a sign-in from the last 10 minutes for five settings: `LLM_API_KEY`, `LLM_PROVIDER`, `LLM_API_URL`, `LIBREDB_MCP_URL` and `LIBREDB_MCP_TOKEN_LABEL`.

## A local model, through Ollama

A local model needs no key, and nothing leaves the machine.

```bash
# macOS
brew install ollama
OLLAMA_CONTEXT_LENGTH=32768 ollama serve            # leave running

ollama pull qwen3:4b
```

Then choose **Ollama** on the page and type the model, or write in `.env.local`:

```bash
LLM_PROVIDER=ollama
LLM_MODEL=qwen3:4b
LLM_API_URL=http://localhost:11434/v1
```

The address, `LLM_API_URL`, must end in `/v1`: that is Ollama's OpenAI-compatible endpoint, which the agent runtime posts to.
What a run sends, and where, is in [`../AGENT_DATA_FLOW.md`](../AGENT_DATA_FLOW.md).

## A hosted model

A hosted model takes one line more, its key:

```bash
LLM_PROVIDER=gemini
LLM_MODEL=gemini-3.5-flash-lite
LLM_API_KEY=<your key>
```

The key is read server-side only.
It is never sent to the browser and never written to a run's ledger.

Ollama Cloud is Ollama with its own address and a key, which you make at <https://ollama.com/settings/keys>:

```bash
LLM_PROVIDER=ollama
LLM_MODEL=gpt-oss:120b
LLM_API_URL=https://ollama.com/v1
LLM_API_KEY=<your key>
```

OpenAI is configured the same way, and it is the one provider that also takes a reasoning effort:

```bash
LLM_PROVIDER=openai
LLM_MODEL=gpt-6-luna
LLM_API_KEY=<your key>
LLM_MODEL_EFFORT=low    # optional: none, minimal, low, medium, high, xhigh, max
```

The agent calls OpenAI through the Responses API with `store: false`, because GPT-6 tool calling needs that API and no response is then kept to be read back.
OpenAI's own retention, such as its abuse-monitoring logs, still applies.
Which efforts a model takes is the model's own: GPT-6.1 Sol and GPT-6 Astra have no `none`, and a model that does not reason (`gpt-4o`) takes none at all.
A value the model does not take is never sent, at that effort or another.
The AI SDK knows which efforts each OpenAI model takes, GPT-5.x and the o-series included, and gives a reasoning model it does not list `low` through `max`.
The agent asks it, and refuses the question with a configuration error that names the efforts the model takes, before any request reaches OpenAI.
The AI features outside the agent send the value as it is, so there the refusal is always OpenAI's own error.
Leave the variable unset for the model's default; set with any other provider it is refused as a configuration error.

## The context window

Serve the model with a context window of at least 32,768 tokens (32K): the agent is tested from there.
Between 16,384 and 32,767 it works, but we do not test it, and long conversations are shortened sooner.
Under 16,384 it does not start and tells you what to change.

What counts is the window your server gives the model, not the one it was trained for.
Studio reads it from the server and shows it under the model's name.

| Server | How to set the window | Where Studio reads it |
| --- | --- | --- |
| Ollama | `OLLAMA_CONTEXT_LENGTH=32768` before `ollama serve` | `/api/ps`, `context_length` |
| llama.cpp | `-c 32768` | `/v1/models`, `meta.n_ctx` |
| vLLM | `--max-model-len 32768` | `/v1/models`, `max_model_len` |
| SGLang | `--context-length 32768` | `/v1/models`, `max_model_len` |
| LM Studio | the context length you load the model with | `/api/v1/models`, `loaded_instances` |

If your server does not state its window, set `LLM_CONTEXT_WINDOW` to the number of tokens it serves.

```bash
LLM_CONTEXT_WINDOW=32768    # optional: a whole number of tokens above zero
```

The variable does not change how the server loads the model.
It lowers a window the server serves and never raises one ([AGENT.md](../AGENT.md#the-context-window)).
Restart Studio after you change the variable; the field on the page needs no restart.

### Ollama

Ollama serves 4,096 tokens by default on a card with less than 24 GB, so set `OLLAMA_CONTEXT_LENGTH`.
It does not refuse a request that is too long: it drops the oldest messages, answers as if nothing happened, and says so only in its own log.
That is why Studio reads the window again before each question.

Ollama decides the size when it loads the model.
Until then Studio shows no window, and the first question loads the model.
An old Ollama does not state the window at all: v0.9.6 does not, v0.11.11 and later do.
Update it, or set `LLM_CONTEXT_WINDOW`.

### llama.cpp

Where you set `-np`, llama.cpp divides the number of `-c` among its slots, so give each slot 32,768: `-np 4` needs `-c 131072`.
Studio reads the window of one slot, which is what one request gets.

Set `LLM_MODEL` to a name from the server's `/v1/models`.
llama.cpp answers to any name, but Studio finds the window only under a name in that list.
A router, which loads a model on its first request, states no window before that, and Studio works with 32,768 for that question.

A request that is too long is refused with the size of the request and the window.

### vLLM

A request that is too long is refused with the window.
vLLM 0.33.0 stops counting one token above it, so its "at least 32769 input tokens" is not the size of the request, and Studio does not show it as one.

### SGLang

SGLang can hold less than the window it states.
Its memory for running requests, the KV pool, can be smaller than `--context-length`: because of `--max-total-tokens`, or because the card is full, which only a warning in its log says.
`/v1/models` still states the whole window, so Studio cannot see it, and a request between the two sizes is refused.
Studio then goes on with the size the refusal names.

To check, compare `max_total_num_tokens` with the window:

```bash
curl -s http://localhost:30000/get_server_info | grep -o '"max_total_num_tokens": *[0-9]*'
```

If it is smaller, free memory on the card or serve a smaller window.

### LM Studio

Load the model before you ask, because only a loaded model has a window.
If it is loaded more than once with different sizes, Studio works with the smallest.

### A hosted provider

A hosted provider's window is what its catalogue states, and there is nothing to set.
Studio reads it from the provider's model list, for Ollama Cloud from `/api/show`, and for OpenAI from a list of its own.
A model that is not in OpenAI's list counts as 32,768 tokens, and `LLM_CONTEXT_WINDOW` changes that.

## Checking a model the roster does not list

The agent reads a database through tools, so its model has to call them.
A model that calls none writes fluent text about data it never read.
This request tells you which you have:

```bash
curl -s http://localhost:11434/api/chat -d '{
  "model": "qwen3:4b",
  "messages": [{"role": "user", "content": "Check this database health."}],
  "tools": [{"type": "function", "function": {
    "name": "inspect_operations",
    "description": "Read live database operational state.",
    "parameters": {"type": "object",
      "properties": {"kind": {"type": "string", "enum": ["health"]}},
      "required": ["kind"]}}}],
  "stream": false
}' | grep -o '"tool_calls".\{0,120\}'
```

A usable model answers with a `tool_calls` array naming `inspect_operations`.
Studio makes such a request itself before the first question that may read data or the server's activity.
For **Can read data** and **Reads server activity** the model's server must stream its replies; Studio refuses one that does not.
A model that answers it in prose still works: Studio describes the tools to it in text and reads the call from its reply.
A model that works neither way cannot read a database, and the panel then offers **Only suggests queries**, which needs no tool.
The `tools` tag on an Ollama model page and a `.Tools` block in its chat template prove nothing either way.

To measure the model, let `scripts/agent-model-protocol.ts` ask the questions of [measurement protocol 2](../../tests/fixtures/agent/model-protocol/key.json), whose right answers were written before any run.
It needs:

* a model server that serves the model with 32,768 tokens, and a Studio that runs with it and offers the embedded sample
* a second database, filled with what `bun tests/fixtures/agent/model-protocol/app-500.ts` prints, on the engine the key names under `engines`, and a [seed connection](../SEED_CONNECTIONS.md) to it with the id `app-500` and a role that can only read
* a file with the `ADMIN_PASSWORD` of that Studio, and its `ADMIN_EMAIL` if it has another than the default

Then one call measures the model:

```bash
bun --env-file=<file> scripts/agent-model-protocol.ts ask \
  --studio http://127.0.0.1:3000 --server "llama.cpp b9100" --out <folder>
```

A task passes with five runs in a row, and ends when that cannot happen any more within ten runs.
Stopped and called again, the driver goes on where it was.
It judges the rows, and a person judges the text: read `to-read.md` in the folder of the model, write a verdict for each run as its head says, and call `ask` again, which asks what the verdicts opened again.
With nothing left to ask, `bun scripts/agent-model-protocol.ts table --out <folder>/<model>-32768` writes the numbers into `table.md`.
If a result surprises you, read its run before writing it down: a model that passes sometimes is the finding.

The ledger of a run says what the model did.
`GET /api/agent/runs/<runId>/stream` answers it line by line, and `POST /api/agent/runs`, which the panel sends for each question, answers the `runId`.
For a question asked with **Can read data** on a SQL engine, look for these:

| On the ledger | What happened |
| --- | --- |
| `driver-resolved` | the model, its window in `window`, and where its settings came from |
| `statement-drafted` | the query the model wrote, and its reason |
| `tool-invoked`, `tool-completed` | a call began, and it gave a result: `resultId` is its name, and `rowsShown` how many of its rows the model was shown at once |
| `tool-refused` | Studio or the database refused a call, with the reason |
| `call-declined` | Studio did not take a call, with a code, and nothing reached the database |
| `guidance-issued` | Studio told the model something, such as that its turns are nearly used up |
| `run-finished` | how it ended |

On `run-finished`, these say whether there is an answer:

| Field | What it holds |
| --- | --- |
| `stopReason` | `answered-in-text` when the model answered; any other names what ended the run |
| `reason` | why the run failed, in place of `stopReason` |
| `answerText`, `answerResult` | the answer, and the result it opens with |
| `answerFacts` | what the text does not say, such as `no-query` when it read nothing |
| `goalVerdict` | `answered`, or `unanswered` with `no-answer` in `unmet` |

`search_schema`, `describe_tables` and `read_result` send nothing to the database, so a call of them that worked is not on the ledger.
A question about server activity, and a question in another query language, still end with a report: `report-composed`, and `no-report` where it is missing.
A question asked with **Only suggests queries** calls no tool, and its answer is in `closing-statement`.

## Recording it

Note these, because a number without them cannot be compared:

* the exact tag (`qwen3:4b`, not "qwen")
* disk size and parameter count, from `ollama list` and `/api/show`
* the machine, and its power mode
* `table.md` of the measurement

A model that needed settings the defaults do not give it gets them from a model-tuning document you mount, with no Studio release: [`model-tuning.md`](model-tuning.md) is its contract.
A model joins the roster as an entry in [`measured-profiles.json`](../../src/lib/agent/model-tuning/measured-profiles.json), with its `measured` text and a `rationale` for every setting that differs from the defaults.
It states `protocol: 2`, `contextWindow`, `server` and the `tasks` that `table.md` ends with; a task that did not pass also gets a `note` with the reason.
A model of which a task did not pass is listed under the known limits and is not counted as supported.
Then run `bun run models:docs` and update `tests/unit/lib/agent/model-resolution-table.test.ts`.

## Run one

Choose a connection, look that **Can read data** stands under the box of the agent's panel, and ask a question that needs the database.
The embedded sample connection is there by default.
The answer is text, with the rows in a card below it.
Open the line under the answer: it lists each query that ran, names the model, and says how much of its window was used.

## When it does not work

| What you see | Where to look |
| --- | --- |
| *No query was run for this answer.* under a question about the data | the model answered without reading: ask again, and measure the model if it stays so |
| *The model ended without an answer.* | its last turns held no text: `no-answer` on `run-finished` |
| *The model did not answer in time.* | `stopReason`: with `model-timeout` one turn took too long, so raise `AGENT_MODEL_TURN_TIMEOUT_MS`; with `deadline-exceeded` the whole question did. On a Mac check the power mode first: `pmset -g \| grep powermode` (2 is high power) |
| *The model used all its steps before it had an answer.* | the calls on the ledger: a model that repeats one or never stops reading does not suit the agent |
| *The answer was cut at the model's limit.* | the output limit of the model server |
| *This question and its data did not fit the model's context window* | [the window](#the-context-window) the server gives the model |
| *... cannot read the database by itself. It can write queries.* | the request above: the server refuses the tools, or the call that comes back cannot be read |
| *An administrator switched the agent off, so this answer stopped.* | `stopReason` is `agent-switched-off`: `LIBREDB_AGENT_ENABLED` was turned off while the question was open |
| *The model server did not answer.* | the server and its address, `LLM_API_URL`; an administrator finds what the server said under **Details** |
| Questions that work alone and fail in a batch | sustained load slows the machine down: measure on a rested one |

The ledger is the authority on what a run did, and [AGENT.md](../AGENT.md#the-run-ledger) says where it is kept.
