/**
 * An engine's editor completion table stated as data (editor.language.completionData): each rule the schema cannot
 * state, refused by its rule at its own pointer, by the manifest validator and by the completion entry's
 * `completionRefusals` alike, and the two rules only the validator can read (a table with no tokenizer beside it, and
 * an object kind the engine's model does not declare); and the object model's address name list, which names a name
 * list of the table writing every segment.
 *
 * Each case starts from one of the two planted tables (tests/helpers/planted-completions.ts), which the validator
 * admits, changes one thing, and asserts the exact refusal list. Text only, so every platform reaches the same step.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CompletionDataError,
  type CompletionRefusal,
  compileCompletions,
  completionRefusals,
} from "@libredb/provider-sdk/completion";
import {
  compileManifestValidator,
  type ManifestRefusal,
  refusalSentence,
  type SchemaRefusal,
} from "@libredb/provider-sdk/manifest";
import {
  commandCompletion,
  commandTokenizer,
  statementCompletion,
  statementTokenizer,
} from "../helpers/planted-completions";

const SCHEMA_BYTES = readFileSync(path.join(import.meta.dir, "../../src/manifest/manifest.schema.json"));
const validator = compileManifestValidator(SCHEMA_BYTES);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest each case bends into a shape a rule refuses.
type Json = Record<string, any>;

const LANGUAGE = "/engines/0/editor/language";
const DATA = `${LANGUAGE}/completionData`;

function refusalsFor(value: unknown): readonly ManifestRefusal[] {
  const verdict = validator.validate(value);
  return verdict.admitted ? [] : verdict.refusals;
}

/** An object kind `id` of the minimal fixture's shape, every member written out. */
function objectKind(id: string): Json {
  return {
    id,
    role: "relation",
    label: "Item",
    labelPlural: "Items",
    hasColumns: true,
    enumeratedBy: null,
    machineNames: null,
  };
}

/**
 * The minimal fixture whose one engine models the kinds `shelf` and `box` and writes its tabs in a language of its own
 * stating `table` beside `tokenizer`, after `change` (handed the table and the whole draft).
 */
function manifest(table: Json, tokenizer: Json, change: (data: Json, draft: Json) => void): Json {
  const draft = JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/minimal-manifest.json"), "utf8"));
  draft.calls.objects.tree = "offered";
  draft.engines[0].objects = {
    containerLevels: [{ id: "schema", label: "Schema", labelPlural: "Schemas" }],
    containerPathShapes: "exact",
    containerNameSpelling: null,
    objectKinds: [objectKind("shelf"), objectKind("box")],
    containersNameKinds: false,
    tablesAreDerivedGroupings: false,
    agentWalkScope: null,
    schemaDiffScope: null,
  };
  Object.assign(draft.engines[0].editor.language, {
    queryLanguage: "json",
    monacoId: "examplewords",
    tokenizerData: tokenizer,
    completionData: table,
  });
  change(draft.engines[0].editor.language.completionData, draft);
  return draft;
}

type Case = [name: string, planted: "statement" | "command", change: (data: Json) => void, refusal: CompletionRefusal];

const refused = (rule: CompletionRefusal["rule"], pointer: string): CompletionRefusal => ({ rule, pointer });

