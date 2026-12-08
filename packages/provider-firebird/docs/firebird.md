# Firebird provider package

`@libredb/provider-firebird` serves Firebird SQL through the node-firebird driver over Firebird's wire protocol, written against `@libredb/provider-sdk` alone.
The manifest, `libredb-provider.json`, is the source of every fact it states; this page says what the manifest cannot.

## Versions

The package was measured on Firebird 5.0.4, the official image `firebirdsql/firebird:5.0.4`.
Its catalog reads use columns Firebird has from version 3 on.

## Connection

The fields are the host, the port (3050 by default), the database, the user, the password, the role and the character set.
The database is the path of the database on the server, or an alias the server's `databases.conf` names; the server opens it on its own host.
The character set is `UTF8` where it is left empty, and otherwise one the driver reads, in any letter case; any other is refused by name.
The package signs in with the SRP-256 authentication plugin, never the legacy one, which sends a weak hash of the password.
An SSH tunnel may reach the server.

Studio offers no TLS mode for Firebird.
The driver encrypts the session with Arc4 (RC4), a cipher considered weak, so the server's `WireCryptPlugin` must offer Arc4: a server that offers only other plugins cannot be reached.
A deployment that needs stronger confidentiality reaches Firebird over a network it trusts or through an SSH tunnel.

## Statements

A statement is prepared and run as written, never rewritten, with its parameters bound by position.
A page is read from the statement's cursor, skipping its offset, so paging works on every statement that opens a cursor.
Three statements are refused after the prepare and before the server runs them:

- a result with a DECFLOAT column, which the driver cannot decode; the refusal names the column and the CAST that reads it as text;
- a non-null value bound to a `TIMESTAMP WITH TIME ZONE` or `TIME WITH TIME ZONE` parameter, which the driver would send as the client's wall time labelled UTC; write a literal with its zone instead;
- `COMMIT`, `ROLLBACK` and `SET TRANSACTION`, which would end the transaction Studio holds for the statement; use the editor's transaction controls.

A running statement can be cancelled.

Values are read exactly: an exact numeric as its decimal text, a zoneless date, time or timestamp as its wall time as text.
The driver drops the fourth fractional digit of a zoneless time or timestamp, and reads a wall time inside a daylight saving gap of the time zone Studio's server runs in as the hour after it.
A `TIME WITH TIME ZONE` is answered as its UTC time with `+00:00` written.

## Objects

Firebird has no container level: every object is addressed by its name.
The tree lists tables, views, procedures, functions, triggers and sequences.
A trigger sits under the table it fires on; a database or DDL trigger stands alone.
System objects and the routines of a Firebird package are not listed.

The Source tab shows what Firebird stores: a view's query, or a routine's or trigger's body, never a whole `CREATE` statement.
A table and a sequence have no source.

## Monitoring and maintenance

The panels are the overview, performance (the cache hit ratio since the database was opened) and active sessions.
Firebird publishes no server start time and no connection ceiling, so the overview shows uptime as N/A and the ceiling as 0.
A user who neither owns the database nor holds `MON_ANY_ATTACHMENT` sees only their own attachments.
Slow queries, table statistics, index statistics and storage are not offered.

Maintenance offers Set Index Statistics on a table, which recomputes the selectivity of each of its active indexes, and End Attachment, which deletes the attachment's row from `MON$ATTACHMENTS`.
End Attachment never ends the attachment it runs on or one of the engine's own workers.

## Agent mode and MCP

Agent mode executes no statement on Firebird, and MCP runs no statement on it; an operator's seed connection may still be exposed to MCP for its schema.
A read-only transaction does not stop a statement from advancing a sequence: on Firebird 5.0.4, `GEN_ID` and `NEXT VALUE FOR` advanced one inside it, and another attachment saw the new value.
That would be a write a read-only run cannot undo, so Studio grants neither path.

## Live checks

The package's tests run against a stand-in of the driver.
The checks against a real server are under `tests/live/`, each with its run instructions in its docblock.
They ran against that image started with `FIREBIRD_USER`, `FIREBIRD_PASSWORD`, `FIREBIRD_DATABASE=libredb.fdb` and `FIREBIRD_DATABASE_DEFAULT_CHARSET=UTF8`, and with the package's `tests/fixtures/docker/firebird-init/` mounted at `/docker-entrypoint-initdb.d`, which the image runs once as that user on a new database.
No password is committed: choose one, since the image refuses to start with `FIREBIRD_USER` set and `FIREBIRD_PASSWORD` empty.
