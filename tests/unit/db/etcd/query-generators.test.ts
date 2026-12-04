/**
 * etcd's generator cases, moved out of the shared test tests/unit/lib/query-generators.test.ts with their titles,
 * describe paths, inputs and assertions kept: describe "etcd tree click (#1089)", describe "etcd tree click on a group
 * this connection reads in part (#1089 4.7)", describe "etcd Generate Command (#1089 6.4)", describe "quoteIdentifier,
 * quoteObjectPath and generateCountQuery on an etcd path (#1089)", and, out of describe "the generator scope moves no
 * other engine's text (#1089)", "the census covers every shipped engine but etcd, whose text the scope does move" with
 * the describe's `scope`. The parts of that file the cases read are copied as it writes them: `makeCaps`,
 * `sampleColumns`, `etcdCaps`, `ETCD_PARSE_LIMITS`, `etcdCommand` and `etcdBytes`. The rules over every engine stay in
 * the shared file: the scope's reach is held by describe "the generator scope moves no text but a dialect row's
 * (#1089)" over every shipped engine, and a dialect row's dispatch by the LibreDB, S3 and kubectl dialect titles. Until
 * etcd's switch, the scope's hand-off to a dialect row that reads it is held here alone, since only etcd's generator
 * reads it. etcd's switch removes tests/unit/db/etcd/ whole and names each title here in its case table.
 */
import { describe, expect, test } from "bun:test";
import { generateSelectQuery, generateTableQuery, quoteIdentifier, quoteObjectPath } from "@/lib/query-generators";
// The whole module, for `generateCountQuery`, as the shared file reads it.
import * as generators from "@/lib/query-generators";
import { SHIPPED_DATABASE_TYPES } from "@/lib/db/compatibility";
import type { ObjectReadRange, ProviderCapabilities } from "@/lib/db/types";
import type { ColumnSchema } from "@/lib/types";
import { DEFAULT_QUERY_LIMIT } from "@/lib/db/utils/query-limiter";
import { type EtcdCommand, type EtcdParseLimits, parseEtcdCommand } from "@/lib/db/providers/keyvalue/etcd/commands";
import { ETCD_READ_BOUNDS } from "@/lib/db/providers/keyvalue/etcd/execute";
import { assessCommand } from "@/lib/db/providers/keyvalue/etcd/guard";
import { EtcdProvider } from "@/lib/db/providers/keyvalue/etcd/index";
import { censusConnection } from "../../../helpers/census-connection";
import { generatorEngine } from "../../../helpers/generator-engine";

function makeCaps(overrides: Partial<ProviderCapabilities> = {}): ProviderCapabilities {
  return {
    queryLanguage: "sql",
    supportsExplain: true,
    supportsExternalQueryLimiting: true,
    supportsInlineRowEdit: true,
    supportsMaintenance: true,
    maintenanceOperations: [],
    supportsConnectionString: true,
    defaultPort: 5432,
    schemaRefreshPattern: "CREATE|ALTER|DROP|TRUNCATE",
    ...overrides,
  };
}

const sampleColumns: ColumnSchema[] = [
  { name: "id", type: "integer", nullable: false, isPrimary: true },
  { name: "name", type: "varchar(255)", nullable: false, isPrimary: false },
];

// ============================================================================
// etcd (#1089): the tree click reads the group
// ============================================================================

/** The real provider's declaration: its constructor validates and opens nothing (#1089 3.1). */
const etcdCaps = new EtcdProvider(censusConnection("etcd")).getCapabilities();

/** The bounds the provider parses a command under (keyvalue/etcd/index.ts `parseLimits`), at a 30 s query timeout. */
const ETCD_PARSE_LIMITS: EtcdParseLimits = {
  maxLimit: DEFAULT_QUERY_LIMIT,
  txnRangeLimit: ETCD_READ_BOUNDS.firstPageSize,
  maxCommandTimeoutMs: 30_000,
  maxWatchWindowMs: 30_000 - ETCD_READ_BOUNDS.watchMarginMs,
};

