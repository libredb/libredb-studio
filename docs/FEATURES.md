# Features

What Studio does, by area, one line each.
Which engines a feature reaches is the engine's own declaration: the generated [provider list](DATABASE_PROVIDERS.md) states each engine's facts, and a control an engine does not declare is hidden or named as not offered rather than left to fail.

## Connections

- **Connection dialog:** the engine is found by typing its name or a product it also serves, and every field comes from the engine's declared connection form, with SSL/TLS and an SSH tunnel where the engine declares them.
- **Pick a database:** on an engine that declares it, List reads the server's own databases for the address and login typed so far, and an empty Database field opens what the account can read.
- **Paste a URL:** the Paste URL box fills the form from a connection string in the forms the engine declares.
- **Import:** an engine that declares a connection import (a kubeconfig, for example) fills the form from the pasted text, read on the server by its provider package.
- **Test before saving:** the dialog tests the connection before it is saved.
- **Environments:** a connection is marked production, staging, development, local or other, and the label is shown beside it.
- **Groups, favourites and order:** connections are grouped, starred and reordered in the sidebar.
- **Duplicate:** an editable connection opens as an independent copy in the dialog; a managed connection cannot be duplicated.
- **Seed connections:** an operator provisions connections from a YAML file, by role, with secrets from environment variables or Vault ([guide](SEED_CONNECTIONS.md)).
- **Read-only connections:** a managed connection can refuse every write on an engine that enforces it.

## Query editor

- **Monaco:** the editor of VS Code, served from Studio's own origin, so it works with no internet access ([editor](editor/README.md)).
- **Completion:** keywords, functions, tables and columns from the connected schema, with table aliases resolved; an engine that is not SQL completes from its own declared table.
- **Run target:** Run sends the selection, else the statement under the caret.
- **Multi-tab workspace:** each tab keeps its own connection, text, results and run state; tabs can be renamed.
  What you write before a connection is open goes along to the connection that opens next.
- **Format:** the query is formatted in the engine's language.
- **Confirmations:** a statement that changes or removes data asks before it runs, and on a production connection asks for the connection's name to be typed.
- **Query safety analysis:** with a model configured, the confirmation can ask the model to assess the statement's risk first.
- **Transactions:** begin, commit and roll back from the toolbar on engines that declare transactions.
- **Cancel:** a running statement can be cancelled.
- **Dry run:** while you type, the amount a query will process, on engines whose EXPLAIN is a free dry run.
- **Visual EXPLAIN:** the plan drawn as a tree, against time when it ran and cost when it was only planned.
- **Query history:** every run, searchable by query, connection or tab, filtered by status, exported as CSV or JSON.
- **Saved queries:** a library of named queries, exported and imported as JSON; an entry for an engine this Studio does not serve is left out by name.
- **Command palette:** tables, connections, saved queries and actions in one search box.
- **Shortcuts dialog:** `?` outside the editor lists every shortcut.
- **Keyboard shortcuts:** `Cmd/Ctrl+Enter` to execute the query (editor focused), `Alt+Shift+F` to format the query (editor focused), `Cmd/Ctrl+Shift+X` to open a new query tab (except while renaming a tab or while an object apply is in flight), `Cmd/Ctrl+K` to toggle the command palette.

## Results

- **Data grid:** virtualized, so a large result scrolls smoothly; columns resize and sort, numbers as numbers, text without regard to case and with `item2` before `item10`, and NULL always last.
- **Row bounds and paging:** a read is bounded to a page, and the next page is offered only when the engine can fetch it and one exists.
- **More than a page:** on engines that allow it, a statement that sets its own row limit can bring more than one page in one result.
- **Cell selection and copy:** ranges, rows and columns are selected with mouse or keyboard and copied as text a spreadsheet pastes.
- **Row detail:** a row opens in a side sheet.
- **Column filters:** a text filter per column.
- **Inline editing:** a cell is edited in place where the engine declares the row update it needs.
- **Export:** CSV (comma, semicolon or tab), JSON, Markdown, HTML, SQL INSERT and CREATE TABLE, saved as a file or copied to the clipboard.
- **Numbers in JSON cells:** an integer past 2^53 and a decimal of more digits than a double keeps are shown, copied and exported as the engine wrote them, where the engine's package sends the document's text. The JSON file and a row copied as JSON hold such an integer as a string and such a decimal rounded. So does a result too large to carry those texts: a query's then says so, an agent's does not.
- **Graph view:** nodes and relationships a statement returns are drawn as a graph.
- **Mobile view:** results as cards or a table on a phone.

## Data tools

