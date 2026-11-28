import { afterEach, describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import { NON_SQL_DESTRUCTIVE_VOCABULARY } from "@/lib/db/destructive-commands";
import {
  consoleTextByteLimit,
  isDangerousQuery,
  statementRefusal,
  typeStatementLanguageRow,
  vocabularySendsToModel,
  vocabularyTypedConfirmation,
} from "../../helpers/browser-gate-by-type";
import { legacyEngineGrants } from "@/lib/db/claim-grants";
import { BUNDLED_STATEMENT_LANGUAGE_DATA } from "@/lib/db/engine-catalog/statement-language.generated";
import { etcdTypedConfirmation } from "@/lib/db/providers/keyvalue/etcd/guard";
import { consoleTextOverLimit, rowDecidesAlone, rowNamesAsked } from "@/lib/db/statement-language-row";
import { redisRefusal } from "@/lib/languages/rediscli/command-text";
import { INFLUXQL_MAX_TEXT_BYTES, INFLUXQL_POLICY_SENTENCES, influxqlRefusal } from "@/lib/languages/influxql/policy";
import { OXIA_MAX_TEXT_BYTES } from "@/lib/languages/oxiacli/constants";
import { oxiaRefusal, OXIA_DESTRUCTIVE_OPERATIONS, readOxiaOperations } from "@/lib/languages/oxiacli/guard";
import { KUBECTL_MAX_TEXT_BYTES } from "@/lib/languages/kubectl/commands";
import { kubectlRefusal } from "@/lib/languages/kubectl/guard";
import { firestoreRefusal } from "@/lib/db/providers/document/firestore/console/guard";
import { LIMITS as FIRESTORE_LIMITS } from "@/lib/db/providers/document/firestore/constants";
import { milvusRefusal } from "@/lib/db/providers/vector/milvus/guard";
import { MILVUS_CONSOLE } from "@/lib/db/providers/vector/milvus/routes";
import { qdrantRefusal } from "@/lib/db/providers/vector/qdrant/guard";
import { QDRANT_CONSOLE } from "@/lib/db/providers/vector/qdrant/routes";
import type { TypedConfirmationAsk } from "@/lib/db/types";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { readsSqlText } from "@/lib/sql/grammar";
import type { DatabaseType } from "@/lib/types";
import * as browserGate from "@/lib/db/destructive-commands";
import { servedEngine } from "@/lib/catalog/client-catalog";
import {
  hasUnreadableRun as entryHasUnreadableRun,
  isDangerousQuery as entryIsDangerousQuery,
  readingOfEngine,
  readingOfRecord,
  statementAsks,
  unreadableRun,
} from "@/lib/sql/dangerous-query";
import { rowRefusal, rowTextByteLimit } from "@/lib/db/statement-language-row";
import { bundledClientCatalog } from "../../helpers/bundled-client-catalog";
import { ACME_LANGUAGE_DATA } from "../../helpers/package-catalog";
import { plantedGateCatalog } from "../../helpers/planted-gate-catalog";
import { OUTSIDE_THE_UNION, refusalOf, refusalThrownBy } from "../../helpers/outside-the-union";
import { installStandInVocabulary, STAND_IN_TYPE } from "../../helpers/stand-in-vocabulary";
import { statementLanguageFamilyDirectory } from "../../helpers/statement-language-family";
import { legacyStatementLanguageTable } from "../../helpers/legacy-register";

const statementLanguage = legacyStatementLanguageTable();

/** Whether the gate's row reader asks about `query` on `type`'s row: `rowNamesAsked` over `typeStatementLanguageRow`. */
function rowAsks(query: string, type?: DatabaseType): boolean {
  return rowNamesAsked(typeStatementLanguageRow(type), query);
}

/**
 * Whether `type`'s row is the gate's whole answer: `rowDecidesAlone` over `typeStatementLanguageRow` and the grants
 * Studio holds for the engine (`legacyEngineGrants`), the row read first, so a value that is not a type id is refused by
 * name before any grant is read.
 */
function rowDecides(type?: DatabaseType): boolean {
  const row = typeStatementLanguageRow(type);
  return type !== undefined && rowDecidesAlone(row, legacyEngineGrants(type));
}

// The facts behind the confirmation gate for the engines whose query text is not
// SQL. The gate itself (`isDangerousQuery`) is tested in
// tests/components/QuerySafetyDialog.test.tsx; this file pins the vocabulary and the
// readers it is driven from, because they are what decides whether an operator is
// asked before a FLUSHALL or a deleteMany runs.

describe("a code row's named operations (rowNamesAsked)", () => {
  // ── The table decides which types this reader answers about ───────────────

  test.each<["postgres" | "mysql" | "clickhouse" | "couchbase"]>([
    ["postgres"],
    ["mysql"],
    ["clickhouse"],
    ["couchbase"],
  ])("answers false for %s, whose text a SQL reader reads", (type) => {
    // Not "safe": these types have no row in the table, because their statements are
    // read by the SQL half of the gate. A row here would be a second, weaker opinion.
    expect(rowAsks("DROP TABLE users", type)).toBe(false);
  });

  test("answers false with no type at all", () => {
    expect(rowAsks("FLUSHALL")).toBe(false);
  });

  // ── MongoDB ──────────────────────────────────────────────────────────────

  test.each<[string, string]>([
    ["deleteMany", '{"collection":"users","operation":"deleteMany","filter":{}}'],
    ["deleteOne", '{"collection":"users","operation":"deleteOne","filter":{"_id":1}}'],
    ["updateMany", '{"collection":"users","operation":"updateMany","filter":{},"update":{"$unset":{"email":""}}}'],
    ["updateOne", '{"collection":"users","operation":"updateOne","filter":{"_id":1},"update":{"$set":{"a":1}}}'],
  ])("asks before a MongoDB %s", (_label, query) => {
    expect(rowAsks(query, "mongodb")).toBe(true);
  });

  test.each<[string, string]>([
    ["find", '{"collection":"users","operation":"find","filter":{"age":{"$gt":18}}}'],
    ["findOne", '{"collection":"users","operation":"findOne","filter":{}}'],
    ["count", '{"collection":"users","operation":"count","filter":{}}'],
    ["distinct", '{"collection":"products","operation":"distinct","field":"category"}'],
    ["insertOne", '{"collection":"users","operation":"insertOne","documents":[{"name":"J"}]}'],
    ["insertMany", '{"collection":"users","operation":"insertMany","documents":[{"name":"J"}]}'],
    ["aggregate", '{"collection":"orders","operation":"aggregate","pipeline":[{"$group":{"_id":"$status"}}]}'],
  ])("does not ask before a MongoDB %s", (_label, query) => {
    expect(rowAsks(query, "mongodb")).toBe(false);
  });

  test.each<[string, string]>([
    ["$out", '{"collection":"orders","operation":"aggregate","pipeline":[{"$match":{}},{"$out":"orders_copy"}]}'],
    [
      "$merge",
      '{"collection":"orders","operation":"aggregate","pipeline":[{"$merge":{"into":"totals","whenMatched":"replace"}}]}',
    ],
  ])("asks before an aggregate whose pipeline carries %s", (_label, query) => {
    expect(rowAsks(query, "mongodb")).toBe(true);
  });

  test.each<[string, string]>([
    ["a pipeline that is not an array", '{"collection":"o","operation":"aggregate","pipeline":{"$out":"x"}}'],
    ["a stage that is not an object", '{"collection":"o","operation":"aggregate","pipeline":[1,null,"$out"]}'],
    ["no pipeline at all", '{"collection":"o","operation":"aggregate"}'],
  ])("does not ask for an aggregate with %s", (_label, query) => {
    expect(rowAsks(query, "mongodb")).toBe(false);
  });

  test.each<[string, string]>([
    ["a document that never closes", '{"collection":"users","operation":"deleteMany"'],
    ["a trailing comma", '{"operation":"find",}'],
    ["mongosh shell syntax", "db.users.deleteMany({})"],
    ["a bare word", "deleteMany"],
    ["a JSON array", '[{"operation":"find"}]'],
    ["a JSON null", "null"],
    ["a JSON number", "5"],
    ["an operation that is not a string", '{"collection":"users","operation":7}'],
    ["no operation key", '{"collection":"users"}'],
  ])("asks when the payload cannot be read as a command document: %s", (_label, query) => {
    expect(rowAsks(query, "mongodb")).toBe(true);
  });

  test.each<[string, string]>([
    ["nothing", ""],
    ["whitespace", "  \n "],
  ])("does not ask for %s, which is not a command", (_label, query) => {
    expect(rowAsks(query, "mongodb")).toBe(false);
  });

  test("matches the operation spelling the provider dispatches on", () => {
    // `SUPPORTED_OPERATIONS` is checked case-sensitively, so `DELETEMANY` is refused
    // before any collection is touched: prompting for it would be a prompt about text
    // that cannot run.
    expect(rowAsks('{"collection":"users","operation":"DELETEMANY"}', "mongodb")).toBe(false);
  });

  // ── Redis ────────────────────────────────────────────────────────────────

  test.each<[string]>([
    ["FLUSHALL"],
    ["FLUSHDB"],
    ["DEL session:1"],
    ["UNLINK session:1"],
    ["RENAME a b"],
    ["SET k v"],
    ["GETDEL k"],
    ["HDEL h f"],
    ["LPOP list"],
    ["LTRIM list 0 0"],
    ["SREM s member"],
    ["ZREM z member"],
    ["XTRIM stream MAXLEN 0"],
    ["XGROUP DELCONSUMER stream g c"],
    ["SETBIT k 7 1"],
    ["CLUSTER SETSLOT 42 NODE abc"],
    ["EXPIRE k 1"],
    ["SINTERSTORE dest a b"],
    ["SHUTDOWN NOSAVE"],
  ])("asks before the Redis command %s", (query) => {
    expect(rowAsks(query, "redis")).toBe(true);
  });

  test.each<[string]>([
    ["BLPOP queue 0"],
    ["BRPOP queue 0"],
    ["BLMPOP 2 2 queue LEFT COUNT 1"],
    ["BLMOVE src dst LEFT RIGHT 0"],
    ["BRPOPLPUSH src dst 0"],
    ["BZPOPMIN z 0"],
    ["BZPOPMAX z 0"],
    ["BZMPOP 2 1 z MIN COUNT 1"],
  ])("does not ask before the Redis command %s, which the provider refuses before it reaches the server", (query) => {
    // Since #1121 `RedisProvider.query()` refuses the blocking commands through
    // `sharedConnectionRefusal`, so a confirmation followed by a refusal is the
    // double take this gate exists to avoid. The dialog is for commands that run.
    expect(rowAsks(query, "redis")).toBe(false);
  });

  test.each<[string]>([
    ["LPOP queue"],
    ["RPOP queue"],
    ["LMPOP 1 queue LEFT COUNT 1"],
    ["LMOVE src dst LEFT RIGHT"],
    ["RPOPLPUSH src dst"],
    ["ZPOPMIN z"],
    ["ZPOPMAX z"],
    ["ZMPOP 1 z MIN COUNT 1"],
  ])("still asks before %s, the non-blocking form of a refused command", (query) => {
    // The provider runs these, and each one removes what it returns.
    expect(rowAsks(query, "redis")).toBe(true);
  });

  test.each<[string]>([
    ["GET k"],
    ["HGETALL user:1"],
    ["SCAN 0 MATCH session:* COUNT 50"],
    ["INFO"],
    ["TTL k"],
    ["EXISTS k"],
    ["SETNX k v"],
    ["LRANGE list 0 -1"],
    ["GETBIT k 7"],
    ["GETRANGE k 0 -1"],
    ["CLUSTER SLOTS"],
    ["XINFO STREAM stream"],
  ])("does not ask before the Redis command %s", (query) => {
    expect(rowAsks(query, "redis")).toBe(false);
  });

  test.each<[string, string]>([
    ["the STORE option of SORT", "SORT mylist STORE dest"],
    ["a BITFIELD SET sub-operation", "BITFIELD k SET u8 0 255"],
    ["GETEX with an expiry option", "GETEX k EX 60"],
  ])("does not ask for %s, an argument position this reading does not inspect", (_label, query) => {
    // A named gap, not an oversight: the option sits past the two tokens this reader
    // looks at, and the same command without it is a plain read. Pinned here so that
    // closing it is a deliberate change rather than a silent one.
    expect(rowAsks(query, "redis")).toBe(false);
  });

  test("does not ask for a plain GETEX, which is byte-for-byte a GET", () => {
    expect(rowAsks("GETEX k", "redis")).toBe(false);
  });

  test("reads the command name the way the provider does: case-folded", () => {
    // Both parsers uppercase the command before `client.call`, so a lowercase
    // `del` reaches the server as DEL.
    expect(rowAsks("del session:1", "redis")).toBe(true);
    expect(rowAsks("FlushAll", "redis")).toBe(true);
  });

  test("reads a quoted first token the way the plain tokenizer does", () => {
    expect(rowAsks('"DEL" session:1', "redis")).toBe(true);
  });

  test.each<[string, string]>([
    ["a container command whose subcommand writes", "CONFIG SET maxmemory 0"],
    ["a lowercase subcommand", "acl deluser reader"],
    ["a script flush", "SCRIPT FLUSH"],
  ])("asks for %s", (_label, query) => {
    expect(rowAsks(query, "redis")).toBe(true);
  });

  test.each<[string, string]>([
    ["the same container reading", "CONFIG GET maxmemory"],
    ["an ACL read", "ACL LIST"],
    ["a script load", 'SCRIPT LOAD "return 1"'],
  ])("does not ask for %s", (_label, query) => {
    expect(rowAsks(query, "redis")).toBe(false);
  });

  test.each<[string, string, boolean]>([
    ["the JSON command form", '{"command":"DEL","args":["session:1"]}', true],
    ["the JSON read form", '{"command":"GET","args":["session:1"]}', false],
    ["a pretty-printed JSON command", '{\n  "command": "FLUSHALL"\n}', true],
    ["a JSON container command", '{"command":"CONFIG","args":["SET","maxmemory","0"]}', true],
    ["a JSON container reading", '{"command":"CONFIG","args":["GET","maxmemory"]}', false],
    ["a JSON command with a non-string first arg", '{"command":"DEL","args":[7]}', true],
  ])("answers %s with %p", (_label, query, expected) => {
    expect(rowAsks(query, "redis")).toBe(expected);
  });

  test.each<[string, string]>([
    ["a document that never closes", '{"command":"GET","args":["k"]'],
    ["a command that is not a string", '{"command":7}'],
    ["no command key at all", '{"args":["k"]}'],
  ])("asks when a JSON Redis payload cannot be read: %s", (_label, query) => {
    expect(rowAsks(query, "redis")).toBe(true);
  });

  test.each<[string, string, boolean]>([
    ["a comment above the command", "# nightly\nFLUSHALL", true],
    ["a comment above a read", "# nightly\nGET k", false],
    ["an indented comment", "   # note\nDEL k", true],
    ["leading blank lines", "\n\nDEL k", true],
    ["a quoted argument spanning lines, named on the first", 'SET note "a\nb"', true],
    ["a script spanning lines", 'EVAL "local a = 1\nreturn a" 0', true],
    [
      "a library load spanning lines",
      "FUNCTION LOAD \"#!lua name=lib\nredis.register_function('f', function() return 1 end)\"",
      false,
    ],
    ["a second block after a blank line", "GET k\n\nFLUSHALL", false],
    ["a quoted empty first argument", 'DEL "" k', true],
    ["only comments", "# nothing to run", false],
    ["nothing at all", "", false],
  ])("reduces the buffer the way the provider does - %s", (_label, query, expected) => {
    expect(rowAsks(query, "redis")).toBe(expected);
  });

  // Each line is its own command (docs/providers/redis.md 3.4a), and the editor refuses a second one before
  // anything is sent, so a prompt here would ask about a text that cannot run. The refusal is the provider's
  // own reading, by reference, which keeps what asks, what is refused and what runs one parse.
  test.each<[string, string]>([
    ["a write on the second line", "GET k\nFLUSHALL"],
    ["a write on the first line", "DEL k\nGET k"],
    ["a command once wrapped across lines", "HSET k a 1\nb 2"],
    ["a second command after a comment line", "DEL a\n# then\nDEL b"],
  ])("names nothing for %s, which the editor refuses", (_label, query) => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.redis?.read(query)).toEqual([]);
    expect(rowAsks(query, "redis")).toBe(false);
    expect(statementRefusal(query, "redis")).toBe(redisRefusal(query));
    expect(statementRefusal(query, "redis")).toContain("holds a second command");
  });

  test("names nothing for a quote that never closes, which the editor refuses", () => {
    const query = "DEL it's\nFLUSHALL";
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.redis?.read(query)).toEqual([]);
    expect(rowAsks(query, "redis")).toBe(false);
    expect(statementRefusal(query, "redis")).toContain("Line 1 opens a quoted argument with ' that never closes");
  });

  test("refuses with the provider's own reading, by reference, and declares no byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.redis?.refuse).toBe(redisRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.redis?.maxTextBytes).toBeUndefined();
    expect(statementRefusal("RPUSH mq x\n\nRPUSH mq y", "redis")).toBeUndefined();
  });

  // ── Prometheus ───────────────────────────────────────────────────────────

  test.each<[string, string]>([
    ["a metric named like a SQL write", "update"],
    ["the same name uppercased", "DELETE"],
    ["a selector with a matcher", 'drop{job="x"}'],
    ["a range function", "rate(http_requests_total[5m])"],
    ["a selector behind a comment", "# nightly\nalter"],
    ["SQL, which the server refuses to parse", "DROP TABLE users"],
    ["an expression that never closes", "sum(("],
    ["nothing at all", ""],
  ])("names nothing for %s, because PromQL text can only be evaluated", (_label, query) => {
    // Not "unreadable, so ask": whatever the text, the one request it becomes is an
    // evaluation on the query endpoint, which cannot write (#1085, section 2). Text the
    // server cannot parse is refused there, with nothing changed.
    expect(rowAsks(query, "prometheus")).toBe(false);
  });

  // ── Neo4j ────────────────────────────────────────────────────────────────

  test.each<[string, string]>([
    ["a read", "MATCH (n:Person) RETURN n LIMIT 25"],
    ["a write", "CREATE (n:Person {name: 'Ada'})"],
    ["a detach delete", "MATCH (n) DETACH DELETE n"],
    ["a schema change", "DROP INDEX person_name"],
    ["SQL", "DROP TABLE users"],
    ["a statement that never closes", "MATCH (n RETURN n"],
    ["nothing at all", ""],
  ])("names nothing for %s, because the provider refuses every write before sending it", (_label, query) => {
    // Not "unreadable, so ask": the read policy refuses a write before anything is sent (Neo4j spec 5.5), so a
    // confirmation would ask about a statement that cannot run.
    expect(rowAsks(query, "neo4j")).toBe(false);
  });
});

