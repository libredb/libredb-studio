import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseGrantRegister, type RegisterGrants } from "@/lib/grant-register";
import { redactUriCredentials } from "@/lib/audit";
import { grammarSha256 } from "@/lib/db/grammar-digest";
import {
  type EngineRecord,
  forgetServerCatalog,
  installServerCatalog,
  type ServerCatalog,
} from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import {
  maskCredentials,
  maskRecordCredentials,
  redactRecordStatement,
  redactStatement,
} from "@/lib/query-events/redact";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { plantedEngineId } from "../../../helpers/generator-engine";
import { refusalOf, refusalThrownBy } from "../../../helpers/outside-the-union";
import {
  admittedFor,
  admittedManifest,
  generatedDigest,
  packageRow,
  withEngineRecord,
} from "../../../helpers/package-catalog";
import type { GrantChange } from "../../../helpers/grant-change";
import { servingCommittedPackages, withCatalogInPlaceOf } from "../../../helpers/committed-package-catalog";
import { commandRedactionRecord, echoing, type PlantedRedactionRow } from "../../../helpers/planted-redaction-readers";
import { counting } from "../../../helpers/planted-request-readers";
import { withBatchScript, withHashComment, withProceduralScript } from "../../../helpers/planted-sql-grammar";

/**
 * What a query event keeps of a statement (docs/GOVERNANCE.md#query-events): `redacted` capture stores
 * `redactStatement()`, and `full` capture stores the statement through `maskCredentials()`.
 *
 * The vectors in `tests/fixtures/governance/redaction-vectors.json` are the contract for `redacted`: each pins an
 * input, its engine, the stored statement and its fingerprint, and the expected statements were written by hand
 * rather than captured from this implementation.
 */

interface RedactionVector {
  readonly name: string;
  readonly engine: string;
  readonly form: string;
  readonly input: string;
  readonly statement: string;
  readonly statement_fingerprint: string;
}

const VECTORS: readonly RedactionVector[] = (
  JSON.parse(
    readFileSync(path.join(import.meta.dir, "../../../fixtures/governance/redaction-vectors.json"), "utf8"),
  ) as { vectors: RedactionVector[] }
).vectors;

/**
 * Every literal and comment form docs/GOVERNANCE.md#query-events masks, each of which the vectors exercise on every SQL
 * engine of v1.
 */
const LITERAL_FORMS = [
  "single-quoted",
  "e-string",
  "n-string",
  "dollar-quoted",
  "q-quoted",
  "number",
  "line-comment",
  "block-comment",
  "hash-comment",
];
const SQL_ENGINES: readonly string[] = ["postgres"];

/**
 * The catalog serving PostgreSQL from its provider package's committed manifest, as boot admits it since its move
 * (#3177), installed for every case: its grammar and its granted redaction are the record's. LibreDB's package is served
 * beside it (#3182), the control engine whose grant keeps none of its text.
 */
const servingPostgres = () => servingCommittedPackages("provider-postgres", "provider-libredb");
beforeAll(() => installServerCatalog(servingPostgres()));
afterAll(forgetServerCatalog);

/** {@link servingPostgres} with PostgreSQL's grants changed by `changes`, and its grammar replaced where one is given. */
function craftedPostgres(changes: GrantChange, grammar?: EngineRecord["statementGrammar"]) {
  return withEngineRecord(servingPostgres(), "postgres", (engine) => ({
    ...engine,
    grants: Object.freeze({ ...engine.grants, ...changes }),
    ...(grammar === undefined ? {} : { statementGrammar: grammar }),
  }));
}

/** Runs `read` with `catalog` installed in place of this file's PostgreSQL catalog, which is installed again after. */
const inPlaceOfFileCatalog = <T>(catalog: ServerCatalog, read: () => T | Promise<T>): Promise<T> =>
  withCatalogInPlaceOf(servingPostgres, catalog, read);

/**
 * The record of a planted SQL package engine whose grammar runs a script in batches and quotes a name in brackets, and
 * whose register row grants the SQL redaction that keeps a bracketed name: the grammar and redaction SQL Server's
 * package states, which no engine Studio bundles states since it moved into its provider package.
 */