/** The command the provider's own parser reads from `text`, which is what the provider runs (#1089 5.1). */
function etcdCommand(text: string): EtcdCommand {
  const parsed = parseEtcdCommand(text, ETCD_PARSE_LIMITS);
  if (!parsed.ok) throw new Error(`the provider refuses ${JSON.stringify(text)}: ${parsed.refusal.message}`);
  return parsed.parsed.command;
}

const etcdBytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("etcd tree click (#1089)", () => {
  test("a click on a group reads 50 keys of its prefix, as one get the provider's parser reads as is", () => {
    const text = generateTableQuery(["/app/config/*"], generatorEngine("etcd"), etcdCaps);
    expect(text).toBe("get /app/config/ --prefix --limit=50");
    const command = etcdCommand(text);
    expect(command).toMatchObject({ kind: "get", key: etcdBytes("/app/config/"), prefix: true, limit: 50 });
    expect(assessCommand(command).class).toBe("read");
    // The control: the same path on a JSON engine with no dialect is the MongoDB `find` an etcd connection
    // would have been sent without the arm, so the text above is the arm's own.
    const mongodb = makeCaps({ queryLanguage: "json", containerLevels: [] });
    expect(JSON.parse(generateTableQuery(["/app/config/*"], generatorEngine("mongodb"), mongodb))).toMatchObject({
      operation: "find",
    });
  });

  test("only a name that ends in /* loses its star; any other segment is the prefix as it stands", () => {
    expect(generateTableQuery(["orders"], generatorEngine("etcd"), etcdCaps)).toBe("get orders --prefix --limit=50");
    expect(generateTableQuery(["/app/*x"], generatorEngine("etcd"), etcdCaps)).toBe(
      "get '/app/*x' --prefix --limit=50",
    );
    // A star that does not follow a "/" is part of the prefix, quoted, and never read as a glob.
    expect(generateTableQuery(["orders*"], generatorEngine("etcd"), etcdCaps)).toBe(
      "get 'orders*' --prefix --limit=50",
    );
    expect(generateTableQuery(["/app/"], generatorEngine("etcd"), etcdCaps)).toBe("get /app/ --prefix --limit=50");
    // The object's own segment, whatever path it is handed, as the other key-value arms read it.
    expect(generateTableQuery(["app", "/orders/*"], generatorEngine("etcd"), etcdCaps)).toBe(
      "get /orders/ --prefix --limit=50",
    );
  });

  test.each([
    ["a space", "/my app/", "get '/my app/' --prefix --limit=50"],
    ["a single quote", "/it's/", "get '/it'\\''s/' --prefix --limit=50"],
    ["a double quote", '/say "hi"/', `get '/say "hi"/' --prefix --limit=50`],
    ["a line feed", "/a\nb/", "get '/a\nb/' --prefix --limit=50"],
    ["a #", "/a#b/", "get '/a#b/' --prefix --limit=50"],
    ["a $", "/$HOME/", "get '/$HOME/' --prefix --limit=50"],
  ])(
    "a prefix holding %s is quoted by the command line's rule and reads back as the same bytes",
    (_label, prefix, expected) => {
      const text = generateTableQuery([`${prefix}*`], generatorEngine("etcd"), etcdCaps);
      expect(text).toBe(expected);
      expect(etcdCommand(text)).toMatchObject({ kind: "get", key: etcdBytes(prefix), prefix: true, limit: 50 });
    },
  );

  test("a prefix that begins with - is written after --, with the flags before it", () => {
    const text = generateTableQuery(["-app/*"], generatorEngine("etcd"), etcdCaps);
    expect(text).toBe("get --prefix --limit=50 -- -app/");
    expect(etcdCommand(text)).toMatchObject({ kind: "get", key: etcdBytes("-app/"), prefix: true, limit: 50 });
  });

  test("a prefix holding a carriage return is read through a txn, whose Go quoting spells it, with no --limit", () => {
    const text = generateTableQuery(["/a\rb/*"], generatorEngine("etcd"), etcdCaps);
    // The command line has no spelling for a carriage return: the editor ends a line at it (lexer.ts quoteWord).
    expect(text).toBe('txn\n\nget "/a\\rb/" --prefix\n\n');
    const command = etcdCommand(text);
    expect(command).toMatchObject({ kind: "txn", compares: [], failure: [] });
    const success = command.kind === "txn" ? command.success : [];
    expect(success).toHaveLength(1);
    expect(success[0]).toMatchObject({ kind: "get", key: etcdBytes("/a\rb/"), prefix: true, fromKey: false });
    expect(success[0]?.kind === "get" ? success[0].limit : "not a get").toBeUndefined();
    expect(assessCommand(command).class).toBe("read");
  });
});