describe("a code row deciding alone (rowDecidesAlone)", () => {
  // The rows the gate reads without its SQL keyword test in front. MongoDB and Redis keep that
  // test as a backstop; a type with no row is read by the SQL half entirely.
  test("is true for prometheus, kafka, etcd, neo4j, milvus, qdrant, weaviate, influxdb, oxia, s3, kubernetes, mqtt, firestore, rabbitmq, opcua, mtconnect and modbus and for no other type", () => {
    expect(SHIPPED_DATABASE_TYPES.filter((type) => rowDecides(type))).toEqual([
      "etcd",
      "firestore",
      "influxdb",
      "kafka",
      "kubernetes",
      "milvus",
      "modbus",
      "mqtt",
      "mtconnect",
      "neo4j",
      "netconf",
      "opcua",
      "oxia",
      "prometheus",
      "qdrant",
      "rabbitmq",
      "s3",
      "snmp",
      "sparkplug",
      "weaviate",
    ]);
  });

  test("is false with no type at all", () => {
    expect(rowDecides()).toBe(false);
  });

  // The row is the gate's whole answer only where the engine's register row grants its claim (`legacyEngineGrants`).
  test("is false for a row whose claim the review record does not list", () => {
    const remove = installStandInVocabulary({});
    try {
      expect(NON_SQL_DESTRUCTIVE_VOCABULARY[STAND_IN_TYPE]?.decidesAlone).toBe(true);
      expect(rowDecides(STAND_IN_TYPE)).toBe(false);
    } finally {
      remove();
    }
  });
});

