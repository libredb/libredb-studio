/**
 * SQLite's SQL grammar, as Studio reads its statement text: the manifest's grammar facts compiled by the SDK's grammar
 * compiler (`grammarFromFacts`, the function Studio composes every engine's grammar row with) and read by Studio's own
 * span reader (`readSqlSpan`), both from `@libredb/provider-sdk/sql`. Ported by title from SQLite's grammar and declared
 * fact cases in Studio's tree (tests/unit/db/sqlite/sql-grammar.test.ts and declared-facts.test.ts at the parent of the
 * switch), each over the compiled grammar in place of Studio's resolved row; the readers that cut and bound a statement
 * (`readStatementEnd`, `applyQueryLimit`) and the confirmation gate stay Studio's, over this grammar.
 *
 * SQLite readings Studio's statement readers were shaped by, moved here from their comments: on 2026-10-27 SQLite
 * 3.53.4 refused `TABLE`, which is why the manifest's read query forms leave it out; SQLite accepts `window` as a bare
 * table alias, and on 3.51 `SELECT product_id, orders.note FROM products for, orders` is a legal cross join whose
 * `note` comes from `orders`, so a word after a table name may be an alias with the FROM list still going on after it;
 * a `--` comment does not end at a bare carriage return here, as it does on PostgreSQL, SQL Server and DuckDB, so `FROM
 * products -- x` followed by a carriage return and `, orders` reads one table; and `LIMIT 0, 50` is a page of one
 * table, the form MySQL spells.
 *
 * Further readings Studio's statement guard and row editor were shaped by: a `$tag$` run is a bind parameter followed
 * by ordinary code, so a `;` written inside one really ends the statement; `#` prefixes a bind variable; `REPLACE INTO`
 * leads a statement; `pragma_query_only(0)` is the setter form of a pragma as a table-valued function; a bound written
 * where the grammar does not take it answers `near "LIMIT": syntax error`; `REAL` is 64 bits and the declared types are
 * advisory affinities; on 2026-08-25 a second `bun:sqlite` read-write open of a WAL file this process already held
 * opened and wrote, since SQLite takes its file locks per transaction rather than at open; and on macOS `bun:sqlite`
 * loads Apple's `/usr/lib/libsqlite3.dylib` rather than Bun's own amalgamation (oven-sh/bun#16717), so no measurement
 * of this package's covers that build.
 */
import { describe, expect, test } from "bun:test";
import {
  type BlockCommentGrammar,
  type BracketGrammar,
  grammarFromFacts,
  hasUnterminatedSpan,
  readSqlSpan,
  type SqlGrammar,
} from "@libredb/provider-sdk/sql";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;
const facts = engine?.sqlText?.grammar;
if (facts === undefined || facts === null) throw new Error("The manifest states no SQL grammar.");
/** SQLite's grammar, compiled from its manifest's facts as Studio compiles it. */
const SQLITE: SqlGrammar = grammarFromFacts(facts);
/** The grammar of each engine a test row names: SQLite's, the one engine this package serves. */
const GRAMMARS: Readonly<Record<"sqlite", SqlGrammar>> = { sqlite: SQLITE };
const grammarOf = (type: "sqlite"): SqlGrammar => GRAMMARS[type];

/** The kind and text of the span starting at `index`. */
function spanOf(sql: string, index = 0, grammar?: SqlGrammar): string | null {
  const span = readSqlSpan(sql, index, grammar);
  return span === null ? null : `${span.kind}|${sql.slice(index, span.end)}`;
}

describe("resolveSqlGrammar", () => {
  // The SQLite amalgamation classifies `#` as `CC_VARALPHA` (a bind-variable prefix, so code) and opens comments on
  // `--` and `/*`.
  test.each<["sqlite", "comment" | "code"]>([["sqlite", "code"]])("%s reads `#` as %s", (type, hash) => {
    expect(grammarOf(type).hash).toBe(hash);
  });

  test.each<"sqlite">(["sqlite"])("%s does not read `q'…'` as a literal", (type) => {
    expect(grammarOf(type).alternateQuoting).toBe(false);
  });

  // The amalgamation classifies `[` as `CC_QUOTE2`, "`[...]` style quoted ids", the Microsoft-style form.
  test.each<["sqlite", BracketGrammar]>([["sqlite", "quoted-identifier"]])("%s reads `[…]` as %s", (type, bracket) => {
    expect(grammarOf(type).bracket).toBe(bracket);
  });

  // The amalgamation's tokenizer (`case CC_SLASH`) scans for the first `*/` with no depth count at all.
  test.each<["sqlite", BlockCommentGrammar]>([["sqlite", "flat"]])(
    "%s closes a block comment the %s way",
    (type, blockComment) => {
      expect(grammarOf(type).blockComment).toBe(blockComment);
    },
  );

  // SQLite answers `//` with 'near "/": syntax error'.
  test.each<["sqlite", boolean]>([["sqlite", false]])("%s reads `//` as a line comment: %s", (type, doubleSlash) => {
    expect(grammarOf(type).doubleSlashComment).toBe(doubleSlash);
  });
});

describe("script", () => {
  test.each<"sqlite">(["sqlite"])("%s reads a trigger body", (type) => {
    // A trigger cut at its inner `;` was "incomplete input" on SQLite 3.50.4.
    expect(grammarOf(type).script).toEqual({ blocks: "trigger-body", separatorLine: null, unit: "statement" });
  });
});

describe("readSqlSpan", () => {
  describe("a named dialect decides where a block comment ends", () => {
    const NESTED = "/* a /* b */ c */ SELECT 1";

    test.each<[string, SqlGrammar]>([["sqlite", SQLITE]])(
      "a flat grammar (%s) closes it at the first delimiter",
      (_label, grammar) => {
        expect(spanOf(NESTED, 0, grammar)).toBe("block-comment|/* a /* b */");
      },
    );
  });

  test("a bracket name whose doubled bracket swallows its closer is read as unterminated, so Studio's gate asks", () => {
    // The shared name reading honours SQL Server's doubled `]` for SQLite's bracket form too: the escape swallows the
    // real closer, so the run never ends. SQLite itself rejects the text either way.
    expect(hasUnterminatedSpan("SELECT [a]] FROM t", SQLITE)).toBe(true);
    expect(hasUnterminatedSpan("SELECT [a] FROM t", SQLITE)).toBe(false);
  });
});

describe("SQLite's declared facts", () => {
  test("sqlite states its grammar, with the confirmation forms of the INSERTs that replace rows", () => {
    expect(SQLITE.hash).toBe("code");
    expect(SQLITE.bracket).toBe("quoted-identifier");
    expect(SQLITE.script.blocks).toBe("trigger-body");
    // OR REPLACE is the one conflict algorithm that deletes a row already there; OR ROLLBACK, OR ABORT, OR FAIL and OR
    // IGNORE leave it (SQLite reference, "The ON CONFLICT Clause").
    expect(SQLITE.confirmForms).toEqual([
      ["REPLACE", "INTO"],
      ["INSERT", "OR", "REPLACE"],
    ]);
    expect(SQLITE.confirmCodeForms).toBeUndefined();
  });
});
