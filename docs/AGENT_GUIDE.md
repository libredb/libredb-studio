# The agent, for the person using it

The agent is the rail beside the editor that answers a question about the database you are connected to.
This page says how to use it and what its words mean.
How an operator turns it on and bounds it is in [AGENT.md](./AGENT.md), and what leaves the server for a model provider is in [AGENT_DATA_FLOW.md](./AGENT_DATA_FLOW.md).

## Where the agent is

The agent is part of the standalone app only; the `@libredb/studio` npm package has none.
On a wide window the rail is a resizable panel to the right of the editor.
On a narrow window it is a sheet, opened by **Agent** in the bottom navigation.

Two shortcuts open it with the statement in your editor:

- **Ask the agent about this query** in the command palette.
- **Ask about this query** in the mobile header.

Both fill the objective box with your statement and name the **Investigate** workflow under **Advanced**, so you can see the choice they made.
Neither starts a run: pressing **Start** is always yours.
If you were already typing, the shortcut does not overwrite your text: it shows the new objective on a `Suggested:` line with a **Replace** control.

If there is no rail at all, the server has the agent turned off.
An operator finds the reason in `GET /api/agent/config`; [AGENT.md](./AGENT.md#turning-it-on) lists the reasons.

## Plan and Agent

The two buttons in the rail's header choose how a run executes.
The mode is fixed when the run opens, and nothing can widen a Plan run into an Agent run afterwards.

| Mode | What the run does |
| --- | --- |
| **Plan** | The model has no tools. Before its first turn the server reads your schema for it, so the one statement it writes names your real objects. The statement is in your engine's own language, and the run never executes it: you get it with **Copy** and **Open in new tab**. This is the mode the rail opens in. |
| **Agent** | The model gets read-only tools. It drafts statements, runs them through the agent's audited read-only path, reads the results and answers: an **Investigate** run on a SQL database in a few sentences, every other run with a report whose claims cite what it read. |

Plan mode opens on every connection.
Agent mode opens only on an engine whose provider package grants agent execution; the posture strip under the header says whether your connection's engine does.

### What a Plan run hands you

A Plan run finishes with one statement on a card above the timeline, with two checks shown beside it:

- **Names your inventory does not hold.** They are listed beside the statement.
  Columns are not checked, so an unmarked statement is one where nothing was found missing, not one known to be correct.
- **Whether it only reads.** A statement the guard did not classify as a read is marked `not classified as a read`, on the card and in the button's accessible name.
  That can mean it writes, and it can equally mean the guard could not settle the text.

On an engine whose statements are not SQL, the SQL checks cannot read the draft.
The draft is then judged by the engine's own request check on the server, with nothing executed: the card says *refused by the request check* with its reason, or *not refused by the request check*.
On an engine with no request check, the card says that nothing examined the draft.

A statement built from your real names is still not guaranteed to run: the inventory records what exists, not what your role may read.

When the schema does not hold what the question needs, the run says so on a *No statement drafted* card, with what was missing and the question that would unblock it.
That is a successful ending for a Plan run.
A Plan run that only lists things it would look at, with no statement and no refusal, did not answer.

An **Operate** plan hands back prose: the readings it would take, in what order, and what each would settle.
Where a reading is a statement your engine can run, it is in a code block with **Open in new tab** and **Copy**.
Those blocks get none of the checks above, so read one before you run it.

## Workflows

The workflow decides what a run is for, which tools it gets and what counts as an answer.
It is **Automatic** unless you name one under **Advanced**, and all five are offered in both modes.

| Workflow | Ask it | In Agent mode it has answered when |
| --- | --- | --- |
| **Investigate** | A question about the database. | On a SQL database, the model answered in text. In another language, the report makes at least one claim, and the claims do not rest only on empty results. |
| **Optimize** | Why a statement is slow. It can compare two plans it read and recommend one index or rewrite. | The report makes at least one claim that does not rest on empty results, and the recommendation rests on a plan the run read. |
| **Assess** | Where the data is incomplete, inconsistent or surprising. It can profile a table. | The report makes at least one claim that does not rest on empty results, and a table was profiled. |
| **Operate** | How the server is running now: sessions, slow queries, table and index statistics, storage, health. It names a reading its engine declares rather than writing a statement. | The report cites at least one reading. A reading that came back empty counts, because a healthy server has no blocked sessions. |
| **Analyze** | A question about the data, such as which region sold most last quarter. It presents one result it read as the answer, as a chart or a table. | The run presented an answer and its report cites that result. |

A Plan run has answered when it drafts a statement or says why it cannot ([What a Plan run hands you](#what-a-plan-run-hands-you)); a plan that hands back prose, such as an Operate plan, has answered once it says anything.

What each workflow will not do, and says so:

- **Optimize** plans are estimates.
  The comparison entry says *"Estimates only: these plans were described, not executed."*, because the executing form of a plan is refused.
- **Optimize** never applies a recommendation.
  Each one carries *"Not applied: nothing here runs this statement."*, and **Open in new tab** only opens the text in a tab.
- **Assess** records counts, never values: row counts, distinct counts and how many values match a shape, computed inside the database.
- **Operate** readings are a moment, not a history, and the entry says so.
  It cannot propose an operational action such as ending a session; that is a claim in its report.
- **Analyze** is the only workflow that can hand its answer to your editor; see [Auto-execute](#auto-execute).

### Automatic

Under **Automatic**, pressing **Start** sends your objective to the server, which asks the model to name a workflow that opens on that connection in that mode.
The rail shows *"Reading your objective to choose a workflow."* while it waits.
The run then carries a line such as *"Opened as Optimize, read from your objective."* with a **change** control.
Changing it stops this run and opens a new one with the same objective, because a run's workflow cannot be edited.

If the reading fails, the run opens as **Investigate** and says that your objective could not be classified.
Naming a workflow under **Advanced** skips the reading, so it is faster and spends no model call.
What the reading sends to the model is in [AGENT_DATA_FLOW.md](./AGENT_DATA_FLOW.md#the-classification-before-any-run).

## The objective and the conversation

The box asks *"What should the run investigate?"* and takes up to 4,000 characters.
Enter sends the question, and Shift+Enter adds a line.
It empties once the server opens the run; your question stays on the run's header and in its first timeline entry.
While a run is open the objective is one line with an **Edit** control, which puts the question back in the box for a new run.
The previous answer stays on the screen until the next run opens, so a start that was refused leaves it, the conversation and your text where they were.

A question you ask after a run has finished, on the same connection, continues that conversation.
The new run is sent the earlier questions with their queries and answers, so *"and how many of those?"* resolves.
It is not sent the rows of an earlier result; it can read them again for an hour, and it runs a new query to count or filter them.
In a long conversation the older questions are shortened for the model, and the rail then says "Earlier messages were shortened for the model. You still see all."
The rail shows where you are, for example:

> Conversation: 2 steps before this one
> 1. count my films by category
> 2. chart those

Each step is still its own run, with its own budget and report.
Press **new conversation** to start fresh, or **keep it** to change your mind.
Asking on another connection also starts a new conversation, and the rail says so.

After a reload the rail opens the last run of the conversation again, whatever connection is active: a working one with its steps and **Stop**, an ended one with its answer.
The next question continues it.
What the run answered before the reload is not opened in a tab, run or shown a second time, and the timeline says so beside the query; an answer that arrives afterwards is delivered as usual.
Only the browser tab that asked the question delivers its answer; another tab shows the run and puts nothing in its editor.
Where the run cannot be read any more the rail says so, and your next question starts a new conversation.
The browser remembers one conversation, by the id of its last run and the connection.
A sign-out forgets it, except where the sign-out keeps changes that the server has not taken.

Where the operator has turned conversations off, every question opens on its own, and the rail tells you the first time you ask a follow-up.

A run reaches a connection the server can open itself: a seed connection it lists, or a connection you keep in Studio's server storage where the operator allows it.
For any other connection the rail names, above **Start**, each condition that keeps it off, and offers no Start that must fail.

## The posture strip

One line under the header always says what reaches your database.
While a run is open it describes that run; otherwise it describes what pressing **Start** would do.
The ⓘ at its end opens the whole claim.

| The strip says | Meaning |
| --- | --- |
| *Executes nothing it drafts* | Plan mode. The text beside it says what grounds the draft: usually one schema reading, metadata only, and nothing else reaches the database. |
| *Reads only* | Agent mode: every statement is read-only and bounded, as the text beside it states. |
| *Reads only, and one statement in your editor* | Agent mode with auto-execute consented for this run. |
| *Cannot execute on `<engine>`* | Agent mode on an engine without agent execution. Plan mode drafts here, and Operate may still run. |
| *Cannot execute yet* | Agent mode with no connection resolved, so no engine is known. |
| *Refused on this connection* | A run on this connection was refused for the connection itself, for example a login that can write. The popover says why. |

On *Cannot execute on `<engine>`* an amber card above **Start** offers **Switch to Plan**.
**Start** stays enabled, because Operate sends no statement and runs there; any other workflow is refused at Start, before a run opens.

## What you see while a run goes

Below **Start**, the rail holds:

- **Run details**: a fold holding the [meter](#the-meter).
  It is open while a run is live, and its summary shows the figures that move.
- **The answer**: in Plan mode the drafted statement and its checks, in Agent mode [the text](#an-answer-in-text) or the report's claims, while the run goes the step it is on.
  It stays even when the run then fails, so a statement drafted just before a time limit is still yours to apply.
- **The timeline**: one line per event the run recorded.
  It follows the newest entry until you scroll up, and when the run ends it brings the answer into view.

The entries that only say a run began (`Run opened`, `Run started`, `Driven by`, and the schema capture) fold into one *Run setup* line.

| Entry | What it means |
| --- | --- |
| `Run opened in <mode> mode for <workflow>` | The run's header, with your objective quoted. |
| `Driven by <model>` | Which model the run uses. A resumed run may show a second one. |
| `Schema captured` | The run read the catalog once: how many objects the inventory held, in the engine's own noun (tables, collections, key patterns), and the first 8 characters of the snapshot's fingerprint. An Agent run looks tables up in this inventory without a further entry. |
| `Schema reused` | The run was grounded on an inventory an earlier run read on this connection, with its fingerprint and its age. |
| `Schema captured in part` / `Schema reused in part` | Some reads were refused; the entry names the parts the run was not given. Not folded. |
| `Schema not captured` | No inventory could be read. A Plan run is then asked to refuse rather than invent names. |
| `Tool invoked` / `Result stored` | A call, then its result: rows, columns, elapsed time and the result's id. |
| `Statement drafted` | Plan mode: the statement the run wrote, with a one-line summary of the checks; the statement itself is in the answer. Agent mode: each statement the model drafts, quoted with its rationale and an **Open in new tab** button. A suffix such as `not classified as a read` carries the guard's mark. |
| `Plans compared` / `Index recommended` / `Rewrite recommended` | Optimize. |
| `Profiled <table>` | Assess: counts and findings. |
| `Answer composed` | Analyze: the result the run named as its answer, and whether it is shown as a chart or a table. |
| `Report composed` | How many claims the report makes, each citing evidence. |
| `Closing statement` | The model's closing prose. It cites nothing. |
| `Refused by policy` / `Approval required` | The agent's policy denied a call, or the call needs an approval this run does not have. |
| `Refused before the database` | Studio refused a call before anything reached the database, in Studio's own words. |
| `The database refused the statement` | The engine's own message, quoted. |
| `Held back <tool>` / `Declined <tool>` | The server did not run a call and said what it wanted instead. |
| `Asked to …`, `Told …` and similar | The server guided the model on a turn, for example `Told this is its last turn`. |
| `Stopped after saying` | The model ended without filing a report; the entry quotes what it said last. |
| `Paused` / `Resumed` / `Stop requested` | Your controls. After a stop the run takes no further step and ends as stopped; what it had read stays. |
| `Run answered` / `Run did not answer` | The run's ending; see [What "answered" means](#what-answered-means). A run that failed says why. |

Headlines and details are the application's own words.
Anything that came from the model, the engine or you is shown as a quoted block, because database content is untrusted.
The closing statement is rendered as simple markdown (headings, lists, bold, inline code) inside its own bordered block, and nothing in it becomes a link or HTML.

The controls under an entry:

- **Open in new tab** opens a new tab with the statement and runs nothing.
  The tabs that are open keep their text and their results.
- **Show result** opens a stored result in the bottom panel: the grid, the plan view or a chart, as the run recorded it, with a badge naming the run.
  It works for up to one hour after the run ends, unless newer results needed the room or Studio was restarted.
- **Copy all** copies the model's whole prose.

An Analyze answer opens in the bottom panel on its own as it arrives, since a chart described in a sentence is not an answer.
So does the result an answer in text opens with.
Under each claim of a report, chips name the evidence it cites, and **Evidence** unfolds each citation in full.
A citation the rail cannot match to anything the run read says so in words.

**Pause**, **Resume** and **Stop** sit beside **Start** while they apply.

### An answer in text

An Investigate run on a SQL database ends with the model's first reply that is text and asks for no tool.
Studio, not the model, adds what stands under it:

- **The result it opens with**: the one the model named, or else the last read that returned rows.
- **Evidence**: every read of the run with its statement, its name such as `r3`, its number of rows and whether that is the most one read returns.
  A query whose plan alone was read stands there as a plan.
- **Facts**, each only where it is true: no query was run, the result has as many rows as the agent reads at once, how many of its rows the model was shown when it was not all of them, the answer names a result that does not exist, or the answer was cut at the model's limit.

A number in the text is not checked against the rows, so open the result where a number matters.
A query inside the text was not run: Studio says under it whether it changes data, or that it may where Studio cannot tell, and **Apply to editor** hands it to you.
Studio looks at the kind of statement and not at the functions it calls, so a `SELECT` whose function changes something counts as a read.

## Auto-execute

An **Analyze** run in **Agent** mode can also run its answer in your editor, where the engine supports it.
Pressing **Start** on such a run shows a consent step first: the checkbox *"Also run the final answer in my editor"*, the terms, **Start run** and **Cancel**.
**Cancel** sends nothing and keeps your objective.
The choice is recorded on the run and cannot be changed afterwards.

With consent, the answer's statement is opened in a new tab of your editor and run there, on the connection the run was opened on, in the same read-only session the run used, at the editor's 500-row limit and with no time limit.
Nothing is added to the statement, not even a row limit.
It runs only when all three hold:

1. The run executed that exact statement itself.
2. The engine's plan for it reads as cheap: an indexed access path within the cost bound, or an indexed search at every step.
   Anything it cannot read counts as risky.
3. The run's own execution of it took 2 seconds or less.

Otherwise the statement is opened in a new tab unrun, with a sentence beginning *"Not run for you:"* that names the condition that failed.
If you switched the editor to another connection meanwhile, the statement is not run either.
While an edit of an object waits for the database's answer, no tab is opened, and the timeline says so beside the query.
[AGENT.md](./AGENT.md#handing-the-answer-to-the-editor-auto-execute) has the operator's side.

## What "answered" means

How a run ended and whether it answered are two different facts.
The status (`succeeded`, `failed`, `cancelled`) says how it ended: a run whose model stopped without a report can end `succeeded`, and one that ran out of turns ends `failed`.
So the last entry reads **Run answered** or **Run did not answer**, against the bar of its workflow in the [Workflows](#workflows) table.

When it did not answer, one sentence names what is missing, for example *"No table was profiled, so the state of the data was never established."*
A run you stopped says it was stopped rather than listing what it lacked.
A run with no shortfall says how it ended instead, for example that it reached its step limit and what it gathered is above.
A run that failed for a reason outside the answer (the model provider unreachable, rate limited or refusing the key, a connection that no longer resolves, an engine without a read-only path) says so in the timeline and again above **Start**, so you can fix it first.
Where a provider package refused in its own words, the rail quotes them.

## The meter

**Run details** holds three gauges, and they show only what the server enforces and the run's record counts:

| Gauge | Counts |
| --- | --- |
| **Statements** | Every statement the run sent, including schema reads and repairs. |
| **Database time** | The time completed reads took in the database, not the wall clock. |
| **Repair attempts** | Statements that failed at the database in a way the server could not answer itself. A policy refusal spends none. |

Under them, **What is counted**, **Ceilings** and **Answer reserve** explain the figures.
Every limit belongs to the run's workflow, read from the run's own record; [AGENT.md](./AGENT.md#what-bounds-a-run) has the numbers.
Before a run opens under **Automatic** the meter states no limits, because no workflow has been chosen yet.
When a run has ended by itself, a line under the gauges says how much of the model's context window its last request took: "Used 21,400 of 32,768 tokens."
A run that was stopped or broke off has no such line, and where the model server does not state its window the line names only what was used.
It is no gauge, because it does not add up over the run: [a request that grows too large is made smaller](./AGENT.md#how-a-request-is-built).

Things the figures do not tell you at a glance:

- **A resumed run continues its spend.** Statements and database time carry over, and the deadline is wall clock from when the run opened, so a pause spends it.
- **Every figure is a floor.** Some spend the server charges is not visible in the record.
- **A run near its limits is told to finish.** Shortly before a ceiling the run is told this is its last turn, so a short run is often a partial answer rather than a missing one.
- **An answer cut at the model server's length limit** is a different ending from running out of time, and the rail names it.

## When the model is refused

Before an **Agent** run opens, the server asks the model to call one trivial tool and watches the answer.
A model that streams but answers in prose instead of calling the tool still runs: its tools are described to it in prose and its reply is read back for one action.
The run looks the same in the rail.

A model that cannot be driven either way is refused, and the rail shows *"This model cannot drive an agent run."* with:

- **The probe could not establish:** one chip per missing capability, such as tool calling or streaming.
- The server's sentence, the only place the model's name and the endpoint's own words appear.
- What to try next.
  Usually that is **Switch to Plan mode**, since Plan mode uses no tools and is never probed; the rail says it *may* still work, not that it does.
  If the endpoint was seen answering without streaming, Plan mode is not offered, because it reads the same stream.

A bad key, a rate limit or an unavailable provider is not a refusal of the model: the run starts and fails with its own sentence.
So does a question whose data did not fit the model's context window: ask for fewer rows or columns, or have the model served with a larger window.

A model needs a context window of at least 16,384 tokens, and the agent is tested from 32,768.
Between the two the rail says so above the question and the agent works.
Under 16,384 **Start** is disabled: **How to fix it** says what to change, and **Check again** reads the window again without reloading the page.
Earlier answers stay readable.

To set up a local or hosted model, see [llms/setup.md](./llms/setup.md); the models measured to work are listed in [llms/README.md](./llms/README.md).

## History

The **Run history** button in the header lists the conversations you have finished, newest first.
Each row shows the latest question, the number of steps, whether it answered and when it ended.

- Open a conversation to read every step's question, its answer or its claims and closing words without starting a run.
- The list is yours alone and shows finished runs only; a run still going is the live timeline.
- The list keeps the 50 newest conversations and loads them in pages with **Load more**.
  Older runs leave the list, not the record.
- A run recorded by a Studio with a language, workflow or rule this one does not have is listed, and opening it says what is missing.

## Limits

- **The agent cannot write.** Every read goes through its audited pipeline under the engine's read-only boundary, and writes are refused before they reach the database.
- **That pipeline is the agent's only.** A statement you run in the editor does not pass through it and is not in the agent's audit trail.
- **Agent mode runs only where the engine's provider grants it.** Plan mode opens everywhere.
- **Each statement is bounded** by the rows and seconds the posture strip states.
  A read over a bound is refused, never cut short, so a cited result is always the whole result.
- **It never executes a recommendation.** Auto-execute is the one exception, for an answer, under the conditions above.
- **Stop ends the model's answer at once.** A statement the database is already running is waited for, and so is a model that is still being loaded.
- **A run's stored rows do not outlive it.** A report can outlive the rows it cites, and a result shown from a run cannot be exported.
- **An interrupted run is resumed eventually**, after its claim expires, not at once.
- **It reads what your connection's login can read**, and no more.
- **Long runs need a patient proxy.** Behind a reverse proxy, the run's stream stays open for the whole run; [AGENT.md](./AGENT.md#deployment) names the timeout to raise.