/**
 * Every property of the `NON_SQL_DESTRUCTIVE_VOCABULARY` table in `source` that is not an identifier imported from a
 * row module, as `"<key> <specifier>"`, or `"<key> inline"` for a value that is not an imported identifier.
 *
 * A row module is the `destructive` module of the family directory of the key's own statement language
 * (`statementLanguageFamilyDirectory(statementLanguage[key])`, the language of the key's legacy register row), or a
 * `destructive` module under
 * `@/lib/db/providers/` for a row whose language slice has not moved it yet.
 */
function rowsNotFromARowModule(source: ts.SourceFile): string[] {
  const importedFrom = new Map<string, string>();
  let table: ts.ObjectLiteralExpression | undefined;
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) importedFrom.set(element.name.text, statement.moduleSpecifier.text);
      }
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === "NON_SQL_DESTRUCTIVE_VOCABULARY" &&
          declaration.initializer !== undefined &&
          ts.isObjectLiteralExpression(declaration.initializer)
        ) {
          table = declaration.initializer;
        }
      }
    }
  }
  if (table === undefined)
    throw new Error(`${source.fileName} declares no NON_SQL_DESTRUCTIVE_VOCABULARY object literal`);
  const offending: string[] = [];
  for (const property of table.properties) {
    const key = property.name?.getText(source) ?? property.getText(source);
    const value = ts.isPropertyAssignment(property) ? property.initializer : undefined;
    const from = value !== undefined && ts.isIdentifier(value) ? importedFrom.get(value.text) : undefined;
    if (from === undefined) {
      offending.push(`${key} inline`);
      continue;
    }
    if (!Object.hasOwn(statementLanguage, key)) throw new Error(`${key} is not a type id`);
    const language = statementLanguage[key as DatabaseType];
    const familyRow =
      language === null
        ? undefined
        : `@/${statementLanguageFamilyDirectory(language).replace(/^src\//, "")}/destructive`;
    const besideItsProvider = from.startsWith("@/lib/db/providers/") && /(^|[/-])destructive$/.test(from);
    if (from !== familyRow && !besideItsProvider) offending.push(`${key} ${from}`);
  }
  return offending;
}

