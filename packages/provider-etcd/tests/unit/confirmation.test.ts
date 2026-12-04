/**
 * etcdctl's confirmation reader, `etcdConfirmation`: what Studio's confirmation gate asks before a command runs, read
 * with the parser the console runs (guard.ts), so what asks and what runs are one parse of one text.
 *
 * tests/fixtures/confirmation/legacy-verdicts.json is the legacy reading, written once by a tool from Studio's tree at
 * b81f9b324: for every text of the corpus Studio's own parity test read (its
 * tests/unit/db/etcd/package-confirmation-parity.test.ts, the texts of the shared grammar corpus and its 30 Gate rows,
 * each once), the legacy parser's refusal sentence under the gate's unbounded limits, the operations etcd's legacy row
 * of Studio's confirmation vocabulary read (`readEtcdOperations`) and the typed ask it stated
 * (`etcdTypedConfirmation`). Every answer is held to the SDK's own answer check at the confirmation slot
 * (`checkFunctionAnswer`), as Studio's host holds it.
 *
 * Two answers differ from the legacy row on purpose: a text the parser refuses is refused at the gate with the parser's
 * sentence, where the legacy row named no operation and left the refusal to the console's run; and a typed ask the
 * SDK's bounds cannot carry as written is asked as the connection's name with the targets the bounds carry, so it is
 * never asked with one click. Every character a test plants that a sentence cannot show is written as a \u escape.
 */
import { describe, expect, test } from "bun:test";
import {
  CONFIRMATION_TARGET_MAX_CHARACTERS,
  CONFIRMATION_TARGETS_MAX,
  CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS,
  type ConfirmationReading,
  checkFunctionAnswer,
} from "@libredb/provider-sdk/calls";
import { type EtcdParseLimits, parseEtcdCommand } from "../../src/commands";
import { ETCD_CONFIRMATION, etcdConfirmation } from "../../src/confirmation";
import legacy from "../fixtures/confirmation/legacy-verdicts.json" with { type: "json" };

const SLOT = "/statementLanguageData/confirmation/function";

type Typed = { type: "text"; text: string } | { type: "connection-name"; targets: string[] };
type Reading = { text: string; refusal: string | null; operations: string[]; typed: Typed | null };
const READINGS = legacy.readings as Reading[];
const DECLARED: readonly string[] = legacy.operations;

/** A character a confirmation sentence may not show: the SDK's two sentence rules. */
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\p{Cf}\u2028\u2029]/u;

/** The answer, after the SDK's answer check has read it at the confirmation slot as Studio's host does. */
function checked(text: string): ConfirmationReading {
  const answer = etcdConfirmation(text);
  const held = checkFunctionAnswer(SLOT, answer, [text]);
  if (held.kind !== "read") throw new Error(`${JSON.stringify(text)}: the SDK refuses the answer: ${held.refusal}`);
  return answer;
}

/** The legacy reading as a package answer: the declared operations named, in order, once each, and the typed ask. */
function legacyAnswer(reading: Reading): Extract<ConfirmationReading, { kind: "operations" }> {
  const operations = [...new Set(reading.operations.filter((name) => DECLARED.includes(name)))];
  return reading.typed === null
    ? { kind: "operations", operations }
    : { kind: "operations", operations, typed: reading.typed };
}

/** The gate's limits: it has no connection, so no cap it cannot know (guard.ts). */
const GATE_LIMITS: EtcdParseLimits = {
  maxLimit: Number.POSITIVE_INFINITY,
  txnRangeLimit: Number.POSITIVE_INFINITY,
  maxCommandTimeoutMs: Number.POSITIVE_INFINITY,
  maxWatchWindowMs: Number.POSITIVE_INFINITY,
};

/** The sentence every refusal of an unknown command ends with, as the parser writes it. */
const COMMANDS =
  "The commands are get, put, del, txn, watch, lease grant, lease revoke, lease timetolive, lease list, lease keep-alive, member list, endpoint status, endpoint health, alarm list, auth status, user list, user get, role list and role get.";