describe("etcd tree click on a group this connection reads in part (#1089 4.7)", () => {
  test("reads the first piece the listing names, and writes each further piece as a commented read", () => {
    const readRanges = [{ key: "/config/a" }, { prefix: "/config/b/" }, { start: "/config/c", end: "/config/e" }];
    const text = generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps, [], { readRanges });
    expect(text).toBe(
      [
        "get /config/a --limit=50",
        "",
        "# get /config/b/ --prefix --limit=50",
        "",
        "# get /config/c /config/e --limit=50",
      ].join("\n"),
    );
    // What runs is the first piece alone: the other pieces are comment lines.
    expect(etcdCommand(text)).toMatchObject({ kind: "get", key: etcdBytes("/config/a"), prefix: false, limit: 50 });
    // The control: the same group with no pieces reads its whole prefix.
    expect(generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps, [], {})).toBe(
      "get /config/ --prefix --limit=50",
    );
  });

  test("a piece's member of another arm present with no value reads as absent, so the arm its values name is written", () => {
    // The tree answer check admits each of these pieces (docs/providers/CONTRACT.md, clause C-62).
    const readRanges = [
      { key: undefined, prefix: "/config/b/" },
      { key: undefined, prefix: undefined, start: "/config/c", end: "/config/e" },
      { key: "/config/a", prefix: undefined, start: undefined, end: undefined },
    ] as unknown as readonly ObjectReadRange[];
    expect(generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps, [], { readRanges })).toBe(
      [
        "get /config/b/ --prefix --limit=50",
        "",
        "# get /config/c /config/e --limit=50",
        "",
        "# get /config/a --limit=50",
      ].join("\n"),
    );
  });

  test("a piece that begins with - is written after --, and one holding a carriage return through a txn", () => {
    const text = generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps, [], {
      readRanges: [{ start: "-a", end: "-b" }, { key: "/config/a\rb" }],
    });
    expect(text).toBe(["get --limit=50 -- -a -b", "", "# txn", "#", '# get "/config/a\\rb"', "#", "#"].join("\n"));
    expect(etcdCommand(text)).toMatchObject({ kind: "get", key: etcdBytes("-a"), rangeEnd: etcdBytes("-b") });
  });

  test("a first piece holding a carriage return is a closed txn, so the commented piece below it stays a comment", () => {
    const text = generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps, [], {
      readRanges: [{ prefix: "/config/a\r/" }, { key: "/config/b" }],
    });
    expect(text).toBe(["txn", "", 'get "/config/a\\r/" --prefix', "", "", "# get /config/b --limit=50"].join("\n"));
    const command = etcdCommand(text);
    expect(command.kind === "txn" ? [command.success.length, command.failure.length] : []).toEqual([1, 0]);
  });

  test("a group whose every readable piece is bounded by a key that is not UTF-8 text gets a note and no read", () => {
    const text = generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps, [], { readRanges: [] });
    expect(text).toBe(
      '# No read is written for "/config/*": each part of it this connection may read starts or ends at a key that is not UTF-8 text.',
    );
    expect(text.split("\n").every((line) => line.startsWith("#"))).toBe(true);
  });

  /**
   * JSON quoting, which names the group in the note, keeps a line or paragraph separator raw, and Monaco offers to
   * remove either from the text the moment it lands, after which the note would name another group; so the note
   * writes each as its escape, as the forms' Go quoting does (#1089 6.4).
   */
  test.each([
    ["a line separator", "/ls\u2028here/*", '"/ls\\u2028here/*"'],
    ["a paragraph separator", "/ps\u2029here/*", '"/ps\\u2029here/*"'],
    ["a carriage return", "/cr\rhere/*", '"/cr\\rhere/*"'],
  ])(
    "the note for such a group whose name holds %s spells it as an escape, in the click and Generate Command",
    (_label, group, quoted) => {
      const note = `# No read is written for ${quoted}: each part of it this connection may read starts or ends at a key that is not UTF-8 text.`;
      expect(generateTableQuery([group], generatorEngine("etcd"), etcdCaps, [], { readRanges: [] })).toBe(note);
      expect(
        generateSelectQuery([group], [], generatorEngine("etcd"), etcdCaps, { readRanges: [], readOnly: true }),
      ).toBe(note);
      const generated = generateSelectQuery([group], [], generatorEngine("etcd"), etcdCaps, { readRanges: [] });
      expect(generated.split("\n")[0]).toBe(note);
      expect(generated).not.toMatch(/[\r\u2028\u2029]/);
      // The quoted name reads back as the group's own.
      expect(JSON.parse(quoted)).toBe(group);
    },
  );
});