describe("NON_SQL_DESTRUCTIVE_VOCABULARY", () => {
  test("carries a row for exactly the nineteen types whose text is not SQL", () => {
    expect(Object.keys(NON_SQL_DESTRUCTIVE_VOCABULARY).sort()).toEqual([
      "etcd",
      "firestore",
      "influxdb",
      "kubernetes",
      "milvus",
      "modbus",
      "mongodb",
      "mqtt",
      "mtconnect",
      "neo4j",
      "netconf",
      "opcua",
      "oxia",
      "prometheus",
      "qdrant",
      "rabbitmq",
      "redis",
      "s3",
      "snmp",
      "sparkplug",
      "weaviate",
    ]);
  });

  test("names no Neo4j operation, because the provider sends no write to name", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.neo4j?.operations.size).toBe(0);
  });

  test("a row compiled from declared data whose reader names no operation names nothing and asks nothing typed, whatever the text, and the code table holds no row for its engine", () => {
    // Not "unreadable, so ask": a reader that names no operation answers none for any text, a request named like a SQL
    // write, SQL itself, a text that never closes and no text alike. The row is compiled from the engine's declaration,
    // so the code table holds none.
    const texts = [
      '{"name": "delete", "limit": 50}',
      '{"name": "DROP"}',
      "DELETE FROM orders",
      '{"name": "orders"',
      "",
    ];
    const declared = SHIPPED_DATABASE_TYPES.filter((type) => {
      const data = BUNDLED_STATEMENT_LANGUAGE_DATA[type];
      return data !== null && data.confirmation.reader === "names-no-operation";
    });
    expect(declared.length).toBeGreaterThan(0);
    for (const type of declared) {
      expect({ type, coded: Object.hasOwn(NON_SQL_DESTRUCTIVE_VOCABULARY, type) }).toEqual({ type, coded: false });
      expect({ type, operations: typeStatementLanguageRow(type)?.operations.size }).toEqual({ type, operations: 0 });
      for (const text of texts) {
        expect([type, text, rowAsks(text, type), vocabularyTypedConfirmation(type, text)]).toEqual([
          type,
          text,
          false,
          undefined,
        ]);
      }
    }
  });

  // `readsSqlText` is the gate's other table. A type it reports as not SQL skips the SQL
  // span check, and without a row here nothing but the SQL keyword test reads its text:
  // that is how PromQL came to be read as SQL. A type added to one table and not the
  // other fails here, so the gate's reading of it is decided rather than inherited.
  test("carries a row for a type exactly when readsSqlText says its text is not SQL", () => {
    const notSql = SHIPPED_DATABASE_TYPES.filter((type) => !readsSqlText(type));
    expect(SHIPPED_DATABASE_TYPES.filter((type) => typeStatementLanguageRow(type) !== null)).toEqual(notSql);
    // The code table holds the rest: a type whose declaration states its language as data has its row compiled from
    // it, and none here.
    const declared = notSql.filter((type) => BUNDLED_STATEMENT_LANGUAGE_DATA[type] !== null);
    expect(declared).toEqual(["kafka"]);
    expect(Object.keys(NON_SQL_DESTRUCTIVE_VOCABULARY).sort()).toEqual(
      notSql.filter((type) => !declared.includes(type)).sort(),
    );
  });

  // The shared gate names no engine's vocabulary: each row is a module in its statement language's core family
  // directory or, until that language's slice of the provider plugin program moves it, beside its provider, and this
  // table only collects them, so a new engine adds a row file of its own and one line here. Which rows may still sit
  // in a provider directory is the provider import guard's allowlist, not this test's.
  test("collects rows each declared in its statement language's family module or beside its provider, and declares none of its own", () => {
    const path = "src/lib/db/destructive-commands.ts";
    const source = ts.createSourceFile(
      path,
      readFileSync(join(import.meta.dir, "../../..", path), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    expect(rowsNotFromARowModule(source)).toEqual([]);
  });

  test("refuses a row from another language's family module, a row declared inline and a row from a family module other than destructive", () => {
    // The row from a module other than destructive is keyed by the first shipped engine, in id order, granted a
    // statement language and named by no other planted row: chosen by shape, so the case names no further engine.
    const subject = SHIPPED_DATABASE_TYPES.find(
      (type) => statementLanguage[type] !== null && !["mongodb", "prometheus", "neo4j", "etcd"].includes(type),
    );
    const language = subject === undefined ? null : statementLanguage[subject];
    if (subject === undefined || language === null) throw new Error("no other shipped engine is granted a language");
    const commandText = `@/${statementLanguageFamilyDirectory(language).replace(/^src\//, "")}/command-text`;
    const planted = ts.createSourceFile(
      "planted.ts",
      [
        'import { MONGODB_DESTRUCTIVE_VOCABULARY } from "@/lib/languages/rediscli/destructive";',
        `import { SUBJECT_DESTRUCTIVE_VOCABULARY } from "${commandText}";`,
        'import { NEO4J_DESTRUCTIVE_VOCABULARY } from "@/lib/db/graph/cypher/destructive";',
        'import { ETCD_DESTRUCTIVE_VOCABULARY } from "@/lib/db/providers/keyvalue/etcd/destructive";',
        "export const NON_SQL_DESTRUCTIVE_VOCABULARY = {",
        "  mongodb: MONGODB_DESTRUCTIVE_VOCABULARY,",
        "  prometheus: { operations: new Set() },",
        `  ${subject}: SUBJECT_DESTRUCTIVE_VOCABULARY,`,
        "  neo4j: NEO4J_DESTRUCTIVE_VOCABULARY,",
        "  etcd: ETCD_DESTRUCTIVE_VOCABULARY,",
        "};",
      ].join("\n"),
      ts.ScriptTarget.Latest,
      true,
    );
    expect(rowsNotFromARowModule(planted)).toEqual([
      "mongodb @/lib/languages/rediscli/destructive",
      "prometheus inline",
      `${subject} ${commandText}`,
    ]);
  });

  test("names no MongoDB operation the provider cannot dispatch", () => {
    // The gate's vocabulary may not invent operations: `drop`, `dropDatabase` and
    // `createIndex` are absent from `SUPPORTED_OPERATIONS`, so this editor cannot run
    // them and a row for them would be a prompt about something unreachable.
    const operations = NON_SQL_DESTRUCTIVE_VOCABULARY.mongodb?.operations;
    for (const absent of ["drop", "dropCollection", "dropDatabase", "createIndex", "renameCollection"]) {
      expect(operations?.has(absent)).toBe(false);
    }
  });
});

// The two fields a row declares for the dialog rather than for the gate's yes or no (#1089, section 5.5 and E10).
// These tests install a row of their own under the stand-in type id, trino, which ships no row, and remove it after
// each test, so each rule is pinned apart from any shipped vocabulary row; the readers tested here hand the text to
// the row as written, so no grammar reads it. etcd's row, the one shipped row that declares both fields, is
// pinned as well: its typed confirmation with its own commands in describe("the etcd row") below, and its
// safetyAnalysis: false by the etcd test of describe("vocabularySendsToModel").

describe("vocabularyTypedConfirmation", () => {
  let remove: () => void = () => {};

  afterEach(() => {
    remove();
    remove = () => {};
  });

  test.each<[DatabaseType, string]>([
    ["postgres", "DROP TABLE users"],
    ["redis", "FLUSHALL"],
    ["mongodb", '{"collection":"users","operation":"deleteMany","filter":{}}'],
    ["prometheus", "up"],
    ["neo4j", "MATCH (n) DETACH DELETE n"],
  ])(
    "asks for nothing to be typed on %s, whose row declares no typed confirmation or which has no row",
    (type, text) => {
      expect(vocabularyTypedConfirmation(type, text)).toBeUndefined();
    },
  );

  test("asks for nothing to be typed with no type at all", () => {
    expect(vocabularyTypedConfirmation(undefined, "FLUSHALL")).toBeUndefined();
  });

  test("hands a row's answer through as the row gave it, either shape, and nothing where the row asks nothing", () => {
    // Each answer carries whitespace a reader could be tempted to tidy, and ` /App/ ` is not `/App/` to etcd: the
    // reader hands on the row's own objects, the very ones, untouched (#1089, section 5.5).
    const prefixAsk: TypedConfirmationAsk = { type: "text", text: " /App/ " };
    const everyKeyAsk: TypedConfirmationAsk = { type: "connection-name", targets: [" every key "] };
    const seen: string[] = [];
    remove = installStandInVocabulary({
      typedConfirmation: (text): TypedConfirmationAsk | undefined => {
        seen.push(text);
        if (text === 'wipe-prefix " /App/ "') return prefixAsk;
        if (text === "wipe-all") return everyKeyAsk;
        return undefined;
      },
    });

    const prefix = vocabularyTypedConfirmation(STAND_IN_TYPE, 'wipe-prefix " /App/ "');
    expect(prefix).toBe(prefixAsk);
    // Against a fresh literal as well, since an answer trimmed in place is still the same object.
    expect(prefix).toEqual({ type: "text", text: " /App/ " });
    const everyKey = vocabularyTypedConfirmation(STAND_IN_TYPE, "wipe-all");
    expect(everyKey).toBe(everyKeyAsk);
    expect(everyKey).toEqual({ type: "connection-name", targets: [" every key "] });
    expect(vocabularyTypedConfirmation(STAND_IN_TYPE, "get /App/")).toBeUndefined();
    // Whitespace around the text is the row's to read: trimmed, this would be the wipe-all ask above.
    expect(vocabularyTypedConfirmation(STAND_IN_TYPE, " wipe-all\n")).toBeUndefined();
    // The text reaches the row as written: no trim, no case folding.
    expect(seen).toEqual(['wipe-prefix " /App/ "', "wipe-all", "get /App/", " wipe-all\n"]);
  });
});

