# Generated migration SQL

`generateMigrationSQL` in `src/lib/schema-diff/migration-generator.ts` converts a schema diff into
reviewable SQL. Its dialect coverage is pinned by the exhaustive tables in
`tests/unit/schema-diff/migration-generator.test.ts` and `migration-dialects.test.ts`.
Per-engine DDL is read from the connection's served catalog entry through `migrationDdlOf` in `src/lib/db/migration-ddl/`, composed from the migration DDL the engine's provider package declares in its manifest.
An engine names Studio's shared migration DDL functions (`src/lib/db/migration-ddl/shared.ts`) for each slot: its transaction wrapper, its `CREATE TABLE` form and its column, key and index statements.
It may instead decline a change, which is then written as a comment that says why, or state the data its column definition and column change are written from (`src/lib/db/migration-ddl/column-statements.ts`).
A package may also name a function of its own at the column and drop slots; such an engine's migration is written on Studio's server, never in the browser.
Its names are quoted with its declared identifier quoting.
An engine whose manifest states no migration DDL, or refuses table DDL, gets a comment saying so instead of table DDL.
With no connection open, the generator writes the shared standard statements under the header `-- Dialect: none (no connection open)`.
What each engine writes or declines is its package's declaration, and its package's own document explains it.
A generated migration is not an idempotent script.

The migration view draws a safety summary above the SQL once the migration is final. It splits the
text under the engine's own grammar and asks `statementVerdict` about each executable statement:
the summary reports how many statements the migration holds and how many would not run
without confirmation, the tables the diff creates, alters and drops, and one warning for each dropped table,
dropped column and column type change. The table and column names come from the diff, not from
reading the SQL again, and every type change is reported because Studio has no engine-neutral rule
for which conversions are safe. A change the engine's migration declines in a comment is in the diff,
so it is warned about too. An engine whose statements Studio cannot analyse shows that the
analysis is unavailable rather than a clean result; a pending or refused migration shows no
summary.

Removed foreign keys and indexes precede column changes, so an indexed column can be removed
and an index name can be reused in the same table diff. Changes to an existing index's columns,
column order or uniqueness replace its old definition; a uniqueness change can fail if existing
data violates the new constraint. Identifier quoting escapes delimiters;
line breaks in informational comments are flattened so metadata cannot start a SQL statement.

A created table's primary key is written inside its `CREATE TABLE`, which builds the key's index
with it, so the unique index over exactly the key's columns that the database reports in the index list
is not created again (#1395). Every other index of the table is still created. An existing table's
added indexes are all emitted, because the generator writes no key for one.

Objects are compared by their path below the two readings' roots: the container prefix every object of a
reading shares, with both sides dropping the same, smaller number of leading segments. So two schemas'
`t1` are two objects, and two connections rooted in different databases or schemas compare table by
table. A snapshot taken before objects carried paths is compared by name, as it always was. Every
table is named by its full path (`"b2a"."t1"`, `` `app`.`t1` ``), an added table under the source's
root, and an index dropped without `ON <table>` is named in its table's container. An empty source has
no root, so its added tables keep only their path below the target's root, which the session running the
migration resolves, and never name the target's own database or schema. A view, a
materialized view or any other object that is not a table is named in a `-- Skipped` comment rather
than altered, created or dropped (SF-047).

New tables are created in the order their foreign keys need, the table a key references first.
Tables on one cycle of foreign keys are created together, after every table they reference outside the cycle and in the reading's order among themselves, and a key into one of them created later is added after all of them exist.
A key between tables that are not on one cycle never waits.
An engine that declares a foreign key only inside `CREATE TABLE` keeps that key in its table, and a `--` line before the statement says it references a table created later, which an engine that resolves a reference when the table is created refuses.
A foreign key names the table it references by that table's path (`"sales"."customers"`), leaving out the containers the two tables share above the innermost one.
Where the provider package gives the referenced table's path, that path names the table, and a table the target reading does not hold, such as an extension's table the listing leaves out, is still written by its path.
Without a path, the referenced table is the one the reading's spelling resolves to in the target reading: the one table that answers to the spelling, or, where several do, the one in the referencing table's own container, which is Studio's rule and not the engine's search path.
A spelling no table answers to, or several with none of them in that container, is written as the reading spelled it.
Two readings' foreign keys are compared by the table they reference, so a key spelled `customers` in a snapshot and `public.customers` in a reading is one key when both name the same table.
A key into a table neither reading holds is compared by its path where both keys carry one and by its spelling where neither does.
A key without a path is the same key as one with a path on the same column and referenced column where it is spelled as the path's last segment and exactly one key on each side answers to the other.

Review each migration against its target: a diff does not carry original foreign-key constraint
names, the order in which removed tables can be dropped, or a general type-conversion strategy.
Default expressions remain SQL expressions supplied by the diff; they are not parameter values.