/** One manifest breaking one rule the entry and the validator both hold, each with its refusal under the table. */
const CASES: readonly Case[] = [
  [
    "both readers",
    "command",
    (data) => (data.positions = [{ states: ["root"], typed: { run: false }, offers: [{ words: "starts" }] }]),
    refused("completion-reader-count", ""),
  ],
  ["neither reader", "statement", (data) => delete data.positions, refused("completion-reader-count", "")],
  [
    "a command line's string arguments",
    "command",
    (data) => (data.arguments = [{ calls: ["open"], argument: 0, offers: [{ words: "starts" }] }]),
    refused("completion-arguments-reader", "/arguments"),
  ],
  [
    "a string argument offering an undeclared list",
    "statement",
    (data) => (data.arguments = [{ calls: ["open"], argument: 0, offers: [{ names: "nowhere" }] }]),
    refused("completion-list-undeclared", "/arguments/0/offers/0/names"),
  ],
  [
    "two word lists of one name",
    "statement",
    (data) => data.wordLists.push({ name: "keywords", kind: "keyword", words: ["X"] }),
    refused("completion-list-duplicate", "/wordLists/1/name"),
  ],
  [
    "a name list named as a word list",
    "statement",
    (data) => data.nameLists.push({ ...data.nameLists[0], name: "keywords" }),
    refused("completion-list-duplicate", "/nameLists/1/name"),
  ],
  [
    "a words offer of no word list",
    "statement",
    (data) => (data.positions[1].offers[1].words = "shelves"),
    refused("completion-list-undeclared", "/positions/1/offers/1/words"),
  ],
  [
    "a names offer of no name list",
    "statement",
    (data) => (data.positions[0].offers[0].names = "keywords"),
    refused("completion-list-undeclared", "/positions/0/offers/0/names"),
  ],
  [
    "a columns offer of no name list",
    "statement",
    (data) => (data.positions[1].offers[0].columns.of = "nowhere"),
    refused("completion-list-undeclared", "/positions/1/offers/0/columns/of"),
  ],
  [
    "starts of no word list",
    "command",
    (data) => (data.commandLine.starts = "boxes"),
    refused("completion-list-undeclared", "/commandLine/starts"),
  ],
  [
    "a positional of no name list",
    "command",
    (data) => (data.commandLine.commands[0].positional = "starts"),
    refused("completion-list-undeclared", "/commandLine/commands/0/positional"),
  ],
  [
    "a flag's names of no name list",
    "command",
    (data) => (data.commandLine.commands[1].flags[0].names = "nowhere"),
    refused("completion-list-undeclared", "/commandLine/commands/1/flags/0/names"),
  ],
  [
    "a global flag's names of no name list",
    "command",
    (data) => (data.commandLine.globalFlags[1].names = "nowhere"),
    refused("completion-list-undeclared", "/commandLine/globalFlags/1/names"),
  ],
  [
    "a position in no state",
    "statement",
    (data) => (data.positions[0].states[0] = "nowhere"),
    refused("completion-state-undeclared", "/positions/0/states/0"),
  ],
  [
    "a typed text open in no state",
    "statement",
    (data) => (data.positions[0].typed.open[0] = "nowhere"),
    refused("completion-state-undeclared", "/positions/0/typed/open/0"),
  ],
  [
    "a position in a nested state",
    "statement",
    (data) => data.positions[0].states.push("quoted"),
    refused("completion-state-shape", "/positions/0/states/1"),
  ],
  [
    "a typed text open in a main state",
    "statement",
    (data) => data.positions[0].typed.open.push("root"),
    refused("completion-state-shape", "/positions/0/typed/open/1"),
  ],
  [
    "segments all with no join",
    "statement",
    (data) => delete data.nameLists[0].join,
    refused("completion-join-shape", "/nameLists/0"),
  ],
  [
    "a join on one segment",
    "command",
    (data) => (data.nameLists[0].join = "/"),
    refused("completion-join-shape", "/nameLists/0/join"),
  ],
  [
    "a join on a list writing the object's name",
    "statement",
    (data) => (data.nameLists[0].segments = "name"),
    refused("completion-join-shape", "/nameLists/0/join"),
  ],
  [
    "two escapes of one character",
    "statement",
    (data) => data.nameLists[0].quote.escapes.push({ of: "]", as: "\\]" }),
    refused("completion-escape-twice", "/nameLists/0/quote/escapes/1"),
  ],
  [
    "an escape of a character the quote does not close on and no escape writes with",
    "statement",
    (data) => data.positions[1].offers[0].columns.quote.escapes.push({ of: "x", as: "xx" }),
    refused("completion-escape-twice", "/positions/1/offers/0/columns/quote/escapes/1/of"),
  ],
  [
    "two commands of one path",
    "command",
    (data) => data.commandLine.commands.push({ path: ["peek"], flags: [] }),
    refused("completion-command-duplicate", "/commandLine/commands/4/path"),
  ],
  [
    "a command whose path begins another's",
    "command",
    (data) => data.commandLine.commands.push({ path: ["boxctl"], flags: [] }),
    refused("completion-command-duplicate", "/commandLine/commands/4/path"),
  ],
  [
    "two flags of one name on a command",
    "command",
    (data) => data.commandLine.commands[1].flags.push({ name: "--max", takesValue: false }),
    refused("completion-command-duplicate", "/commandLine/commands/1/flags/3/name"),
  ],
  [
    "two global flags of one name",
    "command",
    (data) => data.commandLine.globalFlags.push({ name: "--zone", takesValue: false }),
    refused("completion-command-duplicate", "/commandLine/globalFlags/4/name"),
  ],
  [
    "closed values on a flag that takes no value",
    "command",
    (data) => (data.commandLine.commands[0].flags[0].values = ["x"]),
    refused("completion-flag-value-shape", "/commandLine/commands/0/flags/0/values"),
  ],
  [
    "names on a global flag that takes no value",
    "command",
    (data) => (data.commandLine.globalFlags[2].names = "boxes"),
    refused("completion-flag-value-shape", "/commandLine/globalFlags/2/names"),
  ],
  [
    "both closed values and names on a flag",
    "command",
    (data) => (data.commandLine.commands[1].flags[0].values = ["x"]),
    refused("completion-flag-value-shape", "/commandLine/commands/1/flags/0"),
  ],
];

