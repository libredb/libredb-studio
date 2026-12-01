/**
 * ClickHouse's SQL text, as the readers of its statements read it: ClickHouse's cases moved out of the shared tests
 * tests/unit/sql/grammar.test.ts, tests/unit/sql/statement-splitter.test.ts, tests/components/QuerySafetyDialog.test.tsx,
 * tests/unit/lib/query-events/redact.test.ts (with its redaction vector, from
 * tests/fixtures/governance/redaction-vectors.json), tests/unit/lib/agent/plan-draft-dialect.test.ts,
 * tests/unit/sql-completions.test.ts and tests/unit/db/destructive-commands.test.ts, each with its title, describe
 * path, inputs and assertions kept. The rules over every grammar stay in those files, on planted grammar facts.
 * ClickHouse's switch removes tests/unit/db/clickhouse/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type * as Monaco from "monaco-editor";
import type { BlockCommentGrammar, BracketGrammar } from "@libredb/provider-sdk/sql";
import { DEFAULT_SQL_GRAMMAR } from "@libredb/provider-sdk/sql";
import { readPlanStatement } from "@/lib/agent/plan-draft";
import { sqlGrammarFor } from "@/lib/db/sql-grammar";
import { rowNamesAsked } from "@/lib/db/statement-language-row";
import {
  registerSQLCompletionProvider as registerWithRow,
  type SchemaCompletionCache,
} from "@/lib/editor/sql-completions";
import { redactStatement } from "@/lib/query-events/redact";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import { isMultiStatement, splitStatements } from "@/lib/sql/statement-splitter";
import type { DatabaseType } from "@/lib/types";
import { isDangerousQuery, typeStatementLanguageRow } from "../../../helpers/browser-gate-by-type";
import { BUNDLED_FENCE_TAGS, bundledDraftConnection } from "../../../helpers/bundled-fence-tags";

describe("resolveSqlGrammar", () => {
  // - ClickHouse: `#` and `#!` open a line comment (ClickHouse syntax reference).
  test.each<[DatabaseType, "comment" | "code"]>([["clickhouse", "comment"]])("%s reads `#` as %s", (type, hash) => {
    expect(resolveSqlGrammar(type).hash).toBe(hash);
  });

  test.each<DatabaseType>(["clickhouse"])("%s does not read `q'…'` as a literal", (type) => {
    expect(resolveSqlGrammar(type).alternateQuoting).toBe(false);
  });

  // - ClickHouse: `[…]` is an array literal or a subscript, it NESTS, and it has
  //   no doubling escape; identifiers there are quoted with backticks or double
  //   quotes (`identifier.ts` falls back to the standard form for it). So the two
  //   readings are mutually exclusive rather than two spellings of one rule.
  test.each<[DatabaseType, BracketGrammar]>([["clickhouse", "subscript"]])("%s reads `[…]` as %s", (type, bracket) => {
    expect(resolveSqlGrammar(type).bracket).toBe(bracket);
  });

  // - ClickHouse: C-style comments can be nested (ClickHouse SQL syntax
  //   reference, which gives a nested example).
  test.each<[DatabaseType, BlockCommentGrammar]>([["clickhouse", "nesting"]])(
    "%s closes a block comment the %s way",
    (type, blockComment) => {
      expect(resolveSqlGrammar(type).blockComment).toBe(blockComment);
    },
  );

  //  - `clickhouse` (26.7.1, over HTTP): `SELECT 1 AS a // note; SELECT 999`
  //    answers `1` with no error, while `SELECT 1; DROP TABLE nope` is refused with
  //    "Syntax error (Multi-statements are not allowed)" - so the `;` was inside the
  //    comment rather than ignored. `SELECT 1 AS a // note\n, 2 AS b` answers TWO
  //    columns, so the run ends at the NEWLINE: it is a LINE comment, not a
  //    to-end-of-input one. Unlike CQL, end of input closes it (`SELECT 1 AS a //
  //    note` answers 1).
  test.each<[DatabaseType, boolean]>([["clickhouse", true]])(
    "%s reads `//` as a line comment: %s",
    (type, doubleSlashComment) => {
      expect(resolveSqlGrammar(type).doubleSlashComment).toBe(doubleSlashComment);
    },
  );
});

describe("script", () => {
  test.each<DatabaseType>(["clickhouse"])("%s keeps the default: every code `;` ends a statement", (type) => {
    expect(resolveSqlGrammar(type).script).toEqual(DEFAULT_SQL_GRAMMAR.script);
  });
});

describe("splitStatements: a `//` comment hides the boundary where the dialect has one", () => {
  const CLICKHOUSE = resolveSqlGrammar("clickhouse");

  test.each<[string, ReturnType<typeof resolveSqlGrammar>]>([["clickhouse", CLICKHOUSE]])(
    "no bare DROP is manufactured on %s",
    (_label, grammar) => {
      const buffer = "SELECT id FROM probe.customers // note; DROP TABLE probe.customers";
      const result = splitStatements(buffer, grammar);

      expect(result.map((statement) => statement.sql)).toEqual([buffer]);
      expect(isMultiStatement(buffer, grammar)).toBe(false);
    },
  );
});

describe("isDangerousQuery", () => {
  // ClickHouse 26.7.1 answers 1 for `SELECT 1 // note; DROP TABLE nope` while the bare
  // DROP is refused, so the `//` hid the `;` and the write.
  test.each<["clickhouse"]>([["clickhouse"]])(
    "stays silent on %s, where the destructive half is commented out",
    (type) => {
      expect(isDangerousQuery("SELECT 1 // note; DROP TABLE users", type)).toBe(false);
    },
  );

  // ClickHouse nests block comments, so a destructive statement after a nested comment
  // is the statement's code.
  test.each<["clickhouse"]>([["clickhouse"]])(
    "prompts on %s for a destructive statement a nested comment hid",
    (type) => {
      const query = "/* outer /* inner */ still a note */ DROP TABLE users";

      expect(isDangerousQuery(query, type)).toBe(true);
    },
  );
});

