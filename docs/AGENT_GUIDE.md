# The agent, for the person using it

The agent is the panel beside the editor that answers questions about the database you are connected to.
This page says how to use it and what its words mean.
How an operator turns it on and bounds it is in [AGENT.md](./AGENT.md), and what leaves the server for a model provider is in [AGENT_DATA_FLOW.md](./AGENT_DATA_FLOW.md).

## Where the agent is

The agent is part of the standalone app only; the `@libredb/studio` npm package has none.
On a wide window it is a panel to the right of the editor, about 400 pixels wide, that you can make wider or narrower down to 300.
On a window under 768 pixels it is a sheet, opened by **Agent** in the bottom navigation.
A change of the window's width loses nothing: the conversation and the text you typed are the same in both.

To give its place to the editor, press **Hide the agent** in the panel's header or drag the panel's edge to the right.
A narrow strip with the word **Agent** stays at the edge of the window; press it, or drag it back, to show the panel with the width it had.
Your browser remembers that the panel is hidden.
A question that is being answered goes on while the panel is hidden, and the strip says **Working** and then **Answer ready**.
Whatever asks the agent from elsewhere, such as **Ask about this query**, shows the panel again.

**Ask the agent** in the command palette moves the cursor to the box.

If there is no agent at all, the server has it turned off or has no model.
Where only the model is missing, an administrator sees the strip, which opens to what is missing and **Set up a model**, the way to **Admin**, **Settings**; everybody else sees nothing.
An operator finds every reason in `GET /api/agent/config`; [AGENT.md](./AGENT.md#turning-it-on) lists the reasons.

## Asking

Type a question and press Enter.
Shift+Enter adds a line, and Ctrl+Enter or Cmd+Enter sends too.
On a touch keyboard Enter adds a line and the button sends.

Every question stays beside its answer, and the next question goes in the same box.
The model has the earlier questions, answers and queries of the conversation, so *"only the ones from Turkey"* works.
With **Can read data** it also has, for an hour, the rows of an earlier result that is small and the first rows of a larger one, and it can read the others again.
It runs a new query to count or filter them.
In a long conversation the older questions are shortened for the model, and the panel then says "Earlier messages were shortened for the model. You still see all."
Where they are not sent, the panel says so: the operator turned that off, or the connection reads another database now.

A question can be up to 4,000 characters long and can carry four attachments of up to 16,000 characters each.
An attachment is a copy taken when you attach it: a later change of the tab changes nothing in the question.
[AGENT.md](./AGENT.md#what-a-person-attaches-to-a-question) has the details.

One question of a conversation is answered at a time.
While the agent works, the button is **Stop** and you can already type the next question.
Stop ends the model's answer at once and keeps what is there.

**Correct this answer** under the last answer puts the cursor in the box, for example for *"only this year"*.

### Asking about what is on the screen

![A query plan that scans the whole table, with Make it faster above it; in the panel the question went with Query 1, and the answer suggests a query that can use the index](../public/screenshots/agent-faster.png)

- The editor's toolbar and its context menu have **Ask about selection**, or **Ask about this query** when nothing is selected.
- On a window under 768 pixels there is no editor toolbar: the context menu stays, and the header at the top has **Ask about this query**.
- A failed query has **Fix with agent**, and a query plan has **Make it faster**.
- The bar of a result has **Ask about this result**, which attaches the query and never the rows.
- The menu of a table or a view has **Ask about this table**, in your engine's own word for it.
- The button above the box attaches the open tab, or the part of it you have selected.

What you attach stands above the box with its place, such as `Query 1, lines 4 to 9`, and you can remove it before you send.
With a selection the model also gets the whole tab, where that is at most 16,000 characters long.
Newer text of the same tab takes the place of the older one.
Text that is too long is not attached, and a message says so.
Where the agent cannot open the connection, none of these controls is there.
A label that begins with "Ask about" sends nothing.
**Fix with agent** and **Make it faster** send at once when the agent is ready for a question.
They only attach when there is something in the box, while a question is on its way or an answer is being written, while a conversation is opening, and when the model's context window is too small.

## What the agent may do

The menu under the box holds the permission, and each question goes with the one that stands there.
Your browser remembers the choice for each connection, also after **New** and after a reload.

| Permission | What it does |
| --- | --- |
| **Can read data** | Runs read-only queries to answer. It cannot change anything. This is the default where the engine allows it. |
| **Only suggests queries** | Reads table and column names from the database. It does not read your rows and does not run the query it writes. |
| **Reads server activity** | Reads what the server reports about itself and runs no query. It is offered where that is the only reading an engine allows. |

![The permission menu open over the box, with Can read data chosen above Only suggests queries](../public/screenshots/agent-permission.png)

With **Only suggests queries** the model is also sent the estimates the database keeps about its tables, where it keeps any, such as how many rows one has.

Where the agent cannot read a database, the menu says so and the agent can still write a query that you run.

## Which schemas a question covers

![The dialog the schemas are chosen in: the database Sales is open with its schemas and their numbers of tables, and erp and ods are ticked](../public/screenshots/agent-schemas.png)

On an engine with schemas, databases or keyspaces, a second button under the box says what your next question is about.
At first it says **All schemas**, in the engine's own word.
The button is there where Studio can tell which tables a query names, because it holds the agent to your choice by that.
On an engine where the agent reads only the schema your connection opens on, it says **Default schemas only**; choose a schema there to ask about another one.

Press it to choose.
The dialog lists what the agent's user can see, with the number of tables in each.
Where a database holds schemas, tick the database for all of it, or open it and tick single schemas.
**Search** finds a name, and offers to look into the databases that are not open yet.
You can choose at most 100.
**All schemas** takes the choice away again.

- From the next question on, the agent is given the tables of what you chose and no others.
  A query that names a table of another schema is not sent, as far as Studio can tell ([how it does](./AGENT.md#a-question-about-chosen-schemas)).
  With **Only suggests queries**, the query it writes can still name one, and a line under it says so.
- If it finds nothing there, the agent is told to say that it looked only in what you chose and that another schema can hold the answer.
- Under each question that was limited stands what it covered, for example **Only erp, ods**.
- Your browser remembers the choice for each connection, and for each database of a connection that reaches a whole server.
  It also counts when you go on with an older conversation about that database.
- A table you attach from a schema you did not choose is named above the box, with a button that adds its schema.
- If a chosen schema is gone, your question stays in the box and **Choose again** opens the dialog.

The choice is not a permission.
What the agent may read at all is decided by the rights of its user in the database.
**Reads server activity** is about the whole server, so the button is not there with it.

## What an answer holds

![The agent's panel with a question, the answer in text, a card with five of the 200 rows it read and the opened line of its steps; the grid beside it holds all 200 rows](../public/screenshots/agent-answer.png)

- **The text** is the model's.
  Studio does not check a number in it against the rows, so look at them where a number matters.
- **The rows** are a card with the first five rows and the columns that fit.
  **Show all rows** opens them in the grid of the bottom panel, read-only, with its charts.
  Cells are masked as in the grid.
- **The query** of the rows is in the card, with **Open in new tab** and **Copy**.
- **The line under the answer** says what was done, for example *"Ran 2 queries on orders and customers, 14 s"*.
  Opened, it lists each step, and **Show** opens the result of a step.
  It also names the model and how much of its context window the last request used.

The rows that are open are those the answer names.
Where it names none, they are those of the last query that returned rows, and otherwise of the last one that ran.

The panel reads the rows of the newest three answers by itself, and those of an answer that ends while you look at it.
For an older answer, **Show** reads them.
The server holds the rows for up to one hour after the answer ended.
After that, **Read the rows again** runs the same read-only query again; the card then says when, because the rows may differ from the answer.

### What the facts mean

A sentence that limits an answer always stands under it and is never folded.

| Sentence | Meaning |
| --- | --- |
| *No query was run for this answer.* | The model answered from the schema, from a query plan, from the conversation or from what it knows. |
| *These rows are from an earlier question. No new query was run.* | The answer opens with rows that a question before it read. Its card shows the query that read them while that question is on the screen. |
| *The query failed, so this answer read no rows.* | The model sent a query and the database refused it. The line under the answer shows the query and the reason. |
| *200 rows is the most the agent reads at once. There may be more.* | The result was as long as one reading may be. |
| *The model read 50 of these 120 rows.* | You can see all of them, and the model wrote its text from a part, mostly the first rows and the last one. |
| *The answer names a result that this conversation does not have.* | A claim cites something that was never read, so do not rely on it. |
| *The answer was cut at the model's limit.* | The text ends where the model had to stop. |
| *Studio could not read ... of this database.* | The model did not know that part of the schema. |
| *This database did not fit into one reading, so the model did not get accounting, audit and 25 more. Choose the schemas you need under the question box.* | The model knew only the part that was read, and the open database is read first. The line under the answer says what is missing, and [a question about fewer schemas](#which-schemas-a-question-covers) gets more of them. |
| *This database did not fit into one reading, so the model did not get its schema. Choose the schemas you need under the question box.* | The database is so large that nothing of its schema could be read, and the model knew no table. [A question about fewer schemas](#which-schemas-a-question-covers) can be read. |

### A query the agent suggests

![A suggested UPDATE in a card headed Changes data. Not run., with Open in new tab and Copy below it](../public/screenshots/agent-changes-data.png)

A suggested query is a card of its own, and the agent has not run it.
Its heading is **Query**, **Changes data. Not run.** or **May change data. Not run.**, as Studio's own check of the engine's language reads it.
A part that says nothing by itself, such as a column name or a condition, is read as it would stand in your query.
That check looks at the kind of statement and not at the functions it calls, so a `SELECT` whose function changes something counts as a read.

Under it stands what was checked.
*"Names were compared with the schema"* covers the names of tables and not of columns, and names that were not found are listed.
*"Studio cannot check this query"* means that nothing was compared.
A database with a check of its own can refuse the query, and its reason is quoted.
None of this says that the query is right or that your login may run it.

**Open in new tab** puts the query into a new editor tab and runs nothing.
It never replaces text you wrote.

### Replacing what you asked about

![A query that failed on a misspelled column, with Fix with agent under the error; the panel holds the corrected query with Replace my query](../public/screenshots/agent-fix.png)

When the answer holds one query, **Replace selection** or **Replace my query** writes it over what you asked about.
It runs nothing, and one Undo brings the old text back.
The button is there only while the tab still holds the text you asked about.
It is not there when you attached two texts of the editor, because nothing says which of them the answer is for.
In an SQL tab it is also not there when the query would not fit: when you selected a part of a quoted text or of a comment, when the answer leaves one of them open, or when a statement beside it would change.
Nor is it there when what you asked about holds more statements, or more `GO` or `/` lines, than the answer, or when your selection holds a whole statement and ends inside the next one.
Where an engine needs no `;` between statements, lines without one count as one statement.

## Conversations

Each connection has its own open conversation, and so has each database of a connection that reaches a whole server.
**New** starts another one; when you open another connection or database, the panel shows the conversation of that one, and the rows of an answer under the editor close.
On a connection that reaches a whole server, the panel names the database beside the connection.
After a reload the same conversation is there, also while an answer is being written.
Your browser remembers which conversation was open, the permission of each connection, the schemas you chose and the text you have not sent, and signing out forgets all of it.

![The list of conversations in the panel, under a box to find one: first those about the open database, each with its first question, its number of questions and its time, then one about another database, with the name of its connection](../public/screenshots/agent-history.png)

**History** lists the conversations about the open database first, then those about **Other databases**, each newest first.
Opening one about another database opens that connection and database too, so the panel and the editor stay on the same one.
While a transaction is open, or while rows you changed in the grid are not applied, the open database stays, and the list says so under the conversation.

Where the database of a conversation cannot be opened, for example because its connection is no longer in this browser, you can only read the conversation, and a line under it says why.
Its rows can still be shown, but its queries cannot be opened in a tab.
Where nothing can be asked on the open database, its conversation is there to read, with the reason.
In two cases it is not: when a connection of the server was changed in this browser, and when the server could not read its own connections, because the panel cannot tell then which database is open.

Each group keeps the 50 newest conversations; older ones are not listed.
The list is yours alone.
The server keeps every question, attachment and answer; nothing in the panel deletes one.

Questions you asked before Studio had this panel open the same way: the claims of a report are the text, and the statement of a plan is a query card.

## When there is no answer

What was read stays under the sentence that says why the answer is missing, and where something can be pressed, one button does it.

| Sentence | What to do |
| --- | --- |
| *The model did not answer in time.* | **Ask again**, or ask for less. |
| *The model used all its steps before it had an answer.* | **Ask again**, or split the question. |
| *This question and its data did not fit the model's context window.* | Ask for fewer rows or columns, or have the model served with a larger window. |
| *... cannot read the database by itself. It can write queries.* | The model cannot call tools. The button changes the permission to **Only suggests queries**. |
| *The model server did not answer.* | **Ask again**. An administrator sees what the server said under **Details**. |
| *The model provider refused Studio's key.* or *No model is set up on this server.* | An administrator finds under **Details** the model and its address, or what is missing in the setup. Anyone else is sent to an administrator. |
| A sentence about the login of the connection | The login has more rights than the agent may use, or lacks one it needs. A provider package's own words are quoted beside it. |

An answer you stopped says that it was stopped and that nothing was changed.

### The model's window

A model needs a context window of at least 16,384 tokens, and the agent is tested from 32,768.
Between the two the panel says so and the agent works.
Under 16,384 nothing can be sent: **How to fix it** says what to change, and **Check again** reads the window again.
Earlier answers stay readable.

When a conversation grows, older messages are sent to the model in a shorter form.
The panel says so, and you still see all of them.

To set up a local or hosted model, see [llms/setup.md](./llms/setup.md); the models measured to work are listed in [llms/README.md](./llms/README.md).

## Limits

- **The agent cannot write.** Every read goes through its audited path under the engine's read-only boundary, and a statement that writes is refused before it reaches the database.
- **That path is the agent's only.** A query you run in the editor does not pass through it and is not in the agent's audit trail.
- **Each query is bounded** in rows and seconds.
  A read over a bound is refused and never cut without a word.
- **Masked values in the rows it reads reach the model as they are.** Masking is for the screen.
  The rows of an answer are masked, and its text is not: the model can write such a value into it.
  Only the values of columns that a connection can send with the schema leave out the columns a masking rule names ([AGENT_DATA_FLOW.md](./AGENT_DATA_FLOW.md#what-a-run-sends)).
- **It reads what your connection's login can read**, and no more.
- **It opens a connection the server can open itself**: a seed connection, or one you keep in Studio's server storage where the operator allows it.
  For any other the panel says why.
- **Stop does not end a query that is already running.** The panel is free at once, and the database goes on with that query until it ends or meets its time limit.
  A model that is still being loaded goes on loading as well.
- **An answer whose server process died is taken up again later**, not at once.
- **Long answers need a patient proxy.** The stream of an answer stays open until it ends; [AGENT.md](./AGENT.md#deployment) names the timeout to raise.
