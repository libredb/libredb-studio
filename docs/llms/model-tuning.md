# Giving a model settings of your own

Studio ships a document of the settings each measured model is driven with, [`measured-profiles.json`](../../src/lib/agent/model-tuning/measured-profiles.json).
A model it does not name runs with the compiled defaults, except for the two settings under [The settings](#the-settings) that a model with no entry is offered.
A model-tuning document of your own adds or replaces entries, with no Studio release and no code change.
Start from [`model-tuning.example.json`](model-tuning.example.json), a complete valid document with one model that a test parses on every run.

## Where it goes

| | |
| --- | --- |
| Anywhere | `AGENT_MODEL_TUNING_PATH=/etc/libredb/model-tuning.json`, then restart |
| Kubernetes | `agent.modelTuning.existingConfigMap` (or `.document`): the chart mounts it and sets the variable; see [`charts/libredb-studio/README.md`](../../charts/libredb-studio/README.md) |

A relative path is resolved against the working directory, and the path Studio opened is reported back.

## Checking that it took effect

A document that is missing, unreadable or off-schema in its envelope is ignored, and the shipped entries stand.
`GET /api/agent/config`, as an admin session, says which happened:

```jsonc
{ "modelTuning": { "state": "applied",  "path": "/etc/libredb/model-tuning.json",
                   "models": 1, "ignoredKeys": [], "skippedEntries": [], "digest": "9f2c..." } }
{ "modelTuning": { "state": "ignored",  "path": "...", "reason": "schemaVersion: Invalid input: expected 1" } }
{ "modelTuning": { "state": "unset" } }
```

`ignoredKeys` lists what your document said that this Studio does not implement, such as a misspelling or a setting from a newer Studio; the entry was applied around those keys.

`skippedEntries` names each entry that did not read, with the value at fault; the entries beside it apply.
So `"models": 49` on a fifty-entry document is a skipped entry, not a success:

```jsonc
{ "skippedEntries": ["qwen3:8b: settings.turnTimeoutMs: Too big: expected number to be <=179999"] }
```

An entry whose `id` is at fault is named by its position instead, such as `#37: id: ...`.

`digest` is the SHA-256 of the document's bytes as read, and a run records the same value, so comparing the two tells you whether the file changed between them.

## What a run records

Each stretch of a run writes a `driver-resolved` entry naming the model, its provider, and where its settings came from: `bundled`, `operator` with the digest above, or `operator-ignored`.
It is recorded per model: a run on a model your document does not name records `bundled`.
It is recorded per drive: a run resumed after the configuration changed holds two entries that may disagree.

## The shape

```jsonc
{
  "schemaVersion": 1,          // must match this Studio's version
  "measuredAgainst": { ... },  // optional: what your numbers were obtained under
  "models": [ ... ]            // one entry per model
}
```

`measuredAgainst` records the environment of the measurement: `turnTimeoutMs`, a `protocol` sentence, and the `defaults` your Studio was running.
Studio does not use it, but when the block is present it must hold `turnTimeoutMs`, `protocol` and a `defaults` object, which may be empty, or the whole document is ignored.
Write it so the numbers can be compared with anyone else's.
A copy of Studio's own document is read too: it states its protocols in a top-level list `protocols` in place of that sentence.

Each entry in `models` needs an `id` and a `measured` sentence, and states only the settings it measured.
`rationale` is prose arguing for a setting, under that setting's own name.
Studio's own entries can also hold `protocol`, `contextWindow`, `server`, `tasks` and `largerWindows`, the record of how they were measured.
In your document they set nothing, and `ignoredKeys` lists them: the window is `LLM_CONTEXT_WINDOW` and what the model server serves.
`id` is matched case-insensitively, but tags are not stripped: a bare `qwen3.8` does not find `qwen3.8:latest`.

## The settings

Every one is optional.
What you do not state resolves to the default in the last column, with one exception: entry-level `sampling` is a complete statement, so a key left out of it is not sent (`sampling: { temperature: 0 }` sends no `topP`, and `sampling: {}` sends neither).

| setting | type and bounds | what it decides | default |
| --- | --- | --- | --- |
| `sampling` | `{temperature?: 0-2, topP?: 0-1}` | how every turn of this model is sampled | `{temperature: 0, topP: 1}` |
| `perWorkflow` | the same object, per workflow id | sampling for the named workflows only | none |
| `unreportedCallCeiling` | integer 1-100 | how many calls it may make without reporting before the run is narrowed to the tools that would finish it | `12` |
| `reportReminderLimit` | integer 0-5 | how many times a turn with no call and no report is answered with the report reminder | `1` |
| `planStatementRetries` | integer 0-5 | extra turns a plan run gets when its prose named neither a statement nor a refusal | `1` when not stated, see below |
| `presentReminderLimit` | integer 0-5 | how many times a report may be held to ask for the answer that belongs beside it | `1` |
| `verdictHoldLimit` | integer 0-5 | how many times a report whose own verdict would reject it may be held and told why; a run about to pass never reaches this hold | `2` |
| `compareHoldLimit` | integer 0-5 | how many times a report resting on plans the run never compared may be held and told which two to compare; a run about to pass never reaches this hold | `1` |
| `retryEmptyTurn` | boolean | whether a turn that came back empty is asked once more before the run is ended | `false` |
| `retryUnreadStop` | boolean | whether a run that stopped having called nothing is told once to read the database itself instead of being ended; it subsumes `retryEmptyTurn` | `true` when not stated, see below |
| `unreadStopAsks` | integer 0-5 | how many times that sentence is said, where `retryUnreadStop` answers at all; `0` means the stop is never answered | `1` |
| `suppressPlanReasoning` | boolean | whether this model's plan turn asks the endpoint for no reasoning; it reaches the OpenAI-compatible adapter only (`openai`, `ollama`, `custom`), so it does nothing on `gemini`, and on `openai` an operator's `LLM_MODEL_EFFORT` wins over it | `false` |
| `suppressAgentReasoning` | boolean | the same for this model's agent turns, for a model that either answers at once or thinks until the turn limit; same adapters and the same precedence of `LLM_MODEL_EFFORT` | `false` |
| `refusalExamples` | boolean | whether a refused call is handed a worked example built from this run's ledger | `false` |
| `turnTimeoutMs` | integer 1000-179999 | how long one turn of this model may take | the product's limit |

Workflow ids for `perWorkflow`: `investigation`, `query-optimization`, `database-assessment`, `operations`, `data-analysis`.
A question opens two of them: `investigation` with **Can read data** and with **Only suggests queries**, and `operations` with **Reads server activity**.
The other three are accepted and reach no question.
`perWorkflow` merges onto the entry's `sampling`, or onto `{temperature: 0, topP: 1}` when the entry states none.
For an endpoint that refuses `topP`, state `sampling: { temperature: ... }` at the entry level so `topP` is not inherited.

`planStatementRetries` and `retryUnreadStop` resolve to `1` and `true` when they are not stated, whether the model has no entry or its entry leaves them out.
Each buys one extra turn, only on a run that has already fallen short, so such a model is offered both: one plan ask (`planStatementAsksFor`) and one answer to a stop that read nothing (`answersUnreadStop`), in [`src/lib/agent/models/index.ts`](../../src/lib/agent/models/index.ts).
A stated value still wins: a `0` or a `false` you write is a measurement, and Studio does not overrule it.

Five settings are accepted and reach no question either: `planStatementRetries`, `presentReminderLimit`, `compareHoldLimit`, `retryUnreadStop` and `unreadStopAsks`.
They, and the three workflow ids above, still count for a run that an earlier release started and that is resumed after an upgrade.
Studio's own entries state none of them.

## The rules

An entry replaces the shipped entry for that model whole.
Re-stating a measured model with one setting drops the others to the compiled defaults, not to the shipped entry's values.

A key this Studio does not implement is applied around and listed in `ignoredKeys`, so a document written for a newer Studio keeps working on an older one.
`threadContextMaxChars` is such a key now: how much of a conversation a model is sent follows from its context window ([The shares of the window](../AGENT.md#the-shares-of-the-window)).

An entry that breaks a bound, misses `measured` or repeats an id already taken is skipped and listed in `skippedEntries`; the rest of the document applies.
Every bound in the table, `measured` on every entry and one entry per id hold for every entry.

A document carries no wording: the sentences Studio says to a model stay in Studio, so a file cannot decide what Studio says mid-run.

Measure before you override: five consecutive passing runs per surface at the settings you write down, as [How it was measured](README.md#how-it-was-measured) describes.