describe("vocabularySendsToModel", () => {
  let remove: () => void = () => {};

  afterEach(() => {
    remove();
    remove = () => {};
  });

  // What the dialog did for every engine before the field existed, but for etcd, whose row keeps its statements,
  // values included, on this deployment (#1089 E10).
  test("keeps etcd's, Milvus's, Qdrant's, Weaviate's, InfluxDB's, Oxia's, S3's, Kubernetes's, MQTT's, Firestore's, RabbitMQ's, OPC UA's, MTConnect's, Modbus's and SNMP's statements from the AI analysis, and no other shipped type's", () => {
    expect(SHIPPED_DATABASE_TYPES.filter((type) => !vocabularySendsToModel(type))).toEqual([
      "etcd",
      "firestore",
      "influxdb",
      "kubernetes",
      "milvus",
      "modbus",
      "mqtt",
      "mtconnect",
      "netconf",
      "opcua",
      "oxia",
      "qdrant",
      "rabbitmq",
      "s3",
      "snmp",
      "sparkplug",
      "weaviate",
    ]);
  });

  test("sends with no type at all", () => {
    expect(vocabularySendsToModel()).toBe(true);
  });

  test("keeps a row's statements on this device where it declares safetyAnalysis: false, and only there", () => {
    remove = installStandInVocabulary({ safetyAnalysis: false });
    expect(vocabularySendsToModel(STAND_IN_TYPE)).toBe(false);
    remove();

    remove = installStandInVocabulary({});
    expect(vocabularySendsToModel(STAND_IN_TYPE)).toBe(true);
  });
});

/**
 * etcd's row (#1089, section 5.5 and E10), read by `guard.ts` over the provider's own parser, so what runs and
 * what asks are one parse. The Gate column of 5.1.3: reads never ask, `lease grant` and `lease keep-alive` ask
 * nothing, a single-key write asks one click, a range delete asks for its prefix or start key, a `lease revoke`
 * for its lease, and a delete of every key or a txn with more than one destructive target for the name.
 */
describe("the etcd row", () => {
  test.each([
    ["a read", "get /app/ --prefix"],
    ["a read of a key spelled like a SQL write", "get /update/drop --prefix"],
    ["a watch", "watch /app/ --prefix"],
    ["a lease grant, which destroys nothing", "lease grant 60"],
    ["a keep-alive, which destroys nothing", "lease keep-alive --once 694d8147df1dc4c8"],
    ["a txn of reads", 'txn\nmod("/app/cfg") > "0"\n\nget /app/cfg\n\n'],
    ["text the parser refuses, which will not run", "compaction 5"],
    ["an empty buffer", ""],
  ])("asks nothing for %s", (_label, text) => {
    expect(rowAsks(text, "etcd")).toBe(false);
    expect(vocabularyTypedConfirmation("etcd", text)).toBeUndefined();
  });

  test.each([
    ["a put", "put /app/cfg value"],
    ["a single-key del", "del /app/cfg"],
    ["a txn that writes", 'txn\nmod("/app/cfg") > "0"\n\nput /app/cfg v\n\n'],
    ["a txn of two single-key dels", "txn\n\ndel /app/a\ndel /app/b\n\n"],
  ])("asks one click for %s, and no typed text", (_label, text) => {
    expect(rowAsks(text, "etcd")).toBe(true);
    expect(vocabularyTypedConfirmation("etcd", text)).toBeUndefined();
  });

  test.each([
    ["a prefix delete, the prefix", "del /App/ --prefix", { type: "text", text: "/App/" }],
    ["a from-key delete, the start key", "del /app/a --from-key", { type: "text", text: "/app/a" }],
    ["a lease revoke, the lease id", "lease revoke 694d8147df1dc4c8", { type: "text", text: "694d8147df1dc4c8" }],
  ] as const)("asks for typed text for %s", (_label, text, ask) => {
    expect(rowAsks(text, "etcd")).toBe(true);
    expect(vocabularyTypedConfirmation("etcd", text)).toEqual(ask);
  });

  test("a delete of every key, and a txn with two destructive targets, ask for the connection's name", () => {
    expect(vocabularyTypedConfirmation("etcd", "del '' --prefix")).toEqual({
      type: "connection-name",
      targets: ["every key"],
    });
    const two = "txn\n\ndel /app/ --prefix\ndel /cfg/ --prefix\n\n";
    const ask = vocabularyTypedConfirmation("etcd", two);
    expect(ask?.type).toBe("connection-name");
    expect(ask).toEqual(etcdTypedConfirmation(two));
    expect(ask?.type === "connection-name" ? ask.targets : []).toHaveLength(2);
  });

  test("the row decides alone, so no SQL keyword test reads an etcd key", () => {
    expect(rowDecides("etcd")).toBe(true);
    // Read as SQL, the key names below are a DELETE and a DROP; read as etcdctl, they are keys a get reads.
    expect(rowAsks("get DELETE FROM users", "etcd")).toBe(false);
    expect(rowAsks("get /drop/table --prefix", "etcd")).toBe(false);
  });
});

/**
 * The editor's refusal: a statement a row's `refuse` or `maxTextBytes` refuses is never sent
 * and never stored. The first test below holds which shipped rows declare both fields and that Redis's declares a
 * refusal alone; every other rule here is driven by the stand-in row, so it is pinned apart from any shipped vocabulary
 * row, and the readers tested here hand the text to the row as written, so no grammar reads it.
 * An engine's own row is pinned in its describe block below, Weaviate's in tests/unit/db/weaviate/routes.test.ts,
 * S3's text bound in tests/unit/db/s3/console-constants.test.ts and Redis's beside its reader in
 * describe("a code row's named operations (rowNamesAsked)").
 */
describe("statementRefusal and the console text bound", () => {
  const REFUSAL = "The stand-in dialect refuses FORBIDDEN.";
  let remove: () => void = () => {};

  afterEach(() => {
    remove();
    remove = () => {};
  });

  test("only milvus's, qdrant's, weaviate's, influxdb's, oxia's, s3's, kubernetes's and firestore's rows declare a refusal and a bound, and redis's a refusal alone", () => {
    const declaring: readonly string[] = [
      "milvus",
      "qdrant",
      "weaviate",
      "influxdb",
      "oxia",
      "s3",
      "kubernetes",
      "firestore",
    ];
    for (const [type, row] of Object.entries(NON_SQL_DESTRUCTIVE_VOCABULARY)) {
      if (declaring.includes(type)) continue;
      expect(row?.maxTextBytes).toBeUndefined();
      // Redis's refusal is pinned beside its reader in describe("a code row's named operations (rowNamesAsked)"): it
      // refuses a second command and never one command, so the oversize single-line text below still goes through.
      if (type === "redis") continue;
      expect(row?.refuse).toBeUndefined();
    }
    for (const type of SHIPPED_DATABASE_TYPES.filter((candidate) => !declaring.includes(candidate))) {
      expect(consoleTextByteLimit(type)).toBeUndefined();
      expect(statementRefusal("x".repeat(10_000), type)).toBeUndefined();
    }
    expect(consoleTextByteLimit()).toBeUndefined();
    expect(statementRefusal("FLUSHALL")).toBeUndefined();
  });

  test("answers the row's own sentence, handing it the text as written", () => {
    const seen: string[] = [];
    remove = installStandInVocabulary({
      refuse: (text) => {
        seen.push(text);
        return text.includes("FORBIDDEN") ? REFUSAL : undefined;
      },
    });
    expect(statementRefusal(" FORBIDDEN\n", STAND_IN_TYPE)).toBe(REFUSAL);
    expect(statementRefusal("allowed", STAND_IN_TYPE)).toBeUndefined();
    expect(seen).toEqual([" FORBIDDEN\n", "allowed"]);
  });

  test("checks the bound before the row's refusal, which never reads an oversize text", () => {
    const seen: string[] = [];
    remove = installStandInVocabulary({
      maxTextBytes: 8,
      refuse: (text) => {
        seen.push(text);
        return undefined;
      },
    });
    expect(consoleTextByteLimit(STAND_IN_TYPE)).toBe(8);
    expect(statementRefusal("123456789", STAND_IN_TYPE)).toBe(
      "The statement is 9 bytes in UTF-8, over the 8-byte limit for this connection type. Shorten it to run it.",
    );
    expect(statementRefusal("12345678", STAND_IN_TYPE)).toBeUndefined();
    expect(seen).toEqual(["12345678"]);
  });

  test("a row with a bound and no refusal sends every text within the bound", () => {
    remove = installStandInVocabulary({ maxTextBytes: 4 });
    expect(statementRefusal("abcd", STAND_IN_TYPE)).toBeUndefined();
  });

  test("counts UTF-8 bytes: an accent is two, an emoji four, a lone surrogate three", () => {
    expect(consoleTextOverLimit("é".repeat(4), 7)).toBe(
      "The statement is 8 bytes in UTF-8, over the 7-byte limit for this connection type. Shorten it to run it.",
    );
    expect(consoleTextOverLimit("é".repeat(4), 8)).toBeUndefined();
    expect(consoleTextOverLimit("\u{1F600}\u{1F600}", 8)).toBeUndefined();
    expect(consoleTextOverLimit("\u{1F600}\u{1F600}", 7)).toContain("8 bytes");
    expect(consoleTextOverLimit("\ud800", 2)).toContain("3 bytes");
    expect(consoleTextOverLimit("€", 2)).toContain("3 bytes");
  });

  test("counts what Buffer.byteLength counts", () => {
    for (const text of ["", "ascii", "çğış", "日本語", "\u{1F600} ok", "\ud800x", "x\udc00", "a߿bࠀc"]) {
      const bytes = Buffer.byteLength(text, "utf8");
      expect(consoleTextOverLimit(text, bytes)).toBeUndefined();
      if (bytes > 0) expect(consoleTextOverLimit(text, bytes - 1)).toContain(`${bytes} bytes`);
    }
  });

  test("never quotes the text it refuses", () => {
    expect(consoleTextOverLimit("SECRET-TEXT", 3)).not.toContain("SECRET");
  });
});

