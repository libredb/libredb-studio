# Configuring a model for Agent mode

The model, the provider and any key are environment variables read at server startup; there is no settings screen for them.
The [roster](README.md) lists the models Studio measured.

## A local model, through Ollama

A local model needs no key, and nothing leaves the machine.

```bash
# macOS
brew install ollama
OLLAMA_CONTEXT_LENGTH=32768 ollama serve            # leave running

ollama pull qwen3:4b
```

Then in `.env.local`:

```bash
LLM_PROVIDER=ollama
LLM_MODEL=qwen3:4b
LLM_API_URL=http://localhost:11434/v1
```

`LLM_API_URL` must end in `/v1`: that is Ollama's OpenAI-compatible endpoint, which the agent runtime posts to.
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

OpenAI is configured the same way, and it is the one provider that also takes a reasoning effort:

```bash
LLM_PROVIDER=openai
LLM_MODEL=gpt-6-luna
LLM_API_KEY=<your key>
LLM_MODEL_EFFORT=low    # optional: none, minimal, low, medium, high, xhigh, max
```

Agent mode calls OpenAI through the Responses API with `store: false`, because GPT-6 tool calling needs that API and OpenAI then keeps nothing a run sends.
Which efforts a model takes is the model's own: GPT-6.1 Sol and GPT-6 Astra have no `none`, and a model that does not reason (`gpt-4o`) takes none at all.
A value the model does not take is never sent, at that effort or another.
The AI SDK knows which efforts each OpenAI model takes, GPT-5.x and the o-series included, and gives a reasoning model it does not list `low` through `max`.
Agent and Plan mode both ask it and refuse to start the run with a configuration error naming the efforts the model takes, before any request reaches OpenAI.
The chat surface sends the value as it is, so there the refusal is always OpenAI's own error.
Automatic workflow selection works on GPT-6 Luna and Sol as on any other model: its one call leaves a reasoning model room to think before it answers.
Leave the variable unset for the model's default; set with any other provider it is refused as a configuration error.

## The context window

The agent is tested with models served with a context window of at least 32,768 tokens (32K).
What counts is the window your server gives the model, not the one it was trained for: Ollama, for example, serves 4,096 tokens by default on a card with less than 24 GB, so set `OLLAMA_CONTEXT_LENGTH=32768` before you start it; for llama.cpp start the server with `-c 32768`.
Where you set `-np`, llama.cpp divides that number among its slots, so give each slot 32,768: `-np 4` needs `-c 131072`.
Studio reads the served window and shows it.
Between 16,384 and 32,767 the agent works, but we do not test it, and long conversations are shortened sooner.
Under 16,384 it does not start and tells you what to change.
If your server does not state its window, set `LLM_CONTEXT_WINDOW` to the number of tokens it serves.

```bash
LLM_CONTEXT_WINDOW=32768    # optional: a whole number of tokens above zero
```

The variable does not change how the server loads the model.
It lowers a window the server serves and never raises one ([AGENT.md](../AGENT.md#the-context-window)).

Restart the server after editing the file: the variables are read at startup.

## Checking a model the roster does not list

Agent mode needs tool calling, and a model that cannot call a tool writes fluent prose and answers nothing.
This probe tells you which you have:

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
A model that answers in prose is not refused by that alone: Studio then drives it through a prose tool protocol, deciding per endpoint from what the endpoint does.
It refuses a model whose tool calling is established as absent and which cannot be driven in prose either.
The `tools` tag on an Ollama model page and a `.Tools` block in its chat template prove nothing either way.

To measure the model, ask each of the six questions in [How it was measured](README.md#how-it-was-measured) five times in a row.
A run passes only when its goal verdict is `answered`, and a surface counts only after five consecutive passes.
If a result surprises you, run it again before writing it down: a model that passes sometimes is the finding.

What to look for on a run's ledger:

| On the ledger | What happened |
| --- | --- |
| `tool-invoked` / `tool-completed` | the model called a tool and it settled |
| `answer-composed` | a result was presented; absent on every `no-answer` run |
| `report-composed` | the run reported; absent on every `no-report` run |
| `run-finished` with `stopReason` | how the loop ended |

A refused ledger-only tool writes no event, so "never called `present_answer`" and "called it and was refused" look the same on the ledger.

## Recording it

Note these, because a number without them cannot be compared:

* the exact tag (`qwen3:4b`, not "qwen")
* disk size and parameter count, from `ollama list` and `/api/show`
* the machine, and its power mode
* seconds per surface, and the verdict of each run

A model that needed settings the defaults do not give it gets them from a model-tuning document you mount, with no Studio release: [`model-tuning.md`](model-tuning.md) is its contract.
A model joins the roster as an entry in [`measured-profiles.json`](../../src/lib/agent/model-tuning/measured-profiles.json), with its `measured` text and a `rationale` for every setting that differs from the defaults; then run `bun run models:docs` and update `tests/unit/lib/agent/model-resolution-table.test.ts`.

## Run one

Open Agent mode, pick a connection, and ask a question that needs the database.
The embedded sample connection is there by default.
A finished run leaves a report whose claims cite what it read, and on the surfaces that answer with a result, the result beside it.

## When it does not work

| What you see | Where to look |
| --- | --- |
| A report with an empty answer pane | the model reported without presenting; the ledger's verdict names it `no-answer` |
| A run that ends having recorded nothing | `no-report`: the model narrated its findings instead of filing them |
| `model-timeout` | one turn exceeded the turn limit; on a Mac check the power mode first: `pmset -g \| grep powermode` (2 is high power) |
| Runs that pass alone and fail in a batch | sustained load throttles the machine; run them on a rested machine |

Every run writes its ledger to `.workflow-data`, and that is the authority on what a run did.