function plantedOf(planted: Case[1]): { table: Json; tokenizer: Json } {
  return planted === "statement"
    ? { table: statementCompletion(), tokenizer: statementTokenizer() }
    : { table: commandCompletion(), tokenizer: commandTokenizer() };
}

describe("an editor completion table stated as data", () => {
  test("each completion rule is refused by name", () => {
    expect(
      CASES.map(([name, planted, change]) => {
        const { table, tokenizer } = plantedOf(planted);
        return [name, refusalsFor(manifest(table, tokenizer, change))];
      }),
    ).toEqual(
      CASES.map(([name, , , { rule, pointer }]): [string, SchemaRefusal[]] => [
        name,
        [{ code: "PROVIDER_SCHEMA_INVALID", rule, pointer: `${DATA}${pointer}` }],
      ]),
    );
  });

  test("the validator and completionRefusals refuse the same tables", () => {
    expect(
      CASES.map(([name, planted, change]) => {
        const { table, tokenizer } = plantedOf(planted);
        change(table);
        return [name, completionRefusals(table as never, tokenizer as never)];
      }),
    ).toEqual(CASES.map(([name, , , expected]) => [name, [expected]]));
    expect(completionRefusals(statementCompletion(), statementTokenizer())).toEqual([]);
    expect(completionRefusals(commandCompletion(), commandTokenizer())).toEqual([]);
  });

  test("a table over its byte bound is refused by the entry at the table", () => {
    const table = statementCompletion() as Json;
    for (let index = 1; index < 16; index++) {
      table.wordLists.push({
        name: `list${index}`,
        kind: "keyword",
        words: Array.from({ length: 256 }, (_, word) => `word${word}`),
      });
    }
    expect(completionRefusals(table as never, statementTokenizer())).toEqual([refused("completion-too-large", "")]);
  });

  test("a table with no tokenizer beside it is refused at the table, and no other rule is read", () => {
    const draft = manifest(statementCompletion(), statementTokenizer(), (data, whole) => {
      delete whole.engines[0].editor.language.tokenizerData;
      data.positions[0].states[0] = "nowhere";
    });
    expect(refusalsFor(draft)).toEqual([
      { code: "PROVIDER_SCHEMA_INVALID", rule: "completion-without-tokenizer", pointer: DATA },
    ]);
  });

  test("a name list's object kind the engine's model does not declare is refused at the kind", () => {
    const undeclared = manifest(statementCompletion(), statementTokenizer(), (data) => {
      data.nameLists[0].objectKinds.push("nowhere");
    });
    expect(refusalsFor(undeclared)).toEqual([
      {
        code: "PROVIDER_SCHEMA_INVALID",
        rule: "completion-kind-undeclared",
        pointer: `${DATA}/nameLists/0/objectKinds/1`,
      },
    ]);
    const unmodelled = manifest(commandCompletion(), commandTokenizer(), (_data, whole) => {
      delete whole.engines[0].objects;
      whole.calls.objects.tree = "not-offered";
    });
    expect(refusalsFor(unmodelled)).toEqual([
      {
        code: "PROVIDER_SCHEMA_INVALID",
        rule: "completion-kind-undeclared",
        pointer: `${DATA}/nameLists/0/objectKinds/0`,
      },
      {
        code: "PROVIDER_SCHEMA_INVALID",
        rule: "completion-kind-undeclared",
        pointer: `${DATA}/nameLists/1/objectKinds/0`,
      },
    ]);
  });

  test("a name list's object kind served only where the open names it is refused at the kind", () => {
    const openNamed = manifest(statementCompletion(), statementTokenizer(), (data, whole) => {
      whole.engines[0].objects.objectKinds.push({ ...objectKind("crate"), servedWhereOpenNames: true });
      data.nameLists[0].objectKinds.push("crate");
    });
    expect(refusalsFor(openNamed)).toEqual([
      {
        code: "PROVIDER_SCHEMA_INVALID",
        rule: "object-kind-open-named",
        pointer: `${DATA}/nameLists/0/objectKinds/1`,
      },
    ]);
  });

  test("a table with refusals is not compiled, and the error names each refusal's rule and pointer", () => {
    const table = statementCompletion() as Json;
    table.positions[0].states[0] = "nowhere";
    delete table.nameLists[0].join;
    let thrown: unknown;
    try {
      compileCompletions(table as never, statementTokenizer());
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CompletionDataError);
    const error = thrown as CompletionDataError;
    expect(error.refusals).toEqual(completionRefusals(table as never, statementTokenizer()));
    expect(error.message).toContain("completion-join-shape at /nameLists/0");
    expect(error.message).toContain("completion-state-undeclared at /positions/0/states/0");
  });

  test("a completion refusal's sentence names its pointer and quotes no value", () => {
    const refusals = refusalsFor(
      manifest(commandCompletion(), commandTokenizer(), (data) => {
        data.commandLine.commands.push({ path: ["peek"], flags: [] });
        data.commandLine.commands[0].positional = "secretList";
      }),
    );
    expect(refusals.map((item) => (item.code === "PROVIDER_SCHEMA_INVALID" ? item.rule : item.code))).toEqual([
      "completion-list-undeclared",
      "completion-command-duplicate",
    ]);
    for (const item of refusals) {
      const sentence = refusalSentence(item);
      expect(sentence).toContain(item.code === "PROVIDER_SCHEMA_INVALID" ? item.pointer : "");
      expect(sentence).not.toContain("secretList");
      expect(sentence).not.toContain("peek");
    }
  });
});

