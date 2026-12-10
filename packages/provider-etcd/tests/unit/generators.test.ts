/**
 * What a tree click on an etcd group runs and what Generate Command writes (#1089, sections 6.4 and 10): the dialect's
 * two request functions the manifest names, called through the entry's function table with the arguments Studio hands
 * (`dialectRequestArguments`), which read a group's readable pieces and the connection's read-only mode from the scope
 * Studio hands. Every text is sent through the package's own parser, so "runs as is" and
 * "parses once uncommented" are tests and not claims, and through the SDK's answer check at the slot, as Studio's host
 * holds a request function's answer. The refresh pattern the manifest states is held to the same parser over one corpus,
 * which holds every one of those texts (#1089 6.2, section 10).
 *
 * The titles are etcd's cases of Studio's generator tests (tests/unit/db/etcd/query-generators.test.ts and
 * tests/unit/lib/etcd-generated-commands.test.ts at the parent of the move), their inputs and assertions kept; the
 * MongoDB controls and the helpers with no etcd arm (quoteIdentifier, quoteObjectPath, generateCountQuery) are Studio's.
 * Every character a request's text may not hold is written here as a \u escape.
 */
import { describe, expect, test } from "bun:test";
import {
  checkFunctionAnswer,
  type DialectRequestFunction,
  dialectRequestArguments,
  type ObjectReadRange,
} from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { type EtcdCommand, type EtcdParseLimits, parseEtcdCommand } from "../../src/commands";
import { ETCD_READ_BOUNDS } from "../../src/execute";
import { etcdSelectQuery, etcdTableQuery } from "../../src/generators";
import { assessCommand } from "../../src/guard";
import record from "../../src/index";

const TABLE_SLOT = "/editor/dialect/requestFunctions/table";
const SELECT_SLOT = "/editor/dialect/requestFunctions/select";

const sampleColumns = [
  { name: "id", type: "integer" },
  { name: "name", type: "varchar(255)" },
];

/** The bounds the record parses a command under at a 30 s call (provider.ts), the row limit Studio's default. */
const ETCD_PARSE_LIMITS: EtcdParseLimits = {
  maxLimit: 500,
  txnRangeLimit: ETCD_READ_BOUNDS.firstPageSize,
  maxCommandTimeoutMs: 30_000,
  maxWatchWindowMs: 30_000 - ETCD_READ_BOUNDS.watchMarginMs,
};

/** The command the record's parser reads from `text`, which is what the record runs (#1089 5.1). */
function etcdCommand(text: string): EtcdCommand {
  const parsed = parseEtcdCommand(text, ETCD_PARSE_LIMITS);
  if (!parsed.ok) throw new Error(`the provider refuses ${JSON.stringify(text)}: ${parsed.refusal.message}`);
  return parsed.parsed.command;
}

const etcdBytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/** `text` after the SDK's answer check at `slot`, as Studio's host reads a request function's answer. */
function held(slot: typeof TABLE_SLOT | typeof SELECT_SLOT, text: string | null): string {
  const verdict = checkFunctionAnswer(slot, text, []);
  if (verdict.kind !== "read") throw new Error(`the SDK refuses ${JSON.stringify(text)}: ${verdict.refusal}`);
  if (text === null) throw new Error("the function wrote no request");
  return text;
}

/** The function the manifest names at a request slot, from the entry's function table. */
function slotFunction(member: "table" | "select"): DialectRequestFunction {
  const name = manifest.engines[0].editor.dialect.requestFunctions?.[member];
  const found = name === undefined ? undefined : record.functions?.etcd?.[name];
  if (found === undefined) throw new Error(`the function table holds no ${member} request function`);
  return found as DialectRequestFunction;
}

/** A tree click on `path`, as Studio calls it: through the table, with the arguments it hands. */
const click = (path: readonly string[]): string =>
  held(TABLE_SLOT, slotFunction("table")(...dialectRequestArguments(path, [])));

/** Generate Command on `path`, as Studio calls it, with `columns` as the tree holds them. */
const generate = (path: readonly string[], columns: readonly { name: string; type: string }[] = []): string =>
  held(SELECT_SLOT, slotFunction("select")(...dialectRequestArguments(path, columns)));

/**
 * The scope Studio hands for a click or Generate Command on the group `name`: the group's readable pieces as the tree
 * listed them, none where `readRanges` is undefined, and the connection's read-only mode.
 */