describe("etcd Generate Command (#1089 6.4)", () => {
  test("opens the click's read on its first line and every other form as a comment below it", () => {
    const text = generateSelectQuery(["/app/config/*"], [], generatorEngine("etcd"), etcdCaps);
    expect(text).toBe(
      [
        "get /app/config/ --prefix --limit=50",
        "",
        "# put /app/config/example value",
        "",
        "# del /app/config/example",
        "",
        "# watch /app/config/ --prefix",
        "",
        "# txn",
        '# create("/app/config/example") = "0"',
        "#",
        "# put /app/config/example value",
        "#",
        "# get /app/config/example",
      ].join("\n"),
    );
    // Running the whole buffer runs the read, so a write needs an edit first.
    const command = etcdCommand(text);
    expect(command).toMatchObject({ kind: "get", key: etcdBytes("/app/config/"), prefix: true, limit: 50 });
    expect(assessCommand(command).class).toBe("read");
    // The control: the same call on a JSON engine with no dialect is the MongoDB `find` an etcd connection
    // would have been handed without the arm, so the text above is the arm's own.
    const mongodb = makeCaps({ queryLanguage: "json", containerLevels: [] });
    expect(JSON.parse(generateSelectQuery(["/app/config/*"], [], generatorEngine("mongodb"), mongodb))).toMatchObject({
      operation: "find",
    });
  });

  test("a group's columns never reach the text: they are the fixed shape of a get row", () => {
    expect(generateSelectQuery(["/app/config/*"], sampleColumns, generatorEngine("etcd"), etcdCaps)).toBe(
      generateSelectQuery(["/app/config/*"], [], generatorEngine("etcd"), etcdCaps),
    );
  });

  test("on a read-only connection it writes the click's read alone, with its pieces, and no other form (E6)", () => {
    const scope = { readRanges: [{ key: "/config/a" }, { prefix: "/config/b/" }], readOnly: true };
    const text = generateSelectQuery(["/config/*"], [], generatorEngine("etcd"), etcdCaps, scope);
    expect(text).toBe(generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps, [], scope));
    expect(text).toBe(["get /config/a --limit=50", "", "# get /config/b/ --prefix --limit=50"].join("\n"));
    // The control: the same group on a read-write connection carries the other forms.
    expect(
      generateSelectQuery(["/config/*"], [], generatorEngine("etcd"), etcdCaps, { ...scope, readOnly: false }),
    ).toContain("# put /config/example value");
    expect(generateSelectQuery(["/config/*"], [], generatorEngine("etcd"), etcdCaps, { readOnly: true })).toBe(
      "get /config/ --prefix --limit=50",
    );
  });

  test("for a user who is not root, the first line reads the readable piece and the forms follow the pieces", () => {
    const text = generateSelectQuery(["/config/*"], [], generatorEngine("etcd"), etcdCaps, {
      readRanges: [{ key: "/config/a" }, { prefix: "/config/b/" }],
    });
    expect(text.split("\n").slice(0, 5)).toEqual([
      "get /config/a --limit=50",
      "",
      "# get /config/b/ --prefix --limit=50",
      "",
      "# put /config/example value",
    ]);
  });

  test("a prefix that begins with - writes no watch, which no spelling of it parses, and puts its keys after --", () => {
    const text = generateSelectQuery(["-app/*"], [], generatorEngine("etcd"), etcdCaps);
    expect(text).toBe(
      [
        "get --prefix --limit=50 -- -app/",
        "",
        "# put -- -app/example value",
        "",
        "# del -- -app/example",
        "",
        "# txn",
        '# create("-app/example") = "0"',
        "#",
        "# put -- -app/example value",
        "#",
        "# get -- -app/example",
      ].join("\n"),
    );
    expect(text).not.toContain("watch");
  });

  test("a prefix holding a carriage return reads through a txn and writes the txn template alone among the forms", () => {
    const text = generateSelectQuery(["/a\rb/*"], [], generatorEngine("etcd"), etcdCaps);
    expect(text).toBe(
      [
        "txn",
        "",
        'get "/a\\rb/" --prefix',
        "",
        "",
        "# txn",
        '# create("/a\\rb/example") = "0"',
        "#",
        '# put "/a\\rb/example" value',
        "#",
        '# get "/a\\rb/example"',
      ].join("\n"),
    );
  });

  test("a group with no piece to read writes the note, then the other forms, on a read-write connection", () => {
    const text = generateSelectQuery(["/config/*"], [], generatorEngine("etcd"), etcdCaps, { readRanges: [] });
    expect(text.split("\n")[0]).toStartWith("# No read is written for");
    expect(text).toContain("# put /config/example value");
  });
});