describe("redactStatement", () => {
  // The redaction vector of tests/fixtures/governance/redaction-vectors.json, its input, statement and fingerprint
  // written here as data.
  test("clickhouse: a SQL engine without an established name quote masks every quoted run", () => {
    const vector = {
      engine: "clickhouse" as DatabaseType,
      form: "quoted-name",
      input: "SELECT \"user\", count() FROM events WHERE kind = 'click' // by hour\nFORMAT JSON",
      statement: "SELECT ?, count() FROM events WHERE kind = ? ? FORMAT JSON",
      statement_fingerprint: "117b6528106d645dc91dee4b6f21255d2b1f10f193bb306ee96bbeefa89eca35",
    };
    expect(vector.statement_fingerprint).toBe(createHash("sha256").update(vector.statement, "utf8").digest("hex"));
    expect(redactStatement(vector.input, vector.engine)).toEqual({
      statement: vector.statement,
      statement_fingerprint: vector.statement_fingerprint,
    });
  });
});

describe("the unfenced cut reads the connection's own dialect", () => {
  // ClickHouse first, because there the whole line is not merely one statement to the
  // splitter but a statement the server runs: measured on 26.7.1,
  // `SELECT 1 AS a // note; SELECT 999` answers `1` with no error, while
  // `SELECT 1; DROP TABLE nope` is refused with "Multi-statements are not allowed".
  test("a `//` comment carrying a semicolon does not end the statement on ClickHouse", () => {
    const text = "SELECT count() FROM events // rows; not a second statement";

    expect(readPlanStatement(text, BUNDLED_FENCE_TAGS, bundledDraftConnection("clickhouse"))).toEqual({
      kind: "statement",
      sql: "SELECT count() FROM events // rows; not a second statement",
      tag: undefined,
    });
  });
});

/**
 * Registers the completion source on a type's row of Studio's grammar table, as tests/unit/sql-completions.test.ts
 * does.
 */