/**
 * Qdrant's row (vector-family spec 6.7): the provider's own guard.ts decides, a v1 request only reads, so no
 * operation asks, the row keeps every statement from the AI analysis, and the editor refuses what guard.ts refuses,
 * before the lexer, past the dialect's own byte bound.
 */
describe("the qdrant row", () => {
  const READ = 'POST /collections/docs/points/scroll\n{"limit": 5, "with_payload": true}';
  const WRITE = 'PUT /collections/docs/points\n{"points": [{"id": 1, "vector": [0.1, 0.2]}]}';

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.qdrant;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    // guard.ts answers the route's class, and no class a v1 route has is a destructive operation.
    expect(row?.read(READ)).toEqual(["read"]);
    expect(row?.operations.has("read")).toBe(false);
    expect(rowAsks(READ, "qdrant")).toBe(false);
    expect(row?.typedConfirmation).toBeUndefined();
  });

  test("keeps every statement from the AI analysis (vector-family spec 4.4)", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.qdrant?.safetyAnalysis).toBe(false);
    expect(vocabularySendsToModel("qdrant")).toBe(false);
  });

  test("refuses with guard.ts's verdict, by reference, and declares the dialect's byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.qdrant?.refuse).toBe(qdrantRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.qdrant?.maxTextBytes).toBe(QDRANT_CONSOLE.maxTextBytes);
    expect(consoleTextByteLimit("qdrant")).toBe(1_048_576);
    expect(statementRefusal(WRITE, "qdrant")).toBe(qdrantRefusal(WRITE));
    expect(statementRefusal(WRITE, "qdrant")).toBeDefined();
    expect(statementRefusal(READ, "qdrant")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before guard.ts reads it", () => {
    const over = `# ${"x".repeat(QDRANT_CONSOLE.maxTextBytes)}\n${READ}`;
    expect(statementRefusal(over, "qdrant")).toContain(`over the ${QDRANT_CONSOLE.maxTextBytes}-byte limit`);
  });
});

/**
 * Oxia's row (SB2-4.2; O10, C17): the provider's own guard.ts reads the text with the parser the provider runs, v1
 * only reads, so nothing asks, the row keeps every statement from the AI analysis, and the editor refuses what
 * guard.ts refuses, past the dialect's own byte bound.
 */
describe("the oxia row", () => {
  const READ = "get /a";
  const WRITE = "put /a b";

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.oxia;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations).toBe(OXIA_DESTRUCTIVE_OPERATIONS);
    expect(row?.operations.size).toBe(0);
    expect(row?.read).toBe(readOxiaOperations);
    expect(row?.read(READ)).toEqual(["get"]);
    expect(rowAsks(READ, "oxia")).toBe(false);
    expect(row?.typedConfirmation).toBeUndefined();
  });

  test("never reads a key spelled like SQL as SQL", () => {
    expect(isDangerousQuery("get /delete/from", "oxia")).toBe(false);
    expect(isDangerousQuery("list --key-min /drop/table --key-max /drop/tablf", "oxia")).toBe(false);
    // A shell-escaped quote a SQL span reader would read as an unterminated string, and prompt on (the oxia
    // module's `readsSqlText: false`): the SQL half answers true, the oxia row false.
    const escapedQuote = "get /it\\'s";
    expect(isDangerousQuery(escapedQuote, "postgres")).toBe(true);
    expect(isDangerousQuery(escapedQuote, "oxia")).toBe(false);
  });

  test("keeps every statement from the AI analysis (SEC-05)", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.oxia?.safetyAnalysis).toBe(false);
    expect(vocabularySendsToModel("oxia")).toBe(false);
  });

  test("refuses a write with guard.ts's browser sentence, by reference, and declares the dialect's byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.oxia?.refuse).toBe(oxiaRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.oxia?.maxTextBytes).toBe(OXIA_MAX_TEXT_BYTES);
    expect(consoleTextByteLimit("oxia")).toBe(65_536);
    expect(oxiaRefusal(WRITE)).toBeDefined();
    expect(statementRefusal(WRITE, "oxia")).toBe(oxiaRefusal(WRITE));
    expect(statementRefusal(READ, "oxia")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before guard.ts reads it", () => {
    const over = `get /${"x".repeat(OXIA_MAX_TEXT_BYTES - 4)}`;
    expect(Buffer.byteLength(over, "utf8")).toBe(OXIA_MAX_TEXT_BYTES + 1);
    expect(statementRefusal(over, "oxia")).toContain(`over the ${OXIA_MAX_TEXT_BYTES}-byte limit`);
  });
});

/**
 * Milvus's row (vector-family spec 5.7, E10): the provider's own guard.ts decides, a v1 request only reads, so no
 * operation asks, the row keeps every statement from the AI analysis, and the editor refuses what guard.ts refuses,
 * before the lexer, past the dialect's own byte bound.
 */
describe("the milvus row", () => {
  const READ = 'POST /v2/vectordb/entities/query\n{"collectionName": "docs_int64", "filter": "seq > 1", "limit": 5}';
  const WRITE = 'POST /v2/vectordb/entities/insert\n{"collectionName": "docs_int64", "data": [{"seq": 1}]}';

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.milvus;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    // guard.ts answers the route's class, and no class a v1 route has is a destructive operation.
    expect(row?.read(READ)).toEqual(["read"]);
    expect(row?.operations.has("read")).toBe(false);
    expect(rowAsks(READ, "milvus")).toBe(false);
    expect(row?.typedConfirmation).toBeUndefined();
  });

  test("keeps every statement from the AI analysis", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.milvus?.safetyAnalysis).toBe(false);
    expect(vocabularySendsToModel("milvus")).toBe(false);
  });

  test("refuses with guard.ts's verdict, by reference, and declares the dialect's byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.milvus?.refuse).toBe(milvusRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.milvus?.maxTextBytes).toBe(MILVUS_CONSOLE.maxTextBytes);
    expect(consoleTextByteLimit("milvus")).toBe(1_048_576);
    expect(statementRefusal(WRITE, "milvus")).toBe(milvusRefusal(WRITE));
    expect(statementRefusal(WRITE, "milvus")).toBeDefined();
    expect(statementRefusal(READ, "milvus")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before guard.ts reads it", () => {
    const over = `# ${"x".repeat(MILVUS_CONSOLE.maxTextBytes)}\n${READ}`;
    expect(statementRefusal(over, "milvus")).toContain(`over the ${MILVUS_CONSOLE.maxTextBytes}-byte limit`);
  });
});