- **Charts:** bar, line, pie, area, scatter, histogram, stacked bar and stacked area, with grouping by date and SUM, AVG, COUNT, MIN and MAX.
- **Saved charts and dashboard:** a chart is saved, reloaded and shown with the others on a dashboard.
- **Pivot table:** client-side pivoting with COUNT, SUM, AVG, MIN and MAX, and the SQL that computes it.
- **Data profiler:** per-column nulls, distinct values, minimum, maximum and samples, with a written summary when a model is configured.
- **Code generator:** TypeScript interfaces, Zod schemas, Prisma models, Go structs, Python dataclasses and Java classes from a table.
- **Test data generator:** fake rows inferred from column names and types, written as the insert statement the engine's writing row declares.
- **Data import:** a CSV, TSV or JSON file loaded into a table.
- **Create table:** a form that writes the CREATE TABLE statement for the engine.
- **Database documentation:** a searchable data dictionary of the schema, exported as Markdown.

## Schema

- **Object tree:** every container and object the engine declares, filtered by name, with each object's actions in its row menu.
- **Keys panel:** a key browser for engines whose objects are keys or paths, with a menu on each key that opens it, copies its full name and runs the actions the engine declares for its keys.
- **Objects as files:** where the engine offers it, an object or a key is downloaded byte for byte, an image is shown on its page, and a file is uploaded into a folder or over an object that is there.
- **Source tab:** an object's definition opens read-only, and where the engine declares an edit it is applied after a preview.
- **ER diagram:** tables and their foreign keys, laid out automatically, with search, a minimap below a few hundred tables, and PNG or SVG export.
- **Schema diff:** two snapshots, or two connections, compared side by side, with migration DDL where the engine declares it.
  The DDL is a draft to review before it runs: the diff holds no constraint names, so a foreign key is written and dropped as `fk_<table>_<column>` whatever its real name, and a removed table is dropped before any other change.
  In standalone Studio, **Dry Run** tests the migration on the active connection with Current Schema as the source. It requires write access, a known source scope, no open transaction and provider support for transactional DDL. Studio refuses statements that the editor’s SANDBOX identifies as ending the transaction.
  Review the database and schema before confirming. DDL locks can block other sessions. Studio runs each statement or batch in order, stops at the first failure and requests rollback even after success. The report shows each outcome and elapsed time for attempted units.
  Execution has one time limit of 60 seconds or the connection’s shorter statement timeout. A pending database call can outlast that limit and delay rollback. If rollback is unconfirmed, check the database before retrying and use ROLLBACK in the editor if the transaction remains open.
  On PostgreSQL, if a dry run calls `nextval()`, the sequence stays advanced even when rollback of the schema changes is confirmed.
  In standalone Studio, Apply Migration runs it on the active connection, after a confirmation that names the tables it changes and the databases and schemas they are in, as far as the connection says which it opens.
  Where the engine can run its DDL in one transaction a failure rolls all of it back; elsewhere it runs statement by statement and stops at the first failure, and the statements before that one stay applied.
  When a statement succeeds and that transaction is already over, before Studio has sent COMMIT, Studio stops there and says that it does not know whether what it sent was applied.
  The schema is then read again, and the comparison shows what is there.
- **Snapshot timeline:** saved snapshots on a timeline; any two are compared.

## Administration