function registerSQLCompletionProvider(
  monaco: Parameters<typeof registerWithRow>[0],
  cache: SchemaCompletionCache,
  type?: DatabaseType,
): ReturnType<typeof registerWithRow> {
  return registerWithRow(monaco, cache, sqlGrammarFor(type));
}

/** The Monaco namespace the completion source registers on, as tests/unit/sql-completions.test.ts mocks it. */
function createMockMonaco() {
  let registeredProvider: {
    triggerCharacters: string[];
    provideCompletionItems: (
      model: Monaco.editor.ITextModel,
      position: Monaco.Position,
    ) => { suggestions: Monaco.languages.CompletionItem[] };
  } | null = null;

  const mockMonaco = {
    languages: {
      registerCompletionItemProvider: (_lang: string, provider: typeof registeredProvider) => {
        registeredProvider = provider;
        return {
          dispose: () => {
            registeredProvider = null;
          },
        };
      },
      CompletionItemKind: {
        Keyword: 17,
        Function: 1,
        Snippet: 27,
        Class: 5,
        Field: 3,
        Variable: 4,
      },
      CompletionItemInsertTextRule: {
        InsertAsSnippet: 4,
      },
    },
    _getProvider: () => registeredProvider,
  };

  return mockMonaco as unknown as typeof Monaco & { _getProvider: () => typeof registeredProvider };
}

/** A one-line model, as tests/unit/sql-completions.test.ts builds it. */
function createMockModel(lineContent: string, fullText?: string) {
  return {
    getWordUntilPosition: (position: { column: number }) => {
      const before = lineContent.substring(0, position.column - 1);
      const match = before.match(/(\w+)$/);
      return {
        word: match ? match[1] : "",
        startColumn: match ? position.column - match[1].length : position.column,
        endColumn: position.column,
      };
    },
    getLineContent: () => lineContent,
    getValue: () => fullText || lineContent,
    getOffsetAt: (position: { column: number }) => position.column - 1,
    getVersionId: () => 1,
  } as unknown as Monaco.editor.ITextModel;
}

function createPosition(line: number, col: number) {
  return { lineNumber: line, column: col } as Monaco.Position;
}

describe("Completion addresses outside the default container (#1397)", () => {
  /** The measured fixture of tests/unit/sql-completions.test.ts's describe of the same name. */
  function addressedCache(): SchemaCompletionCache {
    return {
      tableItems: [
        {
          label: "orders",
          labelLower: "orders",
          rowCount: 4,
          columnNames: "id",
          container: ["public"],
          segment: "orders",
          qualify: false,
        },
        {
          label: "regions",
          labelLower: "regions",
          columnNames: "id, name",
          container: ["sales"],
          segment: "regions",
          qualify: true,
        },
        {
          label: "Customers",
          labelLower: "customers",
          columnNames: "id",
          container: ["libredb_objects", "app"],
          segment: "Customers",
          qualify: true,
        },
      ],
      columnMap: new Map(),
      allColumns: new Map(),
    };
  }

  function complete(line: string, dialect?: Parameters<typeof registerSQLCompletionProvider>[2], fullText?: string) {
    const monaco = createMockMonaco();
    registerSQLCompletionProvider(monaco, addressedCache(), dialect);
    return monaco
      ._getProvider()!
      .provideCompletionItems(createMockModel(line, fullText), createPosition(1, line.length + 1)).suggestions;
  }

  test("a database qualifier works the same on MySQL and ClickHouse", () => {
    for (const dialect of ["clickhouse"] as const) {
      expect(complete("SELECT * FROM public.", dialect).map((item) => item.label)).toEqual(["orders"]);
    }
  });
});

describe("a code row's named operations (rowNamesAsked)", () => {
  test.each<["clickhouse"]>([["clickhouse"]])("answers false for %s, whose text a SQL reader reads", (type) => {
    // Not "safe": the type has no row in the table, because its statements are read by
    // the SQL half of the gate. A row here would be a second, weaker opinion.
    expect(rowNamesAsked(typeStatementLanguageRow(type), "DROP TABLE users")).toBe(false);
  });
});