function bracketBatchRecord(): EngineRecord {
  const id = plantedEngineId();
  const redaction: RegisterGrants["redaction"] = { kind: "sql", nameQuote: "[" };
  const manifest = admittedManifest(id, (engine) => {
    withBatchScript(engine.sqlText.grammar as Record<string, unknown>);
    (engine.sqlText as Record<string, unknown>).redaction = redaction;
  });
  const pkg = admittedFor(`acme-sql-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
  });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the planted engine states no SQL text");
  const row = packageRow(pkg, id, { grammarSha256: grammarSha256(sqlText.grammar), redaction });
  const record = composeServerCatalog([pkg], [], parseGrantRegister([row], [])).engines.get(id);
  if (record === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return record;
}

/**
 * The record of a planted SQL package engine whose grammar reads `#` as a line comment and ends a block comment at its
 * first closer, and whose register row grants the SQL redaction that keeps a backticked name: the grammar and redaction
 * MySQL's package states, which no engine Studio bundles states since it moved into its provider package.
 */
function hashCommentRecord(): EngineRecord {
  const id = plantedEngineId();
  const redaction: RegisterGrants["redaction"] = { kind: "sql", nameQuote: "`" };
  const manifest = admittedManifest(id, (engine) => {
    withHashComment(engine.sqlText.grammar as Record<string, unknown>);
    (engine.sqlText as Record<string, unknown>).redaction = redaction;
  });
  const pkg = admittedFor(`acme-sql-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
  });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the planted engine states no SQL text");
  const row = packageRow(pkg, id, { grammarSha256: grammarSha256(sqlText.grammar), redaction });
  const record = composeServerCatalog([pkg], [], parseGrantRegister([row], [])).engines.get(id);
  if (record === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return record;
}

/**
 * The record of a planted SQL package engine whose grammar runs a procedural script, reads `q'[...]'` as a literal and
 * `#` as code, and whose register row grants the SQL redaction that keeps a double-quoted name: the grammar and
 * redaction Oracle's package states, which no engine Studio bundles states since it moved into its provider package.
 */
function proceduralRecord(): EngineRecord {
  const id = plantedEngineId();
  const redaction: RegisterGrants["redaction"] = { kind: "sql", nameQuote: '"' };
  const manifest = admittedManifest(id, (engine) => {
    withProceduralScript(engine.sqlText.grammar as Record<string, unknown>);
    (engine.sqlText as Record<string, unknown>).redaction = redaction;
  });
  const pkg = admittedFor(`acme-sql-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
  });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the planted engine states no SQL text");
  const row = packageRow(pkg, id, { grammarSha256: grammarSha256(sqlText.grammar), redaction });
  const record = composeServerCatalog([pkg], [], parseGrantRegister([row], [])).engines.get(id);
  if (record === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return record;
}

/**
 * The record of a planted SQL package engine whose grammar reads `//` as a line comment, as the server composes it: its
 * manifest requests `redaction`, and its register row reviews that grammar and grants the same redaction.
 */
function slashCommentRecord(redaction: RegisterGrants["redaction"] = { kind: "none" }): EngineRecord {
  const id = plantedEngineId();
  const manifest = admittedManifest(id, (engine) => {
    (engine.sqlText.grammar as Record<string, unknown>).doubleSlashComment = true;
    (engine.sqlText as Record<string, unknown>).redaction = redaction;
  });
  const pkg = admittedFor(`acme-sql-${randomUUID()}`, manifest, {
    version: `1.0.0-m${randomUUID().replaceAll("-", "")}`,
    digest: generatedDigest(),
  });
  const sqlText = manifest.engines[0]?.sqlText;
  if (sqlText === null || sqlText === undefined) throw new Error("the planted engine states no SQL text");
  const row = packageRow(pkg, id, { grammarSha256: grammarSha256(sqlText.grammar), redaction });
  const record = composeServerCatalog([pkg], [], parseGrantRegister([row], [])).engines.get(id);
  if (record === undefined) throw new Error(`the planted catalog serves no ${id}`);
  return record;
}

/** The cheapest of three runs, in milliseconds, so a scheduler stall on a loaded runner is not read as a regression. */
function cheapestOfThree(probe: () => void): number {
  let elapsed = Infinity;
  for (let attempt = 0; attempt < 3; attempt++) {
    const started = performance.now();
    probe();
    elapsed = Math.min(elapsed, performance.now() - started);
  }
  return elapsed;
}

describe("control 3.24: redactStatement", () => {
  test("every redaction vector produces its redacted text and fingerprint", () => {
    const produced = VECTORS.map((vector) => ({ name: vector.name, ...redactStatement(vector.input, vector.engine) }));
    const pinned = VECTORS.map((vector) => ({
      name: vector.name,
      statement: vector.statement,
      statement_fingerprint: vector.statement_fingerprint,
    }));
    expect(produced).toEqual(pinned);
  });

  test("each pinned fingerprint is the lowercase hex SHA-256 of its statement", () => {
    for (const vector of VECTORS) {
      expect(vector.statement_fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(vector.statement_fingerprint).toBe(createHash("sha256").update(vector.statement, "utf8").digest("hex"));
    }
  });

  test.each([
    [
      "SELECT * FROM [dbo].[Users] WHERE [Name] = 'Ann' AND \"Status\" = 'active'",
      "SELECT * FROM [dbo].[Users] WHERE [Name] = ? AND ? = ?",
    ],
    ["/* outer /* inner */ still comment */ SELECT 1", "? SELECT ?"],
    [
      "SELECT * INTO #recent FROM Orders; DROP TABLE ##shared",
      "SELECT * INTO #recent FROM Orders; DROP TABLE ##shared",
    ],
    [
      "CREATE LOGIN ann WITH PASSWORD = N'S3cret!' MUST_CHANGE, CHECK_POLICY = ON; DECLARE @n INT = 10",
      "CREATE LOGIN ann WITH PASSWORD = ? MUST_CHANGE, CHECK_POLICY = ON; DECLARE @n INT = ?",
    ],
  ])(
    "a bracket-quoting batch grammar keeps a bracketed name and a # name, and nested comments are one run: %s",
    (input, statement) => {
      // SQL Server's vectors, which left the fixture with its move into its provider package.
      expect(redactRecordStatement(input, bracketBatchRecord()).statement).toBe(statement);
    },
  );

  test.each([
    [
      "SELECT * FROM users WHERE name = 'O''Brien' AND city = \"Berlin\"",
      "SELECT * FROM users WHERE name = ? AND city = ?",
    ],
    ["SELECT * FROM users WHERE name = 'O\\'Brien' AND pin = '1234'", "SELECT * FROM users WHERE name = ?"],
    ["SELECT E'abc' AS v", "SELECT ? AS v"],
    ["SELECT N'Zoë', _utf8mb4'Köln', X'4D7953514C', b'1010'", "SELECT ?, ?, ?, ?"],
    ["SELECT $$secret$$ AS v", "SELECT ? AS v"],
    ["SELECT q'[secret]' AS v", "SELECT q? AS v"],
    [
      "UPDATE accounts SET balance = balance - 250.75 WHERE id = 17 LIMIT 1",
      "UPDATE accounts SET balance = balance - ? WHERE id = ? LIMIT ?",
    ],
    ["DELETE FROM sessions -- expired for ann@example.com\nWHERE id = 3", "DELETE FROM sessions ? WHERE id = ?"],
    ["SELECT /* a /* b */ id, /*!40101 SQL_NO_CACHE */ name FROM t", "SELECT ? id, ? name FROM t"],
    ["SELECT id FROM users # owner: ann@example.com\nWHERE id = 1", "SELECT id FROM users ? WHERE id = ?"],
    [
      "SELECT `order`, `user id` FROM `my db`.`orders` WHERE `status` = 'paid'",
      "SELECT `order`, `user id` FROM `my db`.`orders` WHERE `status` = ?",
    ],
    [
      "CREATE USER 'ann'@'%' IDENTIFIED WITH caching_sha2_password BY 'S3cret!' REQUIRE SSL",
      "CREATE USER ?@? IDENTIFIED WITH caching_sha2_password BY ? REQUIRE SSL",
    ],
  ])("a `#` comment grammar keeping backticked names reads %s as %s", (input, statement) => {
    // MySQL's vectors, which left the fixture with its move into its provider package.
    expect(redactRecordStatement(input, hashCommentRecord()).statement).toBe(statement);
  });

  test.each([
    [
      "SELECT ename FROM emp WHERE job = 'CLERK' AND \"Dept Name\" = 'it''s'",
      'SELECT ename FROM emp WHERE job = ? AND "Dept Name" = ?',
    ],
    ["SELECT E'x' FROM dual", "SELECT ? FROM dual"],
    ["SELECT N'Zoë' FROM dual", "SELECT ? FROM dual"],
    ["SELECT $$x$$ FROM dual", "SELECT ? FROM dual"],
    ["SELECT q'[it's]', Q'{a}b}', nq'!x!' FROM dual", "SELECT ?, ?, ? FROM dual"],
    ["SELECT 1.5e3, 42, .5, 7D FROM dual", "SELECT ?, ?, ?, ? FROM dual"],
    ["SELECT 1 FROM dual -- ann's row", "SELECT ? FROM dual ?"],
    ["SELECT /*+ INDEX(e emp_idx) */ * FROM emp e", "SELECT ? * FROM emp e"],
    ['SELECT emp#, "SAL#" FROM emp', 'SELECT emp#, "SAL#" FROM emp'],
    [
      "ALTER USER scott IDENTIFIED BY tiger REPLACE lion ACCOUNT UNLOCK",
      "ALTER USER scott IDENTIFIED BY ? REPLACE ? ACCOUNT UNLOCK",
    ],
    [
      "BEGIN UPDATE emp SET sal = 5000 WHERE empno = :id AND ename = 'KING'; END;",
      "BEGIN UPDATE emp SET sal = ? WHERE empno = :id AND ename = ?; END;",
    ],
  ])(
    "a procedural grammar that reads alternate quoting masks every literal and keeps its names: %s",
    (input, statement) => {
      // Oracle's vectors, which left the fixture with its move into its provider package.
      expect(redactRecordStatement(input, proceduralRecord()).statement).toBe(statement);
    },
  );

  test("the vectors hold every literal form for postgres", () => {
    for (const engine of SQL_ENGINES) {
      const forms = new Set(VECTORS.filter((vector) => vector.engine === engine).map((vector) => vector.form));
      expect(LITERAL_FORMS.filter((form) => !forms.has(form))).toEqual([]);
    }
  });

  // Server side the statement is redacted only after `resolveServedConnection` admitted the
  // type, so an engine id Studio does not know never reaches here from a request; a caller that hands one anyway is
  // refused by name (FND-1).
  test("an engine id Studio does not know is refused by name, and the refusal repeats none of the statement", () => {
    const literal = crypto.randomUUID();
    const refusal = refusalThrownBy(() => redactStatement(`SELECT '${literal}'`, "constructor"));
    expect(refusal).toEqual(refusalOf("constructor"));
    expect(JSON.stringify(refusal)).not.toContain(literal);
  });

  // The query event builder keeps no text of an engine whose grammar no register row reviewed and never hands it here,
  // so a caller that does is a host defect, refused by name rather than read at a default.
  test("redactStatement and maskCredentials refuse, as a host defect naming the engine, an engine whose grammar no register row reviewed", async () => {
    const literal = crypto.randomUUID();
    const text = `SELECT '${literal}'`;
    const refusal =
      'The engine "postgres" holds no register row\'s review of its grammar, so the query event log keeps none of its text, and a caller handed its text to the redactor: a host defect.';
    await inPlaceOfFileCatalog(craftedPostgres({ reviewedGrammar: false, reviewedStatementGrammar: null }), () => {
      expect(() => redactStatement(text, "postgres")).toThrow(refusal);
      expect(() => maskCredentials(text, "postgres")).toThrow(refusal);
      // The control: an engine whose grammar its row reviewed is read, not refused; LibreDB's grant keeps none of its
      // text, so the statement is answered as one mark.
      expect(redactStatement(text, "libredb").statement).toBe("?");
    });
  });

  // An engine that states no SQL text has a record with no grammar, which no register row reviews, so the first refusal
  // above covers it; a record with no grammar whose grants say a row reviewed one cannot be composed, and is refused as
  // a host defect of its own rather than read.
  test("redactStatement and maskCredentials refuse, as a host defect naming the engine, an engine whose record holds no grammar", async () => {
    const literal = crypto.randomUUID();
    const text = `SELECT '${literal}'`;
    const refusal =
      'The engine "postgres"\'s record grants a grammar its register row reviewed but holds no grammar: a host defect, since an engine that states no SQL text requests no grammar digest for a row to review.';
    const unreviewed =
      'The engine "postgres" holds no register row\'s review of its grammar, so the query event log keeps none of its text, and a caller handed its text to the redactor: a host defect.';
    await inPlaceOfFileCatalog(craftedPostgres({}, null), () => {
      expect(() => redactStatement(text, "postgres")).toThrow(refusal);
      expect(() => maskCredentials(text, "postgres")).toThrow(refusal);
      // The control: an engine whose record holds its grammar is read, LibreDB's as one mark.
      expect(redactStatement(text, "libredb").statement).toBe("?");
    });
    await inPlaceOfFileCatalog(
      craftedPostgres({ reviewedGrammar: false, reviewedStatementGrammar: null }, null),
      () => {
        expect(() => redactStatement(text, "postgres")).toThrow(unreviewed);
        expect(() => maskCredentials(text, "postgres")).toThrow(unreviewed);
      },
    );
  });

  // A SQL redaction granted with no name quote keeps no quoted run, so a quoted name is masked as a literal is, and the
  // engine's own `//` comment is masked as a comment.
  test("a SQL engine without an established name quote masks every quoted run", () => {
    const record = slashCommentRecord({ kind: "sql", nameQuote: null });
    const statement = "SELECT ?, count() FROM events WHERE kind = ? ? FORMAT JSON";
    expect(
      redactRecordStatement(
        "SELECT \"user\", count() FROM events WHERE kind = 'click' // by hour\nFORMAT JSON",
        record,
      ),
    ).toEqual({ statement, statement_fingerprint: createHash("sha256").update(statement, "utf8").digest("hex") });
  });

  test("a SQL redaction keeps a name in the name quote its engine states, and masks it as a literal under a name quote of null", () => {
    // Both readings of `sqlText.redaction.nameQuote` on one statement, each granted by a row that states the same
    // redaction: stated, the quoted name is kept and the literal masked; at its none, null, the value the grant's own
    // redaction record spells, every quoted run is masked, so the event log keeps less of the text.
    const text = 'SELECT "Order Id" FROM "T" WHERE a = \'x\'';
    const fingerprinted = (statement: string) => ({
      statement,
      statement_fingerprint: createHash("sha256").update(statement, "utf8").digest("hex"),
    });
    expect(redactRecordStatement(text, slashCommentRecord({ kind: "sql", nameQuote: '"' }))).toEqual(
      fingerprinted('SELECT "Order Id" FROM "T" WHERE a = ?'),
    );
    expect(redactRecordStatement(text, slashCommentRecord({ kind: "sql", nameQuote: null }))).toEqual(
      fingerprinted("SELECT ? FROM ? WHERE a = ?"),
    );
  });

  test("a number ends where the span reader opens a literal, so no text of the literal is kept", () => {
    expect(redactRecordStatement("SELECT 1.q'[it's]' FROM dual", proceduralRecord()).statement).toBe(
      "SELECT ?? FROM dual",
    );
  });

  test("statements that differ only in whitespace and literal values share a fingerprint", () => {
    const one = redactStatement("SELECT *\n  FROM t\tWHERE id = 1", "postgres");
    const other = redactStatement("SELECT * FROM t WHERE id = 99", "postgres");
    expect(one).toEqual(other);
  });

  test("reading stays linear on unclosed brackets, comments and quotes, and on password words", () => {
    const inputs: readonly [string, string][] = [
      [`SELECT ${"[".repeat(100_000)}`, "postgres"],
      [`SELECT ${"/*".repeat(50_000)}`, "postgres"],
      [`SELECT ${"'".repeat(100_001)}`, "postgres"],
      [`SET ${"PASSWORD FOR ".repeat(8_000)}`, "postgres"],
      [`ALTER USER x ${"IDENTIFIED WITH p BY ".repeat(5_000)}`, "postgres"],
    ];
    for (const [input, engine] of inputs) {
      expect(cheapestOfThree(() => redactStatement(input, engine))).toBeLessThan(500);
      expect(cheapestOfThree(() => maskCredentials(input, engine))).toBeLessThan(500);
    }
    // Alternate-quote openers under the planted procedural grammar that reads them.
    const procedural = proceduralRecord();
    const openers = `SELECT ${"q'[".repeat(30_000)}`;
    expect(cheapestOfThree(() => redactRecordStatement(openers, procedural))).toBeLessThan(500);
    expect(cheapestOfThree(() => maskRecordCredentials(openers, procedural))).toBeLessThan(500);
  });
});

describe("control 3.24: maskCredentials", () => {
  test("CREATE USER x PASSWORD 'p' and ALTER ROLE r IDENTIFIED BY p keep no secret under maskCredentials", () => {
    expect(maskCredentials("CREATE USER x PASSWORD 'p'", "postgres")).toBe("CREATE USER x PASSWORD [REDACTED]");
    expect(maskRecordCredentials("ALTER ROLE r IDENTIFIED BY p", proceduralRecord())).toBe(
      "ALTER ROLE r IDENTIFIED BY [REDACTED]",
    );
    expect(maskCredentials("CREATE USER x PASSWORD 'hunter2'", "postgres")).not.toContain("hunter2");
    expect(maskRecordCredentials("ALTER ROLE r IDENTIFIED BY hunter2", proceduralRecord())).not.toContain("hunter2");
  });

  test("postgres://u:p@h/db keeps no userinfo", () => {
    expect(maskCredentials("postgres://u:p@h/db", "postgres")).toBe("postgres://[REDACTED]@h/db");
    expect(maskCredentials("SELECT dblink_connect('postgres://u:p@h/db')", "postgres")).toBe(
      "SELECT dblink_connect('postgres://[REDACTED]@h/db')",
    );
    expect(redactUriCredentials("postgres://u:p@h/db")).toBe("postgres://[REDACTED]@h/db");
    expect(redactStatement("postgres://u:p@h/db", "postgres").statement).toBe("postgres://[REDACTED]@h/db");
  });

  test("everything that is not a credential is kept byte for byte", () => {
    const statement = "SELECT  'a@b' ,\n \"https://example.com\"  -- keep me\n FROM t WHERE x = 1.5 /* note */ ;";
    expect(maskCredentials(statement, "postgres")).toBe(statement);
  });

  test("a URI and an address in two literals stay as written, because userinfo is read inside one literal", () => {
    const statement = "INSERT INTO hooks (url, owner) VALUES ('https://hooks.example.com/x', 'ops@example.com')";
    expect(maskCredentials(statement, "postgres")).toBe(statement);
  });

  test("the userinfo of a URI in a comment, a quoted run or a code run is masked", () => {
    expect(maskCredentials("SELECT 1 -- via mysql://root:pw@db\n", "postgres")).toBe(
      "SELECT 1 -- via mysql://[REDACTED]@db\n",
    );
    // An engine that reads the `//` as a line comment must not cut the URI in two.
    expect(maskRecordCredentials("\\connect postgres://u:p@h/db", slashCommentRecord())).toBe(
      "\\connect postgres://[REDACTED]@h/db",
    );
  });

  test.each<[string, string, string]>([
    ["postgres", "ALTER ROLE r PASSWORD /* new */ 'x'", "ALTER ROLE r PASSWORD /* new */ [REDACTED]"],
    ["postgres", "SELECT 5 # 3; ALTER ROLE r PASSWORD 'x'", "SELECT 5 # 3; ALTER ROLE r PASSWORD [REDACTED]"],
    [
      "postgres",
      "UPDATE users SET password = 'hash' WHERE id = 1",
      "UPDATE users SET password = [REDACTED] WHERE id = 1",
    ],
  ])("%s: %s keeps no secret", (engine, statement, masked) => {
    expect(maskCredentials(statement, engine)).toBe(masked);
  });

  test.each<[string, string]>([
    [
      "ALTER USER 'ann'@'%' IDENTIFIED BY 'new' REPLACE 'old'",
      "ALTER USER 'ann'@'%' IDENTIFIED BY [REDACTED] REPLACE [REDACTED]",
    ],
    [
      "CREATE USER 'ann'@'%' IDENTIFIED WITH caching_sha2_password BY 'S3cret!'",
      "CREATE USER 'ann'@'%' IDENTIFIED WITH caching_sha2_password BY [REDACTED]",
    ],
    [
      "ALTER USER 'ann'@'%' IDENTIFIED WITH mysql_native_password AS '*94BDCEBE19083CE2A1F959FD02F964C7AF4CFC29'",
      "ALTER USER 'ann'@'%' IDENTIFIED WITH mysql_native_password AS [REDACTED]",
    ],
    [
      "GRANT ALL ON *.* TO 'ann'@'%' IDENTIFIED BY PASSWORD '*94BDCEBE19083CE2A1F959FD02F964C7AF4CFC29'",
      "GRANT ALL ON *.* TO 'ann'@'%' IDENTIFIED BY PASSWORD [REDACTED]",
    ],
    ["SET PASSWORD = PASSWORD('x')", "SET PASSWORD = PASSWORD([REDACTED])"],
    ["SET PASSWORD FOR 'ann'@'%' = 'new' REPLACE 'old'", "SET PASSWORD FOR 'ann'@'%' = [REDACTED] REPLACE [REDACTED]"],
    [
      "ALTER USER ann IDENTIFIED VIA mysql_native_password USING '*94BDCEBE19083CE2A1F959FD02F964C7AF4CFC29'",
      "ALTER USER ann IDENTIFIED VIA mysql_native_password USING [REDACTED]",
    ],
    [
      "SELECT 'O\\'Brien'; ALTER USER ann IDENTIFIED BY 'S3cret!'",
      // The quote behind the backslash ends the literal in a session with NO_BACKSLASH_ESCAPES, where the ALTER USER
      // after it is code, so the run that cannot be closed is masked whole.
      "SELECT [REDACTED]",
    ],
  ])("under a `#` comment grammar keeping backticked names: %s keeps no secret", (statement, masked) => {
    expect(maskRecordCredentials(statement, hashCommentRecord())).toBe(masked);
  });

  test.each<[string, string]>([
    [
      'CREATE USER app IDENTIFIED BY "p@ss word" DEFAULT TABLESPACE users',
      "CREATE USER app IDENTIFIED BY [REDACTED] DEFAULT TABLESPACE users",
    ],
    [
      "ALTER USER scott IDENTIFIED BY VALUES 'S:8F2D65FB5547B71C8DA3760F10960428CD307B1C6271691FC55C1F56554A'",
      "ALTER USER scott IDENTIFIED BY VALUES [REDACTED]",
    ],
  ])("under a procedural grammar: %s keeps no secret", (statement, masked) => {
    expect(maskRecordCredentials(statement, proceduralRecord())).toBe(masked);
  });

  test.each<[string, string]>([
    [
      "ALTER LOGIN ann WITH PASSWORD = N'new' OLD_PASSWORD = 'old'",
      "ALTER LOGIN ann WITH PASSWORD = [REDACTED] OLD_PASSWORD = [REDACTED]",
    ],
    ["CREATE LOGIN a WITH PASSWORD = 0x0200AB HASHED", "CREATE LOGIN a WITH PASSWORD = [REDACTED] HASHED"],
    ["CREATE MASTER KEY ENCRYPTION BY PASSWORD = 'p@ss'", "CREATE MASTER KEY ENCRYPTION BY PASSWORD = [REDACTED]"],
    [
      "SELECT * INTO #recent FROM Orders; ALTER LOGIN sa WITH PASSWORD = 'x'",
      "SELECT * INTO #recent FROM Orders; ALTER LOGIN sa WITH PASSWORD = [REDACTED]",
    ],
  ])("under a bracket-quoting batch grammar: %s keeps no secret", (statement, masked) => {
    expect(maskRecordCredentials(statement, bracketBatchRecord())).toBe(masked);
  });

  test.each<[string, string]>([
    ["postgres", "CREATE ROLE r PASSWORD NULL"],
    ["postgres", "SELECT password FROM users"],
  ])("%s: %s names no secret and stays as written", (engine, statement) => {
    expect(maskCredentials(statement, engine)).toBe(statement);
  });

  test.each([
    "CREATE USER 'ann'@'%' IDENTIFIED BY RANDOM PASSWORD",
    "CREATE USER x IDENTIFIED WITH auth_socket",
    "SET PASSWORD FOR 'ann'@'%'",
    // MySQL's own escape for an apostrophe: the run cannot be closed, and it names no password, so it is kept.
    "SELECT * FROM users WHERE name = 'O\\'Brien' AND age > 30",
  ])("under a `#` comment grammar keeping backticked names: %s names no secret and stays as written", (statement) => {
    expect(maskRecordCredentials(statement, hashCommentRecord())).toBe(statement);
  });

  test.each(["ALTER USER x IDENTIFIED BY", "ALTER USER x IDENTIFIED BY ;", "CREATE USER x IDENTIFIED EXTERNALLY"])(
    "under a procedural grammar: %s names no secret and stays as written",
    (statement) => {
      expect(maskRecordCredentials(statement, proceduralRecord())).toBe(statement);
    },
  );
});

describe("a package engine's command redaction", () => {
  test("a package engine's command reader runs only under its row's grant", () => {
    const statement = `SET k ${randomUUID()}`;
    // A row that reviews the grammar and grants none: the reader is never called, and nothing of the text is kept.
    const noneCounted = counting(echoing as ProviderFunction);
    const grantedNone = commandRedactionRecord(plantedEngineId(), noneCounted.reader as ProviderFunction, {
      grants: { redaction: { kind: "none" } },
    });
    expect(grantedNone.grants.redaction).toEqual({ kind: "none" });
    expect(redactRecordStatement(statement, grantedNone).statement).toBe("?");
    expect(noneCounted.calls).toEqual([]);

    // No row, a row keyed by another package digest, or a row reviewing another grammar: nothing is granted, the
    // grammar is unreviewed so the query event builder keeps none of the text, and a caller handing it the text is
    // refused as a host defect before the reader is called.
    const ungranted: readonly PlantedRedactionRow[] = ["absent", "other-digest", "other-grammar"];
    for (const row of ungranted) {
      const counted = counting(echoing as ProviderFunction);
      const record = commandRedactionRecord(plantedEngineId(), counted.reader as ProviderFunction, { row });
      expect({ row, redaction: record.grants.redaction, reviewed: record.grants.reviewedGrammar }).toEqual({
        row,
        redaction: { kind: "none" },
        reviewed: false,
      });
      expect(() => redactRecordStatement(statement, record)).toThrow("holds no register row's review of its grammar");
      expect({ row, calls: counted.calls }).toEqual({ row, calls: [] });
    }

    // Under its grant the reader is called once per statement redacted, and never by the full capture's masking.
    const counted = counting(echoing as ProviderFunction);
    const granted = commandRedactionRecord(plantedEngineId(), counted.reader as ProviderFunction);
    expect(maskRecordCredentials(statement, granted)).toBe(statement);
    expect(counted.calls).toEqual([]);
    expect(redactRecordStatement(statement, granted).statement).toBe(statement);
    expect(counted.calls).toEqual([{ self: undefined, args: [statement] }]);
  });

  test("a granted command reader's answer is kept as answered, with the userinfo of a URI masked", () => {
    const secret = randomUUID();
    const statement = `MIGRATE acme://admin:${secret}@cache.internal:6379 0`;
    const granted = commandRedactionRecord(plantedEngineId(), echoing as ProviderFunction);
    const kept = redactRecordStatement(statement, granted);
    expect(kept.statement).toBe("MIGRATE acme://[REDACTED]@cache.internal:6379 0");
    expect(kept.statement_fingerprint).toBe(createHash("sha256").update(kept.statement, "utf8").digest("hex"));
    expect(JSON.stringify(kept)).not.toContain(secret);
  });
});
