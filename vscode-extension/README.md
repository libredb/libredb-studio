# LibreDB Studio for VS Code

LibreDB Studio for VS Code browses and queries databases, search engines, message brokers, object stores and industrial devices from the editor.
It needs no account and no login.
It requires VS Code 1.123 or later.

![The Connections view with PostgreSQL, MySQL, SQL Server and MongoDB connections, and a MongoDB find with its rows in LibreDB Results, in a dark theme](https://raw.githubusercontent.com/libredb/libredb-studio/main/vscode-extension/media/screenshots/connections-and-results-dark.png)

![The same window in a light theme](https://raw.githubusercontent.com/libredb/libredb-studio/main/vscode-extension/media/screenshots/connections-and-results-light.png)

![Add Connection asking for the database engine](https://raw.githubusercontent.com/libredb/libredb-studio/main/vscode-extension/media/screenshots/add-connection.png)

## What is new in 0.8

- **Add Connection** offers many more engines: cloud databases and warehouses such as Amazon Redshift, Amazon DynamoDB, Databricks and Google Cloud Spanner, search engines such as Apache Solr and Meilisearch, time series and log stores such as QuestDB and Grafana Loki, messaging such as NATS and Apache Pulsar, and others, from SAP HANA and Azure Storage to LDAP and Microsoft Access files.
  Studio's provider list names them all: https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md
- A MySQL or SQL Server connection may leave the database empty, as a PostgreSQL one may.
- A Prometheus connection takes a tenant and a path prefix, as Grafana Mimir and Cortex use.
- An S3 connection can allow writes, such as copying or deleting an object, and links that share one object.
  Both are off unless you allow them in **Add Connection**, and each write asks first.
- `SELECT ... INTO` now copies every row.
  In 0.6 the copy stopped one row after the page size, 501 rows by default, so check a table you made that way.
- The results show the numbers inside a PostgreSQL JSON value with every digit, sort text without regard to case and `item2` before `item10`, and keep the cursor in its place while you type a column filter.
- The download grows from 7.4 MB to 11.4 MB, since the new engines ship inside the extension.
- Saved connections and stored secrets are kept, with nothing to enter again.
  Two kinds of connection may need a change in their entry in the `libredb.connections` setting.
  A SQL Server that offers no encryption is refused now: set `"ssl": { "mode": "disable" }` to connect without TLS.
  An Oracle connection that names neither a database nor a service now asks for a container where `ORCL` is the root of a container database: write `"database": "ORCL"` in place of the empty `"database": ""` to keep it as it was.

## Engines

The extension serves the external engines of LibreDB Studio's bundled provider packages, less a few engines it holds back because each one's package needs a native addon the extension does not carry.
The engine list of **Add Connection** names exactly the engines it serves.
Studio's provider list names every engine: https://github.com/libredb/libredb-studio/blob/main/docs/DATABASE_PROVIDERS.md

## Getting started

1. Select the LibreDB icon in the Activity Bar.
2. In the empty **Connections** view, select **Add Connection**.
3. Choose the database engine, then paste a connection string or enter the connection details one at a time (the gear button titled SSL and optional fields opens a review of every field), test the connection and give it a name.
4. Expand the connection to its objects, such as databases, schemas and tables, and a table to its columns.
5. Select **Select Rows** on a table or a view, or **New Query** on a connection, and run the editor's statement with **Run Query** in the editor title.
6. The results open in the **LibreDB Results** view in the Panel, with the row count and the time the statement took.

## Results

When a statement returns more rows than one page holds, the grid offers to load more, which reads the next page of the same statement.
Copying a cell, a range of cells or a row puts it on the system clipboard.
Masking is off by default, and the grid's masking switch turns it on.
Rows live only in the window's memory, so reloading the window empties the view.

## Running and cancelling

**Run Query** sends the selected text, or the statement at the cursor when nothing is selected.
A statement asks for confirmation first wherever the web editor asks: one that updates, deletes or merges rows, drops, truncates or alters an object, or changes permissions, each non-SQL engine's own destructive commands, and text the editor cannot read safely.
A plain INSERT or CREATE runs without asking, as it does in the web editor, while a form that replaces or upserts asks.
The question is a modal dialog that shows the statement, then, where a value must be typed, one input box: the connection's name on a production connection, or the value the statement's own confirmation names.
The web editor's AI risk analysis is not offered.
**Select Rows** and Load More ask too where the statement needs a confirmation, and every run asks again: nothing is remembered.
The LibreDB backend checks the confirmation itself, so a statement that needs one never runs without it.
**Cancel Query** stops a running statement on an engine that can cancel one.

## Keyboard shortcut

LibreDB binds no key to **Run Query**.
To add one, put an entry like this in your `keybindings.json`:

```json
{ "key": "ctrl+alt+r", "command": "libredb.runQuery", "when": "editorTextFocus && resource in libredb.boundDocuments" }
```

The key is your choice; VS Code already binds every Enter chord in the editor, so pick another.

## Connections and secrets

Connections live in the `libredb.connections` user setting, without passwords or connection strings.
Those stay in VS Code's secret storage on each machine.
A workspace's `.vscode/settings.json` never adds a connection.
In Restricted Mode, every connection opens with external file access denied.
A database that is a file on this machine, such as a SQLite or a Microsoft Access one, opens only in a trusted workspace, and its file is named by an absolute path.
A connection may carry `"environment"` with one of `production`, `staging`, `development`, `local` or `other`; on `production`, every statement that needs a confirmation also asks you to type the connection's name.

## Settings

- `libredb.connections`: the saved connections, written by **Add Connection** and **Remove Connection**.
- `libredb.query.rowLimit`: the number of rows each page of results holds, 500 by default, from 1 to 10000.

## Not in this version

- Editing a saved connection: when a sign-in fails, LibreDB offers Enter Credentials instead.
- Exporting results.
- Editor bindings that survive a window reload: after a reload, **Change Connection** binds the editor again.
- SSL client certificates, a custom certificate authority and SSH tunnels.
- The web editor's choice to send a password or a key without TLS to a server on another machine: many engines refuse such a connection until it has an SSL mode.

## How it works

The extension runs LibreDB Studio's database providers in a child process of VS Code and shows results in Studio's own grid.
https://github.com/libredb/libredb-studio/blob/main/vscode-extension/ARCHITECTURE.md describes the architecture, and which parts are the extension's own and which come from Studio.

## Feedback

Report a problem or ask for a feature at https://github.com/libredb/libredb-studio/issues.
