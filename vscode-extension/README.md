# LibreDB Studio for VS Code

LibreDB Studio for VS Code browses and queries databases, search engines, message brokers, object stores and industrial devices from the editor.
It needs no account and no login.
It requires VS Code 1.123 or later.

![The Connections view with PostgreSQL, MySQL, SQL Server and MongoDB connections, and a MongoDB find with its rows in LibreDB Results, in a dark theme](https://raw.githubusercontent.com/libredb/libredb-studio/main/vscode-extension/media/screenshots/connections-and-results-dark.png)

![The same window in a light theme](https://raw.githubusercontent.com/libredb/libredb-studio/main/vscode-extension/media/screenshots/connections-and-results-light.png)

![Add Connection asking for the database engine](https://raw.githubusercontent.com/libredb/libredb-studio/main/vscode-extension/media/screenshots/add-connection.png)

## What is new in 0.6

- Oracle and Firebird join **Add Connection**.
- Running a statement that changes or removes data asks first, as the web editor does.
- A connection may carry `"environment": "production"`, which asks you to type its name before such a statement runs.
- The engines ship as LibreDB Studio's provider packages inside the extension, so the download grows from 3.8 MB to 7.4 MB.
- Saved connections and stored secrets are read as they are, with nothing to enter again.
- OPC UA keeps its client certificate, its key and its trusted server certificates in VS Code's storage for the extension, which an update keeps.
  At the first start after this update they are copied from the previous version's folder, so a server that trusted the old client certificate still trusts it.
  Setting `LIBREDB_OPCUA_PKI_ROOT` still places them elsewhere.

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
A SQLite database opens only in a trusted workspace, and its file is named by an absolute path.
A connection may carry `"environment"` with one of `production`, `staging`, `development`, `local` or `other`; on `production`, every statement that needs a confirmation also asks you to type the connection's name.

## Settings

- `libredb.connections`: the saved connections, written by **Add Connection** and **Remove Connection**.
- `libredb.query.rowLimit`: the number of rows each page of results holds, 500 by default, from 1 to 10000.

## Not in this version

- Editing a saved connection: when a sign-in fails, LibreDB offers Enter Credentials instead.
- Exporting results.
- Editor bindings that survive a window reload: after a reload, **Change Connection** binds the editor again.
- SSL client certificates, a custom certificate authority and SSH tunnels.

## How it works

The extension runs LibreDB Studio's database providers in a child process of VS Code and shows results in Studio's own grid.
https://github.com/libredb/libredb-studio/blob/main/vscode-extension/ARCHITECTURE.md describes the architecture, and which parts are the extension's own and which come from Studio.

## Feedback

Report a problem or ask for a feature at https://github.com/libredb/libredb-studio/issues.