describe("etcd's confirmation reader", () => {
  test("the reader's language facts are the legacy row's: put, del and lease revoke, deciding alone, out of the safety analysis, bounding no text", () => {
    expect(ETCD_CONFIRMATION).toEqual({
      operations: ["put", "del", "lease revoke"],
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: null,
    });
    expect([...ETCD_CONFIRMATION.operations]).toEqual(legacy.operations);
    expect(legacy.decidesAlone).toBe(ETCD_CONFIRMATION.decidesAlone);
    expect(legacy.safetyAnalysis).toBe(ETCD_CONFIRMATION.safetyAnalysis);
  });

  test("a whole key-space delete asks for the typed target through the package's reader", () => {
    for (const text of ["del '' --prefix", "del '' --from-key", 'del "" --prefix']) {
      expect({ text, answer: checked(text) }).toEqual({
        text,
        answer: { kind: "operations", operations: ["del"], typed: { type: "connection-name", targets: ["every key"] } },
      });
    }
  });

  test("every corpus text the parser reads gets the legacy declared operations and typed ask", () => {
    const read = READINGS.filter((reading) => reading.refusal === null);
    // Not vacuous: the corpus holds reads, one-click writes, typed texts and typed names.
    expect(read.length).toBeGreaterThanOrEqual(40);
    expect(read.filter((reading) => reading.typed?.type === "text").length).toBeGreaterThan(0);
    expect(read.filter((reading) => reading.typed?.type === "connection-name").length).toBeGreaterThan(0);
    expect(
      read.filter((reading) => reading.typed === null && legacyAnswer(reading).operations.length > 0).length,
    ).toBeGreaterThan(0);
    for (const reading of read) {
      expect({ text: reading.text, answer: checked(reading.text) }).toEqual({
        text: reading.text,
        answer: legacyAnswer(reading),
      });
    }
  });

  test("a text the parser refuses is refused with the parser's sentence before anything is sent", () => {
    const refused = READINGS.filter((reading) => reading.refusal !== null);
    expect(refused.length).toBeGreaterThanOrEqual(20);
    for (const reading of refused) {
      // The legacy row named no operation for such a text, so it asked nothing and the console's run refused it.
      expect(reading.operations).toEqual([]);
      expect(reading.typed).toBeNull();
      expect({ text: reading.text, answer: checked(reading.text) }).toEqual({
        text: reading.text,
        answer: { kind: "refusal", sentence: reading.refusal as string },
      });
    }
  });

  test("a refusal quoting a word with a control, format or separator character names the word by its place, and passes the SDK's answer check", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["a\u0001b /x", `The word at line 1, column 1 is not an etcdctl command Studio runs. ${COMMANDS}`],
      ["\u00ad get /a", `The word at line 1, column 1 is not an etcdctl command Studio runs. ${COMMANDS}`],
      [
        "get /a --pre\u200bfix",
        "The word at line 1, column 8 is not a flag of get: the flags get takes are --prefix, --from-key, --limit=<n>, --rev=<n>, --keys-only, --count-only and --consistency=l|s. A word that begins with - and is not a flag is written after --, as in get -- -key.",
      ],
      [
        "--pre\u2028fix get /a",
        "The word at line 1, column 1 comes before the command word, and Studio takes a command's own flags only after the command and its subcommand: write it after them.",
      ],
      [
        "member li\u2028st",
        "The word at line 1, column 8 is not a subcommand of member that Studio runs: the member subcommand is list.",
      ],
      [
        "endpoint hash\u200bkv",
        "The word at line 1, column 10 is not a subcommand of endpoint that Studio runs: the endpoint subcommands are status and health.",
      ],
      [
        "snapshot s\u200bave",
        `snapshot followed by the word at line 1, column 10 is not an etcdctl command Studio runs. ${COMMANDS}`,
      ],
      [
        "lease --x\u200b grant 60",
        "The word at line 1, column 7 comes between lease and its subcommand, and Studio takes a command's own flags only after both: write it after lease and its subcommand.",
      ],
      [
        'txn\nmod("/a") \u200b= "0"\n\nput /a b\n\n',
        "Line 2 of the txn compares with the word at line 2, column 11, which is no operator: the operators are =, !=, < and >.",
      ],
      [
        "lease re\u0085voke 1",
        "The word at line 1, column 7 is not a subcommand of lease that Studio runs: the lease subcommands are grant, revoke, timetolive, list and keep-alive.",
      ],
      [
        'txn\nm\u0007od("/a") > "0"\n\nput /a b\n\n',
        "Line 2 of the txn compares the word at line 2, column 1, which is no target: the targets are create (c), mod (m), version (ver), value (val) and lease.",
      ],
      [
        "txn\n\nge\u202et /a\n\n",
        "Line 3 of the txn requests the word at line 3, column 1, which a txn does not take: a request is get, put or del.",
      ],
      // An assignment's name holds no control character, so this word is no assignment, and the parser echoes it as a
      // command word up to its first =.
      ["FOO\u0001=1 get /a", `The word at line 1, column 1 is not an etcdctl command Studio runs. ${COMMANDS}`],
      [
        "--command-timeout=5s\n\nput\u0003 /a b",
        "Line 3 holds a command, which begins with the word at line 3, column 1, but the command is read from line 1, which holds no command word: Studio runs one command per run. Select line 3 to run it, and the editor sends the selection.",
      ],
    ];
    for (const [text, sentence] of cases) {
      const answer = checked(text);
      expect({ text, answer }).toEqual({ text, answer: { kind: "refusal", sentence } });
      expect(UNSHOWABLE.test(sentence)).toBe(false);
    }
    // An environment variable's name is ASCII, so the reader never names one by its place; the echo the parser gives
    // for it still reads the place as a phrase of its own.
    const variable = parseEtcdCommand("FOO=1 get /a", GATE_LIMITS);
    expect(variable.ok ? null : variable.refusal.echo).toEqual({
      word: "FOO",
      placed:
        "The environment variable at line 1, column 1 is refused: before a command Studio accepts only ETCDCTL_API=3, because the connection, not the command, decides where Studio connects and as whom.",
    });
    // A word whose characters a sentence can show is quoted as the parser quotes it.
    expect(checked("p\u00fct /a b")).toEqual({
      kind: "refusal",
      sentence: `p\u00fct is not an etcdctl command Studio runs. ${COMMANDS}`,
    });
  });

  test("a subcommand named by its place reads the same for every group, with no article chosen by the group's spelling", () => {
    // Each group's word is followed by an unknown subcommand holding a zero width space, so the reader names it by its
    // place; the sentence names the group after "of", where no article depends on how the group's word is said.
    const groups: readonly (readonly [string, string])[] = [
      ["alarm", "the alarm subcommand is list"],
      ["auth", "the auth subcommand is status"],
      ["endpoint", "the endpoint subcommands are status and health"],
      ["lease", "the lease subcommands are grant, revoke, timetolive, list and keep-alive"],
      ["member", "the member subcommand is list"],
      ["role", "the role subcommands are list and get"],
      ["user", "the user subcommands are list and get"],
    ];
    for (const [group, listed] of groups) {
      const text = `${group} zz\u200bz`;
      expect({ text, answer: checked(text) }).toEqual({
        text,
        answer: {
          kind: "refusal",
          sentence: `The word at line 1, column ${group.length + 2} is not a subcommand of ${group} that Studio runs: ${listed}.`,
        },
      });
    }
  });

  test("a typed ask the SDK's bounds cannot carry as written is asked as the connection's name, never with one click", () => {
    expect([
      CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS,
      CONFIRMATION_TARGETS_MAX,
      CONFIRMATION_TARGET_MAX_CHARACTERS,
    ]).toEqual([65_536, 256, 4_096]);
    // A single target asked as typed text: up to the bound as written, one character past it as the connection's name
    // with the target named by its kind and length.
    const atBound = "k".repeat(CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS - 1);
    expect(checked(`del /${atBound} --prefix`)).toEqual({
      kind: "operations",
      operations: ["del"],
      typed: { type: "text", text: `/${atBound}` },
    });
    expect(checked(`del /${atBound}k --prefix`)).toEqual({
      kind: "operations",
      operations: ["del"],
      typed: { type: "connection-name", targets: ["a key written in 65537 characters, too long to list"] },
    });
  });

  test("a target of a typed name the SDK's bound cannot carry as written is named by its kind and length, never with one click", () => {
    // A target of a typed name past the bound is named by its kind and length, beside the others as written.
    const long = "a".repeat(5_000);
    expect(checked(`txn\n\ndel '${long}' --prefix\ndel /b/ --prefix\ndel /c --from-key\n\n`)).toEqual({
      kind: "operations",
      operations: ["del"],
      typed: {
        type: "connection-name",
        targets: ["a prefix written in 5000 characters, too long to list", "/b/ (prefix)", "/c (from key)"],
      },
    });
    const fits = "a".repeat(CONFIRMATION_TARGET_MAX_CHARACTERS - " (from key)".length);
    const over = `${fits}a`;
    expect(checked(`txn\n\ndel ${fits} --from-key\ndel ${over} --from-key\ndel /r /s\ndel /r${long} /s\n\n`)).toEqual({
      kind: "operations",
      operations: ["del"],
      typed: {
        type: "connection-name",
        targets: [
          `${fits} (from key)`,
          `a from-key range written in ${over.length} characters, too long to list`,
          "/r to /s (range)",
          `a key range written in ${`/r${long} to /s`.length} characters, too long to list`,
        ],
      },
    });
  });

  test("a typed name with more targets than the SDK lists names the first ones and the count of the rest, never with one click", () => {
    // Up to 256 targets are listed as written; past them, the first 255 and the count of the rest.
    const deletes = (count: number) =>
      `txn\n\n${Array.from({ length: count }, (_, index) => `del /p${index}/ --prefix`).join("\n")}\n\n`;
    const listed = (count: number) => Array.from({ length: count }, (_, index) => `/p${index}/ (prefix)`);
    expect(checked(deletes(256))).toEqual({
      kind: "operations",
      operations: ["del"],
      typed: { type: "connection-name", targets: listed(256) },
    });
    expect(checked(deletes(300))).toEqual({
      kind: "operations",
      operations: ["del"],
      typed: { type: "connection-name", targets: [...listed(255), "and 45 more targets"] },
    });
  });

  test("a lease revoke asks its lease id as typed text", () => {
    expect(checked("lease revoke 694d8147df1dc4c8")).toEqual({
      kind: "operations",
      operations: ["lease revoke"],
      typed: { type: "text", text: "694d8147df1dc4c8" },
    });
    // A lease id written with 0x is no id the parser reads, so it asks nothing and is refused with its sentence.
    const prefixed = READINGS.find((reading) => reading.text === "lease revoke 0x694D8147DF1DC4C8");
    expect(prefixed?.refusal).toEqual(expect.any(String));
    expect(checked("lease revoke 0x694D8147DF1DC4C8")).toEqual({
      kind: "refusal",
      sentence: prefixed?.refusal as string,
    });
  });

  test("every answer passes the SDK's answer check at the confirmation slot, and names only declared operations", () => {
    const planted = [
      "",
      "   ",
      "# a comment only",
      "put /a 'open",
      `get /${"x".repeat(100_000)}`,
      `txn\n\n${Array.from({ length: 600 }, (_, index) => `put /k${index} v`).join("\n")}\n\n`,
    ];
    const texts = [...READINGS.map((reading) => reading.text), ...planted];
    const kinds = new Set<string>();
    for (const text of texts) {
      const answer = checked(text);
      kinds.add(answer.kind);
      if (answer.kind === "operations") {
        expect(answer.operations.every((name) => DECLARED.includes(name))).toBe(true);
        expect(new Set(answer.operations).size).toBe(answer.operations.length);
        if (answer.typed !== undefined) expect(answer.operations.length).toBeGreaterThan(0);
      }
    }
    // The reader answers every text it is handed: it never answers that it cannot tell.
    expect([...kinds].sort()).toEqual(["operations", "refusal"]);
  });
});