- **Admin dashboard:** Overview, Operations, Monitoring, Security, Accounts, Audit, Provider packages and Settings tabs, for the admin role only; with OIDC sign-in and server storage a Storage owners tab decides whose the saved work of earlier versions is ([STORAGE.md](STORAGE.md#rows-filed-under-an-earlier-key)); with `LIBREDB_PROVIDER_INSTALL=store` the Provider packages tab installs provider packages from the verified catalog ([PROVIDER_HOST.md](PROVIDER_HOST.md)).
- **Settings:** every setting `.env.example` documents for the server, by group and with a search: its value, or for a secret only that it is set, where the value comes from and how to change it.
  With server storage, an administrator sets up the AI model and MCP and changes the switches of the agent and its model call timeout, the rate limits and the file limits there: a saved value needs no restart, and one set in the environment wins and locks its field.
  Settings that stand in the environment are copied to Studio there, and the page lists the lines of the environment that can go afterwards.
  **History** lists the newest 20 versions of the saved settings with who changed what and when, and goes back to one after showing what that changes; a version never holds a key.
- **Monitoring:** Overview, Performance, Queries, Sessions, Tables, Storage and Pool panels, each drawn where the engine reports it and named where it does not.
- **Trends and thresholds:** live metric charts with healthy, warning and critical colours and a refresh interval from 5 to 60 seconds.
- **Maintenance:** the maintenance operations the engine declares, each confirmed before it runs.
- **Audit:** sign-ins, refusals, maintenance, object edits, schema migrations and agent and MCP operations, exported as CSV or JSON ([governance](GOVERNANCE.md)).
- **Accounts:** local accounts in the server store are created and disabled, and their second factor and passkeys cleared, from the Accounts tab.

## Display masking (preview)

- **Pattern masking:** values under result columns whose names match a pattern (email, phone, card number and more) are masked in the browser.
- **Column names:** a pattern matches the name a result column comes back under, so a column renamed by an alias or computed by an aggregate is not masked.
- **Rules:** an admin adds, edits, enables and disables patterns in the Security tab; the settings are kept like Studio's other settings, in the browser and, with server storage, on the server.
- **Roles:** by default an admin can turn masking off and reveal a masked cell, and a user can do neither; an admin changes what each role may do in the same settings.
- **Reveal:** a revealed cell shows its value for ten seconds.
- **Exports:** files and clipboard copies of the grid carry the masked values while masking is on, and SQL INSERT is not offered then.
- **Answers of the agent:** their rows are masked, and their text is not, also when it is copied.
- **Definitions and files:** an object's Source tab, and an object downloaded as a file, hold what the server stores, unmasked.
- **Not server enforced:** the API still returns full values to a signed-in user.

## AI

![The agent's panel with a question, the answer in text, a card with five of the 200 rows it read and the opened line of its steps; the grid beside it holds all 200 rows](../public/screenshots/agent-answer.png)

- **Models:** Gemini by default, OpenAI, Ollama or any OpenAI-compatible endpoint, set and tested on Admin, Settings without a restart, or set by `LLM_*` variables ([setup](llms/setup.md)).
- **No model configured:** an administrator sees in the place of the database agent what is missing and everybody else sees no agent, the confirmation runs without the risk analysis, and the AI Explain tab and the profiler's summary answer with the setting that is missing.
- **Database agent:** in a panel beside the editor you ask about the connected database in your own words, and ask on in the same conversation ([guide](AGENT_GUIDE.md), [data flow](AGENT_DATA_FLOW.md)).
  The answer is text, with the first rows it read in a card below it; all of them open in the results grid.
  The line under an answer lists the queries that ran, and says when none did.
- **What the agent may do:** under the box you choose whether it reads data with read-only queries or only suggests queries that you run yourself.
  Where the only reading an engine allows is what its server reports about itself, the choice is that one.
  None of them lets it change anything.
- **Which schemas a question covers:** beside it you choose the schemas or databases your questions are about, and your browser remembers them ([how](./AGENT_GUIDE.md#which-schemas-a-question-covers)).
- **Column values for the agent:** a tick in a connection's AI access, off by default, sends the model the values of columns with few different values with the schema, where the engine's provider package declares how to read them.
  A value that repeats can be sent whatever it is, a person's name among them.
  It counts only for a question that may read data, and before the first question the panel says that such values are sent where a question would send them.
  The columns a masking rule names are left out, also while masking is switched off.
  With a masking rule of your own that is a pattern, not a plain column name, no values are sent, and AI access names that rule on a connection you can edit.
- **The agent's queries:** you open a query in a new editor tab, check it and run it.
  One that changes data, or may, says so and was not run.
- **Ask from where you are:** a selection, a failed query, a plan, a result or a table goes to the agent with one press, and its query can replace the text you asked about as one undoable edit.
  What is attached is a copy of the text and, with a selection, of the tab around it, the failed query with its error, the query behind the plan or the result, or the table's name, and never the rows.
  Your text is replaced only when you press the button for it, and nothing runs then.
- **Agent conversations:** the panel goes with the database that is open, and History lists yours and opens an earlier one together with its database.
- **Explain a plan:** an EXPLAIN plan described in plain language.
- **Describe the schema:** AI Describe in the database documentation asks the model for a written account of the schema, and the Markdown export includes it.
- **Unfinished setup:** with `LLM_PROVIDER` set and the key it needs missing, the risk analysis shows that configuration error instead of being left out as it is with no model configured.

## Sign-in and access

- **Local accounts:** email and password, with an optional second factor ([MFA](MFA.md)) and passkeys ([passkeys](PASSKEYS.md)).
- **Single sign-on:** OpenID Connect with PKCE and role mapping from a claim ([OIDC](OIDC.md)), or the OpenShift OAuth server ([OpenShift](OPENSHIFT.md)).
- **Launch sign-in:** a hosting platform signs a user in with a short-lived signed link ([launch](LAUNCH.md)).
- **Roles:** admin and user; the admin role reaches the dashboard, maintenance and connection management.
- **MCP server:** an AI client of your own reads Studio's connections through MCP, off by default, set up on Admin, Settings without a restart where Studio stores its data on the server, or by `LIBREDB_MCP_*` variables, with tokens each person makes on the MCP page of their own settings ([MCP](MCP.md)).

## Running Studio

- **Install channels:** container image, Helm chart, operator, npx, Homebrew, deb and rpm, Snap, Windows packages and a desktop app ([distribution](DISTRIBUTION.md)).
- **Storage:** connections and settings in the browser, or in SQLite, LibreDB or PostgreSQL on the server ([storage](STORAGE.md)).
- **Embedding:** the `@libredb/studio` npm package renders the editor inside your own application ([embedding](EMBEDDING.md)).
- **Themes:** light and dark ([theming](ui/theming.md)).