/**
 * InfluxDB's row (SPEC 5.7, I17): the browser-safe InfluxQL policy decides, an allowed statement only reads, so no
 * operation asks, the row keeps every statement from the AI analysis, and the editor refuses what the policy refuses,
 * past the dialect's own byte bound. `influxdb3` has no row: its text is SQL, and the SQL half of the gate reads it.
 */
describe("the influxdb row", () => {
  const READ = "SELECT mean(temp) FROM home WHERE time > now() - 1h GROUP BY time(5m)";

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    expect(row?.read(READ)).toEqual([]);
    expect(rowAsks(READ, "influxdb")).toBe(false);
    expect(row?.typedConfirmation).toBeUndefined();
  });

  test("keeps every statement from the AI analysis, because a statement carries tag values and filters", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb?.safetyAnalysis).toBe(false);
    expect(vocabularySendsToModel("influxdb")).toBe(false);
  });

  test("refuses with the policy's verdict, by reference, and declares the 65,536-byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb?.refuse).toBe(influxqlRefusal);
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb?.maxTextBytes).toBe(INFLUXQL_MAX_TEXT_BYTES);
    expect(consoleTextByteLimit("influxdb")).toBe(65_536);
  });

  test("refuses DROP DATABASE before the run with the policy's sentence", () => {
    const refusal = statementRefusal("DROP DATABASE x", "influxdb");
    expect(refusal).toBe(influxqlRefusal("DROP DATABASE x"));
    expect(refusal).toBe(INFLUXQL_POLICY_SENTENCES.notARead("DROP"));
  });

  test.each([
    ["a regex holding an escaped slash", "SELECT * FROM x WHERE a =~ /a\\/b/"],
    ["a string holding a backslash-escaped quote", "SELECT 'it\\'s' FROM x"],
  ])("sends %s with no operation and no prompt, where a SQL span reader would misread it", (_label, text) => {
    expect(statementRefusal(text, "influxdb")).toBeUndefined();
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb?.read(text)).toEqual([]);
    expect(rowAsks(text, "influxdb")).toBe(false);
  });

  test("refuses a text one byte past the bound before the policy reads it", () => {
    const over = `${READ} -- ${"x".repeat(INFLUXQL_MAX_TEXT_BYTES)}`.slice(0, INFLUXQL_MAX_TEXT_BYTES + 1);
    expect(new TextEncoder().encode(over).length).toBe(65_537);
    expect(statementRefusal(over, "influxdb")).toBe(
      "The statement is 65537 bytes in UTF-8, over the 65536-byte limit for this connection type. Shorten it to run it.",
    );
  });

  test("influxdb3 has no row: its text is SQL, so the SQL half of the gate reads it", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.influxdb3).toBeUndefined();
    expect(readsSqlText("influxdb3")).toBe(true);
    expect(statementRefusal("DROP TABLE home", "influxdb3")).toBeUndefined();
  });
});

/**
 * Kubernetes's row: the console's own parser reads the text, so what the editor refuses and what the provider
 * refuses are one parse; v1 only reads, so nothing asks; no statement is posted for an AI analysis.
 */
describe("the kubernetes row", () => {
  const READ = "kubectl get pods -n shop";
  const WRITE = "kubectl delete pod web -n shop";

  test("decides alone, names no destructive operation and asks about no read", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.kubernetes;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    expect(row?.read(READ)).toEqual([]);
    expect(rowAsks(WRITE, "kubernetes")).toBe(false);
    expect(isDangerousQuery("kubectl get configmap drop-table -n delete", "kubernetes")).toBe(false);
    expect(vocabularySendsToModel("kubernetes")).toBe(false);
  });

  test("refuses with the console parser's sentence, by reference, and declares the dialect's byte bound", () => {
    expect(NON_SQL_DESTRUCTIVE_VOCABULARY.kubernetes?.refuse).toBe(kubectlRefusal);
    expect(consoleTextByteLimit("kubernetes")).toBe(KUBECTL_MAX_TEXT_BYTES);
    expect(statementRefusal(WRITE, "kubernetes")).toBe(kubectlRefusal(WRITE));
    expect(statementRefusal(WRITE, "kubernetes")).toContain("it is not read-only");
    expect(statementRefusal("kubectl get pods --token=abc", "kubernetes")).toBe(
      "The flag --token is refused: the connection decides this. Nothing was sent.",
    );
    expect(statementRefusal(READ, "kubernetes")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before the parser reads it", () => {
    const over = `${READ} # ${"x".repeat(KUBECTL_MAX_TEXT_BYTES)}`.slice(0, KUBECTL_MAX_TEXT_BYTES + 1);
    expect(statementRefusal(over, "kubernetes")).toBe(
      "The statement is 65537 bytes in UTF-8, over the 65536-byte limit for this connection type. Shorten it to run it.",
    );
  });
});

/**
 * Firestore's row (Firestore spec 3.2): the S3 and Kubernetes model. The console's own guard reads the text with the
 * parser the provider runs, so what is refused and what runs are one parse; a statement only reads, so nothing asks,
 * and no statement is posted for an AI analysis because a statement names collections, ids and values.
 */
describe("the firestore row", () => {
  const READ = 'db.collection("users").where("age", ">=", 18).limit(10)';
  const WRITE = 'db.collection("users").doc("alice").set({ age: 31 })';

  test("decides alone, names no destructive operation, asks about nothing and keeps statements from the AI analysis", () => {
    const row = NON_SQL_DESTRUCTIVE_VOCABULARY.firestore;
    expect(row?.decidesAlone).toBe(true);
    expect(row?.operations.size).toBe(0);
    expect(row?.read(READ)).toEqual([]);
    expect(row?.read(WRITE)).toEqual([]);
    expect(rowAsks(WRITE, "firestore")).toBe(false);
    expect(isDangerousQuery('db.collection("drop").where("delete", "==", "truncate")', "firestore")).toBe(false);
    expect(vocabularySendsToModel("firestore")).toBe(false);
  });

  test("refuses with the console guard's own sentence and declares the 65536-byte bound", () => {
    // The editor's bound is the lexer's own constant, so the two cannot drift; the literal pins spec 8.2's 64 KiB.
    expect(consoleTextByteLimit("firestore")).toBe(FIRESTORE_LIMITS.maxConsoleBytes);
    expect(consoleTextByteLimit("firestore")).toBe(65536);
    expect(statementRefusal(WRITE, "firestore")).toBe(firestoreRefusal(WRITE) ?? undefined);
    expect(statementRefusal(WRITE, "firestore")).toContain("Studio is read-only for Firestore in this version");
    expect(statementRefusal(READ, "firestore")).toBeUndefined();
  });

  test("refuses a text one byte past the bound before the guard reads it", () => {
    const over = `${READ} // ${"x".repeat(65536)}`.slice(0, 65537);
    expect(statementRefusal(over, "firestore")).toBe(
      "The statement is 65537 bytes in UTF-8, over the 65536-byte limit for this connection type. Shorten it to run it.",
    );
  });
});