describe("the generator scope moves no other engine's text (#1089)", () => {
  const scope = { readRanges: [{ key: "k" }, { prefix: "p/" }], readOnly: true };

  test("the census covers every shipped engine but etcd, whose text the scope does move", () => {
    expect(SHIPPED_DATABASE_TYPES).toContain("etcd");
    expect(generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps, [], scope)).not.toBe(
      generateTableQuery(["/config/*"], generatorEngine("etcd"), etcdCaps),
    );
  });
});

/**
 * The helpers with no etcd arm, on an etcd connection (#1089, section 3.3), pinned rather than given one: each
 * answers the JSON arm's spelling, the name as it is, and no caller an etcd connection reaches sends what they
 * answer to etcd. `POST /api/db/profile` refuses the dialect before its SQL branch (tests/unit/db/etcd/profile-route.test.ts),
 * both row menus withhold Generate Test Data and Count on a group, and no etcd kind declares row writes, so the
 * import dialog offers none. `generateCountQuery` answers `null` before its JSON arm, because `offersCountQuery`
 * refuses a dialect row that writes its own generators (held over every engine in tests/unit/lib/table-count.test.ts,
 * describe "editable count queries (#702)").
 */
describe("quoteIdentifier, quoteObjectPath and generateCountQuery on an etcd path (#1089)", () => {
  test("answer a group's name as it is, where the SQL arm would quote it, and write no count", () => {
    expect(quoteIdentifier("/app/config/*", generatorEngine("etcd"), etcdCaps)).toBe("/app/config/*");
    // An etcd path is one segment, the group, so the join is the group itself (R-13).
    expect(quoteObjectPath(["/app/config/*"], generatorEngine("etcd"), etcdCaps)).toBe("/app/config/*");
    expect(generators.generateCountQuery(["/app/config/*"], generatorEngine("etcd"), etcdCaps)).toBeNull();
    // The control: the SQL helper quotes the same name, so the answers above are the JSON arm's.
    expect(quoteIdentifier("/app/config/*", generatorEngine("postgres"), makeCaps())).toBe('"/app/config/*"');
    expect(quoteObjectPath(["/app/config/*"], generatorEngine("postgres"), makeCaps())).toBe('"/app/config/*"');
  });
});