describe("an object model's address name list", () => {
  const ADDRESS = "/engines/0/objects/addressNameList";

  /** The statement table's draft whose model names `list` as its address name list, then `change`. */
  const addressedBy = (list: string, change: (data: Json, draft: Json) => void = () => {}) =>
    manifest(statementCompletion(), statementTokenizer(), (data, draft) => {
      draft.engines[0].objects.addressNameList = list;
      change(data, draft);
    });

  test("an object model naming a name list of its completion table as its address spelling is admitted", () => {
    expect(refusalsFor(addressedBy("shelves"))).toEqual([]);
    // A model naming none is admitted as before.
    expect(refusalsFor(manifest(statementCompletion(), statementTokenizer(), () => {}))).toEqual([]);
  });

  test("an address name list naming no name list of the engine's completion table is refused at its pointer", () => {
    const unknown = `list${randomUUID().slice(0, 8)}`;
    const noList = addressedBy(unknown);
    const noTable = addressedBy("shelves", (_data, draft) => {
      delete draft.engines[0].editor.language.completionData;
    });
    const refusal: SchemaRefusal = {
      code: "PROVIDER_SCHEMA_INVALID",
      rule: "address-list-undeclared",
      pointer: ADDRESS,
    };
    expect(refusalsFor(noList)).toEqual([refusal]);
    expect(refusalsFor(noTable)).toEqual([refusal]);
    const [refused] = refusalsFor(noList);
    const sentence = refusalSentence(refused as SchemaRefusal);
    expect(sentence).toContain(ADDRESS);
    expect(sentence).not.toContain(unknown);
  });

  test("an address name list whose list writes one segment only is refused at its pointer", () => {
    const cases = (["first", "last"] as const).map((segments) =>
      refusalsFor(
        addressedBy("shelves", (data) => {
          data.nameLists[0].segments = segments;
          delete data.nameLists[0].join;
        }),
      ),
    );
    const refusal: SchemaRefusal = { code: "PROVIDER_SCHEMA_INVALID", rule: "address-list-segments", pointer: ADDRESS };
    expect(cases).toEqual([[refusal], [refusal]]);
    const sentence = refusalSentence(cases[0]?.[0] as SchemaRefusal);
    expect(sentence).toContain(ADDRESS);
    expect(sentence).not.toContain("shelves");
  });

  test("an address name list whose list writes the object's name is refused at its pointer", () => {
    const refusals = refusalsFor(
      addressedBy("shelves", (data) => {
        data.nameLists[0].segments = "name";
        delete data.nameLists[0].join;
      }),
    );
    const refusal: SchemaRefusal = { code: "PROVIDER_SCHEMA_INVALID", rule: "address-list-segments", pointer: ADDRESS };
    expect(refusals).toEqual([refusal]);
    const sentence = refusalSentence(refusal);
    expect(sentence).toContain("the object's name");
    expect(sentence).not.toContain("shelves");
  });
});