describe("a type outside the union (FND-1)", () => {
  // Each reader reads the row through the type-id check: `undefined` keeps the no-connection reading its docblock
  // states, a type id reads its row or none, and anything else is refused by name, so a prototype key never reaches an
  // `Object.prototype` member and a value that only spells a type id through coercion never reads that type's row.
  const READERS: readonly (readonly [string, (databaseType: DatabaseType | undefined) => unknown])[] = [
    ["typeStatementLanguageRow", (type) => typeStatementLanguageRow(type)],
    ["vocabularyTypedConfirmation", (type) => vocabularyTypedConfirmation(type, "del /App/ --prefix")],
    ["vocabularySendsToModel", (type) => vocabularySendsToModel(type)],
    ["consoleTextByteLimit", (type) => consoleTextByteLimit(type)],
    ["statementRefusal", (type) => statementRefusal("FLUSHALL", type)],
  ];
  const ROWS = READERS.flatMap(([reader, read]) =>
    OUTSIDE_THE_UNION.map(([label, value]) => [reader, label, read, value] as const),
  );

  test.each(ROWS)("%s refuses %s by name", (_reader, _label, read, value) => {
    expect(refusalThrownBy(() => read(value as DatabaseType))).toEqual(refusalOf(value));
  });

  test("with no type at all, each keeps the no-connection reading", () => {
    expect(READERS.map(([reader, read]) => [reader, read(undefined)])).toEqual([
      ["typeStatementLanguageRow", null],
      ["vocabularyTypedConfirmation", undefined],
      ["vocabularySendsToModel", true],
      ["consoleTextByteLimit", undefined],
      ["statementRefusal", undefined],
    ]);
  });

  test("a type id with no row reads none, and one with a row reads it", () => {
    expect(READERS.map(([reader, read]) => [reader, read("postgres")])).toEqual([
      ["typeStatementLanguageRow", null],
      ["vocabularyTypedConfirmation", undefined],
      ["vocabularySendsToModel", true],
      ["consoleTextByteLimit", undefined],
      ["statementRefusal", undefined],
    ]);
    expect(rowAsks("FLUSHALL", "redis")).toBe(true);
    expect(vocabularyTypedConfirmation("etcd", "del /App/ --prefix")).toEqual(
      etcdTypedConfirmation("del /App/ --prefix"),
    );
  });
});

describe("the browser's gate on an engine's catalog entry", () => {
  test("the browser's gate compiles a package engine's row from its entry's confirmation part", () => {
    const planted = plantedGateCatalog();
    const entry = planted.entry("language");
    const server = readingOfRecord(planted.record("language"));
    // The row's loosening claims count as the entry's grants grant them: the register row reviewed the language data.
    expect([entry.grants.decidesAlone, entry.grants.readsSqlText]).toEqual([true, false]);

    const row = browserGate.engineStatementLanguageRow(entry);
    if (row === null) throw new Error("a package engine whose entry carries a confirmation part has no row");
    expect(Object.isFrozen(row)).toBe(true);
    expect(browserGate.engineStatementLanguageRow(entry)).toBe(row);
    expect([row.operations.size, row.decidesAlone, row.safetyAnalysis, rowTextByteLimit(row)]).toEqual([
      0,
      true,
      false,
      4096,
    ]);

    const over = "x".repeat(4097);
    for (const statement of ["SELECT 1", "DELETE FROM t", "", "x".repeat(4096), over]) {
      const at = statement.slice(0, 20);
      expect([at, row.read(statement)]).toEqual([at, []]);
      expect([at, entryIsDangerousQuery(statement, entry)]).toEqual([at, statementAsks(statement, server)]);
      expect([at, entryHasUnreadableRun(statement, entry)]).toEqual([at, unreadableRun(statement, server)]);
      expect([at, browserGate.statementRefusal(statement, entry)]).toEqual([at, rowRefusal(server.row, statement)]);
      expect([at, browserGate.vocabularyTypedConfirmation(entry, statement)]).toEqual([at, undefined]);
    }
    // Every statement within the bound runs, as the server's verdict says, and the bound refuses past it.
    expect(["SELECT 1", "DELETE FROM t", ""].map((statement) => entryIsDangerousQuery(statement, entry))).toEqual([
      false,
      false,
      false,
    ]);
    expect(browserGate.statementRefusal(over, entry)).toBe(consoleTextOverLimit(over, 4096));
    expect(browserGate.consoleTextByteLimit(entry)).toBe(rowTextByteLimit(server.row));
    expect(browserGate.vocabularySendsToModel(entry)).toBe(false);
    expect(server.row?.safetyAnalysis).toBe(false);
  });

  test("an engine with no granted language is read by Studio's default", () => {
    const planted = plantedGateCatalog();
    for (const role of ["languageNoRow", "sql"] as const) {
      const entry = planted.entry(role);
      const server = readingOfRecord(planted.record(role));
      const reading = readingOfEngine(entry);
      expect([role, reading.grammar, reading.grants.reviewedGrammar]).toEqual([role, null, false]);
      for (const statement of ["SELECT 1", "DELETE FROM t", "", "SELECT 'abc"]) {
        const at = [role, statement];
        expect([...at, entryIsDangerousQuery(statement, entry)]).toEqual([...at, true]);
        expect([...at, entryIsDangerousQuery(statement, entry)]).toEqual([...at, statementAsks(statement, server)]);
        expect([...at, entryHasUnreadableRun(statement, entry)]).toEqual([...at, false]);
        expect([...at, entryHasUnreadableRun(statement, entry)]).toEqual([...at, unreadableRun(statement, server)]);
      }
    }
    // The language engine's row is still read for what restricts: its bound refuses past 4,096 bytes, as on the server.
    const languageNoRow = planted.entry("languageNoRow");
    const over = "x".repeat(4097);
    expect(browserGate.statementRefusal(over, languageNoRow)).toBe(consoleTextOverLimit(over, 4096));
    expect(browserGate.statementRefusal(over, languageNoRow)).toBe(
      rowRefusal(planted.record("languageNoRow").statementLanguageRow, over),
    );
    expect(browserGate.engineStatementLanguageRow(planted.entry("sql"))).toBeNull();
  });

  test("a code row is read from the table on each call and a row compiled from an entry once per entry", () => {
    const catalog = bundledClientCatalog();
    const standIn = servedEngine(catalog, STAND_IN_TYPE);
    expect(browserGate.engineStatementLanguageRow(standIn)).toBeNull();
    const remove = installStandInVocabulary({ maxTextBytes: 8 });
    try {
      // Installed after a first read of the same entry, the code row is read.
      expect(browserGate.engineStatementLanguageRow(standIn)).toBe(
        NON_SQL_DESTRUCTIVE_VOCABULARY[STAND_IN_TYPE] as DestructiveVocabulary,
      );
      expect(browserGate.consoleTextByteLimit(standIn)).toBe(8);
    } finally {
      remove();
    }
    expect(browserGate.engineStatementLanguageRow(standIn)).toBeNull();

    // The bundled entry carrying a confirmation part: compiled once per entry object.
    const declaring = catalog.engines.filter((engine) => engine.client.languageConfirmation !== null);
    expect(declaring.length).toBeGreaterThan(0);
    for (const entry of declaring) {
      const row = browserGate.engineStatementLanguageRow(entry);
      expect(row).not.toBeNull();
      expect(browserGate.engineStatementLanguageRow(entry)).toBe(row);
      const again = servedEngine(bundledClientCatalog(), entry.id);
      const other = browserGate.engineStatementLanguageRow(again);
      expect(other).not.toBe(row);
      expect([entry.id, other?.decidesAlone, rowTextByteLimit(other ?? null)]).toEqual([
        entry.id,
        row?.decidesAlone,
        rowTextByteLimit(row),
      ]);
    }
  });

  test("an entry carrying a confirmation part for an id Studio holds a code row for is refused as a host defect, by name", () => {
    const standIn = servedEngine(bundledClientCatalog(), STAND_IN_TYPE);
    const crafted = {
      ...standIn,
      client: {
        ...standIn.client,
        languageConfirmation: { name: ACME_LANGUAGE_DATA.name, confirmation: ACME_LANGUAGE_DATA.confirmation },
      },
    };
    // Without a code row, the part compiles.
    expect(browserGate.engineStatementLanguageRow(crafted)?.decidesAlone).toBe(true);
    const remove = installStandInVocabulary({});
    try {
      expect(() => browserGate.engineStatementLanguageRow(crafted)).toThrow(
        `The engine "${STAND_IN_TYPE}" declares its statement language as data and Studio also holds a code row for it: a host defect`,
      );
      expect(() => entryIsDangerousQuery("SELECT 1", crafted)).toThrow(
        `The engine "${STAND_IN_TYPE}" declares its statement language as data`,
      );
    } finally {
      remove();
    }
  });
});