const scoped = (name: string, readRanges: readonly ObjectReadRange[] | undefined, readOnly: boolean) =>
  dialectRequestArguments([name], [], {
    namesKey: false,
    ...(readRanges === undefined ? {} : { readRanges }),
    readOnly,
  });

/** A tree click on the group `name` over its readable pieces, as Studio calls it, held to the slot. */
const readOf = (name: string, readRanges: readonly ObjectReadRange[] | undefined): string =>
  held(TABLE_SLOT, slotFunction("table")(...scoped(name, readRanges, false)));

/** Generate Command on the group `name` over its readable pieces and the connection's read-only mode, held to the slot. */
const commandOf = (name: string, readRanges: readonly ObjectReadRange[] | undefined, readOnly = false): string =>
  held(SELECT_SLOT, slotFunction("select")(...scoped(name, readRanges, readOnly)));

describe("the dialect's request functions", () => {
  test("the manifest names the package's two request functions, and the dialect states no template", () => {
    expect(manifest.engines[0].editor.dialect.requestFunctions).toEqual({
      table: "etcdTableQuery",
      select: "etcdSelectQuery",
    });
    // The row leaves its templates and its count offer out, so it states neither (#3252).
    expect(Object.hasOwn(manifest.engines[0].editor.dialect, "generators")).toBe(false);
    expect(Object.hasOwn(manifest.engines[0].editor.dialect, "offersCountQuery")).toBe(false);
    expect(slotFunction("table")).toBe(etcdTableQuery);
    expect(slotFunction("select")).toBe(etcdSelectQuery);
  });

  test("a key the key browser names is read as the tree's group of that name, as the legacy generator read it", () => {
    const named = slotFunction("table")(
      ...dialectRequestArguments(["/app/config"], [], { namesKey: true, readOnly: false }),
    );
    expect(named).toBe(click(["/app/config"]));
    expect(named).toBe("get /app/config --prefix --limit=50");
  });
});

describe("the generator scope (#1089)", () => {
  const scope = { namesKey: false, readRanges: [{ key: "k" }, { prefix: "p/" }], readOnly: true };

  test("the scope Studio hands moves etcd's text: the click reads the pieces, and Generate Command writes no form that writes", () => {
    const table = slotFunction("table");
    const select = slotFunction("select");
    expect(table(...dialectRequestArguments(["/config/*"], [], scope))).not.toBe(
      table(...dialectRequestArguments(["/config/*"], [])),
    );
    expect(table(...dialectRequestArguments(["/config/*"], [], scope))).toBe(
      "get k --limit=50\n\n# get p/ --prefix --limit=50",
    );
    expect(select(...dialectRequestArguments(["/config/*"], [], scope))).toBe(
      "get k --limit=50\n\n# get p/ --prefix --limit=50",
    );
    // The read-only mode is the scope's alone: the same path and pieces on a connection that is not read-only write the
    // other forms below the read.
    expect(select(...dialectRequestArguments(["/config/*"], [], { ...scope, readOnly: false }))).toBe(
      [
        "get k --limit=50",
        "",
        "# get p/ --prefix --limit=50",
        "",
        "# put /config/example value",
        "",
        "# del /config/example",
        "",
        "# watch /config/ --prefix",
        "",
        "# txn",
        '# create("/config/example") = "0"',
        "#",
        "# put /config/example value",
        "#",
        "# get /config/example",
      ].join("\n"),
    );
    // A click writes no form that writes either way, so the read-only mode does not move it.
    expect(table(...dialectRequestArguments(["/config/*"], [], { ...scope, readOnly: false }))).toBe(
      table(...dialectRequestArguments(["/config/*"], [], scope)),
    );
  });
});

describe("etcd tree click (#1089)", () => {
  test("a click on a group reads 50 keys of its prefix, as one get the provider's parser reads as is", () => {
    const text = click(["/app/config/*"]);
    expect(text).toBe("get /app/config/ --prefix --limit=50");
    const command = etcdCommand(text);
    expect(command).toMatchObject({ kind: "get", key: etcdBytes("/app/config/"), prefix: true, limit: 50 });
    expect(assessCommand(command).class).toBe("read");
  });

  test("only a name that ends in /* loses its star; any other segment is the prefix as it stands", () => {
    expect(click(["orders"])).toBe("get orders --prefix --limit=50");
    expect(click(["/app/*x"])).toBe("get '/app/*x' --prefix --limit=50");
    // A star that does not follow a "/" is part of the prefix, quoted, and never read as a glob.
    expect(click(["orders*"])).toBe("get 'orders*' --prefix --limit=50");
    expect(click(["/app/"])).toBe("get /app/ --prefix --limit=50");
    // The object's own segment, whatever path it is handed, as the other key-value arms read it.
    expect(click(["app", "/orders/*"])).toBe("get /orders/ --prefix --limit=50");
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
      const text = click([`${prefix}*`]);
      expect(text).toBe(expected);
      expect(etcdCommand(text)).toMatchObject({ kind: "get", key: etcdBytes(prefix), prefix: true, limit: 50 });
    },
  );

  test("a prefix that begins with - is written after --, with the flags before it", () => {
    const text = click(["-app/*"]);
    expect(text).toBe("get --prefix --limit=50 -- -app/");
    expect(etcdCommand(text)).toMatchObject({ kind: "get", key: etcdBytes("-app/"), prefix: true, limit: 50 });
  });

  test("a prefix holding a carriage return is read through a txn, whose Go quoting spells it, with no --limit", () => {
    const text = click(["/a\rb/*"]);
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

  test.each([
    ["a tab", "/a\tb/", '"/a\\tb/"'],
    ["a NUL", "/a\u0000b/", '"/a\\x00b/"'],
    ["a DEL", "/a\u007fb/", '"/a\\x7fb/"'],
    ["a C1 control", "/a\u0085b/", '"/a\\u0085b/"'],
    ["a zero-width space, a format character", "/a\u200bb/", '"/a\\u200bb/"'],
    ["a right-to-left override, a format character", "/a\u202eb/", '"/a\\u202eb/"'],
  ])(
    "a prefix holding %s, which a request's text may not hold, is read through a txn whose Go quoting escapes it",
    (_label, prefix, quoted) => {
      // The SDK refuses a request's text holding such a character, so the command line's raw quoting is no spelling.
      const text = click([`${prefix}*`]);
      expect(text).toBe(`txn\n\nget ${quoted} --prefix\n\n`);
      const command = etcdCommand(text);
      expect(command.kind === "txn" ? command.success : []).toEqual([
        expect.objectContaining({ kind: "get", key: etcdBytes(prefix), prefix: true }),
      ]);
      const generated = generate([`${prefix}*`]);
      expect(etcdCommand(generated)).toEqual(command);
      expect(generated).not.toContain(prefix);
    },
  );
});

describe("etcd tree click on a group this connection reads in part (#1089 4.7)", () => {
  test("reads the first piece the listing names, and writes each further piece as a commented read", () => {
    const readRanges = [{ key: "/config/a" }, { prefix: "/config/b/" }, { start: "/config/c", end: "/config/e" }];
    const text = readOf("/config/*", readRanges);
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
    expect(readOf("/config/*", undefined)).toBe("get /config/ --prefix --limit=50");
  });

  test("a piece's member of another arm present with no value reads as absent, so the arm its values name is written", () => {
    const readRanges = [
      { key: undefined, prefix: "/config/b/" },
      { key: undefined, prefix: undefined, start: "/config/c", end: "/config/e" },
      { key: "/config/a", prefix: undefined, start: undefined, end: undefined },
    ] as unknown as readonly ObjectReadRange[];
    expect(readOf("/config/*", readRanges)).toBe(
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
    const text = readOf("/config/*", [{ start: "-a", end: "-b" }, { key: "/config/a\rb" }]);
    expect(text).toBe(["get --limit=50 -- -a -b", "", "# txn", "#", '# get "/config/a\\rb"', "#", "#"].join("\n"));
    expect(etcdCommand(text)).toMatchObject({ kind: "get", key: etcdBytes("-a"), rangeEnd: etcdBytes("-b") });
  });

  test("a first piece holding a carriage return is a closed txn, so the commented piece below it stays a comment", () => {
    const text = readOf("/config/*", [{ prefix: "/config/a\r/" }, { key: "/config/b" }]);
    expect(text).toBe(["txn", "", 'get "/config/a\\r/" --prefix', "", "", "# get /config/b --limit=50"].join("\n"));
    const command = etcdCommand(text);
    expect(command.kind === "txn" ? [command.success.length, command.failure.length] : []).toEqual([1, 0]);
  });

  test("a group whose every readable piece is bounded by a key that is not UTF-8 text gets a note and no read", () => {
    const text = readOf("/config/*", []);
    expect(text).toBe(
      '# No read is written for "/config/*": each part of it this connection may read starts or ends at a key that is not UTF-8 text.',
    );
    expect(text.split("\n").every((line) => line.startsWith("#"))).toBe(true);
  });

  /**
   * JSON quoting, which names the group in the note, keeps a line or paragraph separator raw, and Monaco offers to
   * remove either from the text the moment it lands, after which the note would name another group; so the note writes
   * each as its escape, as the forms' Go quoting does (#1089 6.4). A DEL, a C1 control and a format character, which
   * JSON also keeps raw and a request's text may not hold, are written the same way.
   */
  test.each([
    ["a line separator", "/ls\u2028here/*", '"/ls\\u2028here/*"'],
    ["a paragraph separator", "/ps\u2029here/*", '"/ps\\u2029here/*"'],
    ["a carriage return", "/cr\rhere/*", '"/cr\\rhere/*"'],
    ["a DEL", "/del\u007fhere/*", '"/del\\u007fhere/*"'],
    ["a format character", "/zw\u200bhere/*", '"/zw\\u200bhere/*"'],
  ])(
    "the note for such a group whose name holds %s spells it as an escape, in the click and Generate Command",
    (_label, group, quoted) => {
      const note = `# No read is written for ${quoted}: each part of it this connection may read starts or ends at a key that is not UTF-8 text.`;
      expect(readOf(group, [])).toBe(note);
      expect(commandOf(group, [], true)).toBe(note);
      const generated = commandOf(group, []);
      expect(generated.split("\n")[0]).toBe(note);
      expect(generated).not.toMatch(/[\r\u2028\u2029\u007f\u200b]/);
      // The quoted name reads back as the group's own.
      expect(JSON.parse(quoted)).toBe(group);
    },
  );
});

describe("etcd Generate Command (#1089 6.4)", () => {
  test("opens the click's read on its first line and every other form as a comment below it", () => {
    const text = generate(["/app/config/*"]);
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
  });

  test("a group's columns never reach the text: they are the fixed shape of a get row", () => {
    expect(generate(["/app/config/*"], sampleColumns)).toBe(generate(["/app/config/*"]));
  });

  test("on a read-only connection it writes the click's read alone, with its pieces, and no other form (E6)", () => {
    const readRanges = [{ key: "/config/a" }, { prefix: "/config/b/" }];
    const text = commandOf("/config/*", readRanges, true);
    expect(text).toBe(readOf("/config/*", readRanges));
    expect(text).toBe(["get /config/a --limit=50", "", "# get /config/b/ --prefix --limit=50"].join("\n"));
    // The control: the same group on a read-write connection carries the other forms.
    expect(commandOf("/config/*", readRanges, false)).toContain("# put /config/example value");
    expect(commandOf("/config/*", undefined, true)).toBe("get /config/ --prefix --limit=50");
  });

  test("for a user who is not root, the first line reads the readable piece and the forms follow the pieces", () => {
    const text = commandOf("/config/*", [{ key: "/config/a" }, { prefix: "/config/b/" }]);
    expect(text.split("\n").slice(0, 5)).toEqual([
      "get /config/a --limit=50",
      "",
      "# get /config/b/ --prefix --limit=50",
      "",
      "# put /config/example value",
    ]);
  });

  test("a prefix that begins with - writes no watch, which no spelling of it parses, and puts its keys after --", () => {
    const text = generate(["-app/*"]);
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
    const text = generate(["/a\rb/*"]);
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
    const text = commandOf("/config/*", []);
    expect(text.split("\n")[0]).toStartWith("# No read is written for");
    expect(text).toContain("# put /config/example value");
  });
});

// ============================================================================
// Every text through the parser (#1089 6.4, section 10)
// ============================================================================

/** A commented form written back as it runs: each `# ` line without its mark, and each `#` line blank. */
function uncomment(form: string): string {
  return form
    .split("\n")
    .map((line) => {
      if (line === "#") return "";
      if (!line.startsWith("# "))
        throw new Error(`a line of a commented form is not a comment: ${JSON.stringify(line)}`);
      return line.slice(2);
    })
    .join("\n");
}

/**
 * A generated text's parts (#1089 6.4): the read, every line before the first comment line, and the commented forms
 * below it, a blank line apart. A commented form holds no blank line, since a blank line of a form is written `#`; no
 * prefix below holds a newline followed by `#`, which would begin a line of the read with one.
 */
function partsOf(text: string): { readonly read: string; readonly forms: readonly string[] } {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => line.startsWith("#"));
  if (first < 0) return { read: text, forms: [] };
  return { read: lines.slice(0, first).join("\n"), forms: lines.slice(first).join("\n").split("\n\n") };
}

/** The prefixes of section 10's round trip: a space, both quote characters, a newline, a leading `-`, a `#` and a `$`. */
const PREFIXES: readonly (readonly [label: string, prefix: string])[] = [
  ["nothing to quote", "/app/config/"],
  ["a space", "/my app/"],
  ["a single quote", "/it's/"],
  ["a double quote", '/say "hi"/'],
  ["a newline", "/line\nbreak/"],
  ["a leading -", "-app/"],
  ["a #", "/a#b/"],
  ["a $", "/$HOME/"],
  ["a carriage return", "/cr\rhere/"],
  ["a line separator", "/ls\u2028here/"],
  ["a paragraph separator", "/ps\u2029here/"],
];

/**
 * What Studio's editor does not keep as the command line spells it: a carriage return, at which it ends a line, and a
 * line or paragraph separator, which Monaco offers to remove the moment the text lands, as an unusual line terminator;
 * accepting leaves a form that names other bytes. A generated text holds none of them as itself.
 */
const UNKEPT = /[\r\u2028\u2029]/;

const sampleKey = (prefix: string): string => `${prefix}example`;

describe("Generate Command runs its read as is, and each commented form parses once uncommented (#1089 6.4)", () => {
  test.each(PREFIXES)("a prefix holding %s", (_label, prefix) => {
    const text = generate([`${prefix}*`]);
    const { read, forms } = partsOf(text);
    expect(text).not.toMatch(UNKEPT);

    // The whole buffer runs the read, so a write needs an edit first.
    const whole = etcdCommand(text);
    expect(whole).toEqual(etcdCommand(read));
    expect(assessCommand(whole).class).toBe("read");
    if (UNKEPT.test(prefix)) {
      // No command-line spelling the editor keeps reads the character back, so the read is a txn's get, whose Go
      // quoting escapes it (lexer.ts quoteWord, quoteGoString).
      expect(whole).toMatchObject({ kind: "txn", compares: [], failure: [] });
      expect(whole.kind === "txn" ? whole.success : []).toEqual([
        expect.objectContaining({ kind: "get", key: etcdBytes(prefix), prefix: true }),
      ]);
    } else {
      expect(whole).toMatchObject({ kind: "get", key: etcdBytes(prefix), prefix: true, limit: 50 });
    }

    const commands = forms.map((form) => etcdCommand(uncomment(form)));
    const key = etcdBytes(sampleKey(prefix));
    const put = expect.objectContaining({ kind: "put", key, value: etcdBytes("value") });
    const get = expect.objectContaining({ kind: "get", key, prefix: false, fromKey: false });
    const txn = expect.objectContaining({
      kind: "txn",
      compares: [{ target: "create", key, operator: "=", operand: "0" }],
      success: [put],
      failure: [get],
    });
    const del = expect.objectContaining({ kind: "del", key, prefix: false, fromKey: false });
    const watch = expect.objectContaining({ kind: "watch", key: etcdBytes(prefix), prefix: true });
    if (UNKEPT.test(prefix)) expect(commands).toEqual([txn]);
    // The one form 6.4 does not write, left out: see the test below for why no spelling of it parses.
    else if (prefix.startsWith("-")) expect(commands).toEqual([put, del, txn]);
    else expect(commands).toEqual([put, del, watch, txn]);
    expect(commands.map((command) => assessCommand(command).class)).toEqual(
      commands.map((command) => (command.kind === "watch" ? "read" : "write")),
    );
  });

  test("a prefix that begins with - gets no # watch, because on watch no spelling of it parses", () => {
    // On `watch`, `--` introduces the command etcdctl runs for each event, which Studio refuses; without it, etcdctl
    // reads the prefix as a flag.
    for (const text of ["watch -- -app/ --prefix", "watch --prefix -- -app/", "watch -app/ --prefix"]) {
      expect(parseEtcdCommand(text, ETCD_PARSE_LIMITS).ok).toBe(false);
    }
    expect(generate(["-app/*"])).not.toContain("watch");
  });

  test("the read-only form is the read alone, with its pieces (E6)", () => {
    expect(partsOf(commandOf("/app/config/*", undefined, true))).toEqual({
      read: "get /app/config/ --prefix --limit=50",
      forms: [],
    });
  });
});

/** Pieces a user who is not root may read (#1089 4.7), one of each shape, over the same awkward text. */
const PIECES: readonly (readonly [label: string, piece: ObjectReadRange])[] = [
  ["a key", { key: "/config/a key" }],
  ["a prefix", { prefix: "/config/it's/" }],
  ["a range", { start: '/config/"a"', end: "/config/$b" }],
  ["a key that begins with -", { key: "-config" }],
  // "+" sorts before "-", so a range may end, and not start, at a key that begins with "-".
  ["a range whose end alone begins with -", { start: "+config", end: "-config" }],
  ["a prefix holding a newline", { prefix: "/config/new\nline/" }],
  ["a key holding a carriage return", { key: "/config/cr\rkey" }],
  ["a key holding a line separator", { key: "/config/ls\u2028key" }],
  ["a prefix holding a paragraph separator", { prefix: "/config/ps\u2029/" }],
];

/** What a piece's read reads: a get of its keys, as etcdctl reads the three shapes. */
function pieceRead(piece: ObjectReadRange) {
  if ("key" in piece)
    return expect.objectContaining({ kind: "get", key: etcdBytes(piece.key), prefix: false, fromKey: false });
  if ("prefix" in piece) return expect.objectContaining({ kind: "get", key: etcdBytes(piece.prefix), prefix: true });
  return expect.objectContaining({ kind: "get", key: etcdBytes(piece.start), rangeEnd: etcdBytes(piece.end) });
}

/** A piece's read runs as a get, or as a txn holding one where a key holds a character the editor does not keep. */
function expectReads(command: EtcdCommand, piece: ObjectReadRange): void {
  const keys = "key" in piece ? [piece.key] : "prefix" in piece ? [piece.prefix] : [piece.start, piece.end];
  if (keys.some((key) => UNKEPT.test(key))) {
    expect(command).toMatchObject({ kind: "txn", compares: [], failure: [] });
    expect(command.kind === "txn" ? command.success : []).toEqual([pieceRead(piece)]);
  } else {
    expect(command).toEqual(pieceRead(piece));
    expect(command.kind === "get" ? command.limit : undefined).toBe(50);
  }
  expect(assessCommand(command).class).toBe("read");
}

describe("the click reads each piece a user who is not root may read, as is or once uncommented (#1089 4.7, 6.4)", () => {
  test.each(PIECES)("the first piece, %s, runs, and the others parse once uncommented", (_label, first) => {
    const others = PIECES.map(([, piece]) => piece).filter((piece) => piece !== first);
    const text = readOf("/config/*", [first, ...others]);
    const { read, forms } = partsOf(text);
    expect(text).not.toMatch(UNKEPT);
    expectReads(etcdCommand(text), first);
    expect(etcdCommand(text)).toEqual(etcdCommand(read));
    expect(forms).toHaveLength(others.length);
    forms.forEach((form, index) => expectReads(etcdCommand(uncomment(form)), others[index]));
  });
});

/** The refresh pattern the manifest states (`editor.schemaRefresh`); a manifest that states none fails the case by name. */
function declaredRefreshPattern(): { readonly source: string; readonly flags: string } {
  const pattern = (manifest as unknown as ProviderManifest).engines[0]?.editor.schemaRefresh;
  if (pattern === undefined) throw new Error("The manifest states no refresh pattern (editor.schemaRefresh).");
  return pattern;
}

/** Whether Studio re-reads the tree after `text` ran: the pattern compiled from its source with its flag, as Studio does. */
const shouldRefreshSchema = (text: string, pattern: { readonly source: string; readonly flags: string }): boolean =>
  new RegExp(pattern.source, pattern.flags).test(text);

// ============================================================================
// The refresh corpus (#1089 6.2, section 10)
// ============================================================================

/** The command kinds whose run reloads the tree: a new or removed key can add or remove a prefix group or a lease. */
const REFRESHING: ReadonlySet<EtcdCommand["kind"]> = new Set(["put", "del", "txn", "lease-grant", "lease-revoke"]);

/**
 * Section 10's hand-written corpus, each text written plainly: the lines and leading tokens the command word may
 * follow (comment and blank lines, CRLF endings, a prompt, env, ETCDCTL_API=3, a path to etcdctl and
 * --command-timeout), commands that reload the tree and commands that do not, and keys named like a verb. A word
 * spelled in quotes, with an escape or across a line join is held to the parser by the refresh pattern's own
 * agreement corpus, in tests/unit/lexer.test.ts.
 */
const WRITTEN: readonly (readonly [label: string, text: string])[] = [
  ["a leading comment line", "# write it\nput /a b"],
  ["a comment line with leading whitespace", "   # write it\nput /a b"],
  ["blank lines and CRLF line endings before the command", "\r\n\r\n# note\r\n\r\ndel /a"],
  ["a leading etcdctl", "etcdctl put /a b"],
  ["a path-spelled etcdctl", "/usr/local/bin/etcdctl del /a"],
  ["a prompt", "$ etcdctl put /a b"],
  ["env and ETCDCTL_API=3", "env ETCDCTL_API=3 etcdctl put /a b"],
  ["--command-timeout=5s before the command word", "etcdctl --command-timeout=5s put /a b"],
  ["--command-timeout 5s before the command word", "--command-timeout 5s del /a"],
  ["--command-timeout=5s between lease and revoke", "lease --command-timeout=5s revoke 694d8147df1dc4c8"],
  ["--command-timeout 5s between lease and revoke", "lease --command-timeout 5s revoke 694d8147df1dc4c8"],
  ["a lease grant, whose lease the Leases folder shows", "lease grant 60"],
  ["a txn", 'txn\nmod("/a") > "0"\n\nput /a b\n\n'],
  ["a key named like a verb", "get /app/del"],
  ["a key named like Redis's verb", "get user:del"],
  ["a key named like a txn", "get /txn/x"],
  ["a key named like a lease grant", "get /lease/grant"],
  ["a commented write above a read", "# put /a b\nget /a"],
  ["a watch", "watch /app/ --prefix"],
  ["a lease keep-alive, which changes no key", "lease keep-alive --once 694d8147df1dc4c8"],
];

/**
 * Every Generate Command output of 6.4 as generated, and with each commented form uncommented as a whole,
 * every physical line of a form that spans lines included, and the read line removed.
 */
const GENERATED: readonly (readonly [label: string, text: string])[] = PREFIXES.flatMap(([label, prefix]) => {
  const text = generate([`${prefix}*`]);
  const { forms } = partsOf(text);
  const asGenerated: readonly [string, string] = [`Generate Command for a prefix holding ${label}, as generated`, text];
  const uncommented = forms.map((_form, index): readonly [string, string] => [
    `Generate Command for a prefix holding ${label}, its form ${index + 1} uncommented`,
    forms.map((other, at) => (at === index ? uncomment(other) : other)).join("\n\n"),
  ]);
  return [asGenerated].concat(uncommented);
});

describe("the refresh pattern matches exactly the texts that parse to a put, del, txn, lease grant or lease revoke", () => {
  test.each([...WRITTEN, ...GENERATED])("%s", (_label, text) => {
    const command = etcdCommand(text);
    expect(shouldRefreshSchema(text, declaredRefreshPattern())).toBe(REFRESHING.has(command.kind));
  });

  test("the corpus holds texts on both sides of the pattern, the generated writes among them", () => {
    const pattern = declaredRefreshPattern();
    const refreshing = [...WRITTEN, ...GENERATED].filter(([, text]) => shouldRefreshSchema(text, pattern));
    expect(refreshing.length).toBeGreaterThan(0);
    expect(refreshing.length).toBeLessThan(WRITTEN.length + GENERATED.length);
    expect(GENERATED.filter(([, text]) => shouldRefreshSchema(text, pattern)).length).toBeGreaterThan(0);
  });
});
