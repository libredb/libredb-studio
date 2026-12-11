/**
 * The author-time check of a confirmation reader (`@libredb/provider-sdk/testing`): `confirmationReaderCorpus` builds
 * one corpus from one set of options, each text within the language's bound in UTF-8 bytes, and
 * `checkConfirmationReader` fails a reader that throws, one that answers outside its form or names an operation its
 * language does not declare, one that answers one statement two ways and one over a budget linear in the text, while
 * `runConfirmationReaderCheck` ends a reader that never returns or allocates without bound by the child's limits.
 *
 * The corpus cases and the readers that are bounded by construction run in the test process. Every case about time or
 * memory runs in a child: each child module is bundled from a temporary entry with Bun.build({ target: "node" }), as
 * tests/helpers/node-child.ts does, importing the check by the SDK's source path, and runs under Node with a 256 MiB
 * heap and a timeout. Paths are joined by `path.join` and the last line of the child's output is read with a trailing
 * carriage return removed, so the cases reach the same step on Linux, macOS and Windows; no file mode, link or other
 * line ending is read.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  CONFIRMATION_READER_BUDGET_FLOOR_MS,
  CONFIRMATION_READER_BUDGET_MS_PER_KIB,
  type ConfirmationReaderCheckOptions,
  type ConfirmationReaderRun,
  checkConfirmationReader,
  confirmationReaderCorpus,
  runConfirmationReaderCheck,
} from "@libredb/provider-sdk/testing";

const CHECK_SOURCE = path.join(import.meta.dir, "..", "..", "src", "testing", "confirmation-reader-check.ts");

/** A text that holds a lone surrogate, which no statement Studio hands a reader is cut into. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** The UTF-8 length of `text`, a lone surrogate as three bytes, as Studio's statement language row counts it. */
function bytesOf(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** A neutral language of two operations it may run, `drop` its declared one, small so each case reads in a moment. */
const OPTIONS: ConfirmationReaderCheckOptions = {
  seeds: ["drop all", "get k"],
  tokens: ["drop", "get", " ", "k", "all"],
  maxTextBytes: 256,
  randomTexts: 30,
  mutatedSeeds: 30,
  operations: ["drop"],
};

/**
 * The planted well-behaved reader, total and pure: it answers every kind of reading inside the form and the declared
 * operations, an ask of each type among them.
 */
const WELL_BEHAVED = `(text) => {
  if (text.includes("\\u0000")) return { kind: "refusal", sentence: "The statement holds a NUL character." };
  if (text.startsWith("drop all")) return { kind: "operations", operations: ["drop"], typed: { type: "connection-name", targets: ["all"] } };
  if (text.startsWith("drop k")) return { kind: "operations", operations: ["drop"], typed: { type: "text", text: "k" } };
  if (text.startsWith("drop")) return { kind: "operations", operations: ["drop"] };
  if (text.startsWith("get")) return { kind: "operations", operations: [] };
  return { kind: "unreadable" };
}`;

/** A reader that spins for `ms` milliseconds before it answers unreadable, as source text. */
function spinning(ms: string): string {
  return `(text) => {
    const until = performance.now() + (${ms});
    while (performance.now() < until) {}
    return { kind: "unreadable" };
  }`;
}

/** The small corpus the budget cases read: each spinning reader reads every text at most seven times in a second or two. */
const BUDGET_OPTIONS: ConfirmationReaderCheckOptions = {
  seeds: ["drop all"],
  tokens: ["drop", "all", " "],
  maxTextBytes: 4096,
  randomTexts: 8,
  mutatedSeeds: 8,
  operations: ["drop"],
  budgetMsPerKiB: 4,
};

/** The corpus the adversarial readers read, at the default rate: one token and one seed, so few long texts. */
const ADVERSARIAL_OPTIONS: ConfirmationReaderCheckOptions = {
  seeds: ["drop all"],
  tokens: ["drop"],
  maxTextBytes: 4096,
  randomTexts: 4,
  mutatedSeeds: 4,
  operations: ["drop"],
};

/** 240 tokens pumped to Studio's 1 MiB ceiling: about 360 MiB of text, far more than the child's 256 MiB heap. */
const WIDE_OPTIONS: ConfirmationReaderCheckOptions = {
  seeds: ["drop all"],
  tokens: Array.from({ length: 240 }, (_, index) => `t${index} `),
  maxTextBytes: null,
  randomTexts: 0,
  mutatedSeeds: 0,
  operations: ["drop"],
};

/** Each child case: its reader as source text and the options its check reads. */
const CHILDREN: Readonly<
  Record<string, { readonly reader: string; readonly options: ConfirmationReaderCheckOptions }>
> = {
  passing: { reader: WELL_BEHAVED, options: { ...OPTIONS, maxTextBytes: 4096 } },
  // The readers within the budget stay milliseconds from it: a loaded runner preempts a call that spins for long, so the
  // check settles a text's time over readings spread through it, which one stall of the runner does not cover together.
  linearWithin: { reader: spinning("1.5 * text.length / 1024"), options: BUDGET_OPTIONS },
  linearOver: { reader: spinning("8 * text.length / 1024"), options: BUDGET_OPTIONS },
  floorWithin: { reader: spinning("0.5"), options: BUDGET_OPTIONS },
  floorOver: { reader: spinning("8"), options: BUDGET_OPTIONS },
  // A runner that stalls the check's first six calls, whatever text they read, and none after them.
  stalled: {
    reader: `(() => {
        let calls = 0;
        return () => {
          calls += 1;
          if (calls <= 6) {
            const until = performance.now() + 8;
            while (performance.now() < until) {}
          }
          return { kind: "unreadable" };
        };
      })()`,
    options: BUDGET_OPTIONS,
  },
  looping: {
    reader: `(text) => {
        if (text.length === 4096) for (;;) {}
        return { kind: "unreadable" };
      }`,
    options: ADVERSARIAL_OPTIONS,
  },
  allocating: {
    reader: `(text) => {
        const held = [];
        if (text.length === 4096) for (;;) held.push(new Array(1024).fill(text));
        return { kind: "unreadable" };
      }`,
    options: ADVERSARIAL_OPTIONS,
  },
  quadratic: {
    reader: `(text) => {
        let pairs = 0;
        for (let i = 0; i < text.length; i += 1)
          for (let j = 0; j < text.length; j += 1) if (text.charCodeAt(i) === text.charCodeAt(j)) pairs += 1;
        return pairs < 0 ? { kind: "unreadable" } : { kind: "operations", operations: [] };
      }`,
    options: { ...ADVERSARIAL_OPTIONS, maxTextBytes: 8192 },
  },
  wide: {
    reader: `(text) => ({ kind: "operations", operations: text.length > 8 ? [] : ["drop"] })`,
    options: WIDE_OPTIONS,
  },
};

const dir = mkdtempSync(path.join(tmpdir(), "provider-sdk-confirmation-reader-"));

/** The node on PATH; no node fails by name. */
function nodeBinary(): string {
  const onPath = Bun.which("node");
  if (onPath === null) throw new Error("No node on PATH: the confirmation reader check runs its cases under Node");
  return onPath;
}

beforeAll(async () => {
  const entries = Object.entries(CHILDREN).map(([name, { reader, options }]) => {
    const entry = path.join(dir, `${name}.ts`);
    writeFileSync(
      entry,
      [
        `import { checkConfirmationReader } from ${JSON.stringify(CHECK_SOURCE)};`,
        `const reader = ${reader};`,
        `const report = checkConfirmationReader(reader, ${JSON.stringify(options)});`,
        'process.stdout.write(JSON.stringify(report) + "\\n");',
        "",
      ].join("\n"),
    );
    return entry;
  });
  // The root is stated, so each child lands at `<dir>/<name>.js` whatever common directory Bun would compute.
  const build = await Bun.build({ entrypoints: entries, target: "node", format: "esm", outdir: dir, root: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the children: ${build.logs.join("\n")}`);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The check of the case `name`'s reader, run in a child under a 256 MiB heap and `timeoutMs`. */
function run(name: string, timeoutMs = 20_000): ConfirmationReaderRun {
  return runConfirmationReaderCheck({
    node: nodeBinary(),
    module: path.join(dir, `${name}.js`),
    heapLimitMiB: 256,
    timeoutMs,
  });
}

/** The report of the case `name`, which its child must answer. */
function checked(name: string, timeoutMs?: number) {
  const ran = run(name, timeoutMs);
  if (ran.kind !== "checked") throw new Error(`the ${name} child ended: ${JSON.stringify(ran)}`);
  return ran.report;
}

/** The well-behaved reader, compiled in the test process for the cases that read the findings logic there. */
const wellBehaved = new Function(`return ${WELL_BEHAVED};`)() as (text: string) => unknown;

describe("the confirmation reader check", () => {
  test("one seed builds one confirmation corpus, each text within the language's byte bound", () => {
    const options = {
      seeds: ["drop all"],
      tokens: ["drop", "é", "\u{1F600}"],
      maxTextBytes: 64,
      randomTexts: 20,
      mutatedSeeds: 20,
    };
    const once = confirmationReaderCorpus({ ...options, seed: 7 });
    expect(confirmationReaderCorpus({ ...options, seed: 7 })).toEqual(once);
    expect(confirmationReaderCorpus({ ...options, seed: 8 })).not.toEqual(once);
    // The seeds, each token and seed pumped to the bound and to half of it, and the random and mutated statements.
    expect(once).toHaveLength(1 + 2 * (3 + 1) + 20 + 20);
    expect(once.filter((text) => bytesOf(text) > 64)).toEqual([]);
    expect(once.filter((text) => LONE_SURROGATE.test(text))).toEqual([]);
    // A token is pumped to the bound in bytes: 64 of a 1-byte character, 32 of a 2-byte one, 16 of a 4-byte one.
    expect(once).toContain("drop".repeat(16));
    expect(once).toContain("é".repeat(32));
    expect(once).toContain("\u{1F600}".repeat(16));
    expect(once).toContain("drop".repeat(8));
    expect(once).toContain("é".repeat(16));
    expect(once).toContain("\u{1F600}".repeat(8));

    // No declared bound, or one past it, is bound by Studio's own ceiling of 1 MiB.
    for (const maxTextBytes of [null, 2_000_000]) {
      const ceiling = confirmationReaderCorpus({
        seeds: ["drop all"],
        tokens: ["k"],
        maxTextBytes,
        randomTexts: 0,
        mutatedSeeds: 0,
      });
      expect(ceiling.map((text) => text.length)).toEqual([8, 1_048_576, 524_288, 1_048_576, 524_288]);
    }

    expect(() => confirmationReaderCorpus({ ...options, tokens: [""] })).toThrow(RangeError);
    expect(() => confirmationReaderCorpus({ ...options, seeds: [""] })).toThrow(RangeError);
    expect(() => confirmationReaderCorpus({ ...options, seeds: ["é".repeat(33)] })).toThrow(RangeError);
    expect(() => confirmationReaderCorpus({ ...options, maxTextBytes: 0 })).toThrow(RangeError);
    expect(() => confirmationReaderCorpus({ ...options, maxTextBytes: 1.5 })).toThrow(RangeError);
  });

  test("the check names a reader that throws, one off the form, one naming an undeclared operation and one that changes its answer", () => {
    const passing = checkConfirmationReader(wellBehaved, OPTIONS);
    expect(passing.findings).toEqual([]);
    expect(passing.inputs).toBe(confirmationReaderCorpus(OPTIONS).length);

    const throwing = checkConfirmationReader((text) => {
      if (text === "drop all") throw new Error("the reader failed");
      return { kind: "unreadable" };
    }, OPTIONS);
    expect(throwing.findings).toEqual([{ kind: "threw", text: "drop all" }]);

    // A Proxy inside the answer throws from its own trap while the answer is read against the form.
    const trapping = new Proxy([], {
      get: () => {
        throw new Error("the reader's trap failed");
      },
      getOwnPropertyDescriptor: () => {
        throw new Error("the reader's trap failed");
      },
      ownKeys: () => {
        throw new Error("the reader's trap failed");
      },
    });
    const nested = checkConfirmationReader(() => ({ kind: "operations", operations: trapping }), OPTIONS);
    expect(nested.findings.map((finding) => finding.kind)).toEqual(["threw"]);

    // A rate that is not a finite positive number would turn the budget off, so it is refused.
    for (const budgetMsPerKiB of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      expect(() => checkConfirmationReader(wellBehaved, { ...OPTIONS, budgetMsPerKiB })).toThrow(RangeError);
    }

    let calls = 0;
    const formless: Readonly<Record<string, (text: string) => unknown>> = {
      emptyTypedText: (text) =>
        text.startsWith("drop")
          ? { kind: "operations", operations: ["drop"], typed: { type: "text", text: "" } }
          : { kind: "unreadable" },
      extraKey: () => ({ kind: "unreadable", note: "an extra key" }),
      rejectingPromise: async () => {
        throw new Error("the reader failed later");
      },
      proxy: () => new Proxy({ kind: "unreadable" }, {}),
    };
    for (const [name, reader] of Object.entries(formless)) {
      const report = checkConfirmationReader(reader, OPTIONS);
      expect({ name, kinds: report.findings.map((finding) => finding.kind) }).toEqual({ name, kinds: ["wrong-form"] });
    }

    const undeclared = checkConfirmationReader(
      (text) => (text.startsWith("get") ? { kind: "operations", operations: ["truncate"] } : { kind: "unreadable" }),
      OPTIONS,
    );
    expect(undeclared.findings.map((finding) => finding.kind)).toEqual(["undeclared-operation"]);
    expect(undeclared.findings[0]?.text.startsWith("get")).toBe(true);

    const changing = checkConfirmationReader(() => {
      calls += 1;
      return calls % 2 === 0 ? { kind: "operations", operations: [] } : { kind: "unreadable" };
    }, OPTIONS);
    expect(changing.findings.map((finding) => finding.kind)).toEqual(["changed"]);
  });

  test("a well-behaved reader passes the check in a bounded child, every text within its budget", () => {
    const report = checked("passing");
    expect(report.findings).toEqual([]);
    expect(report.inputs).toBe(confirmationReaderCorpus(CHILDREN.passing?.options ?? OPTIONS).length);
    expect(report.worstBudgetShare).toBeGreaterThan(0);
    expect(report.worstBudgetShare).toBeLessThan(1);
  }, 30_000);

  // Four children run one after another, each reading a slow text seven times, which passes bun's default 5 s.
  test("the budget grows with the text, over a floor", () => {
    expect(CONFIRMATION_READER_BUDGET_FLOOR_MS).toBe(5);
    expect(CONFIRMATION_READER_BUDGET_MS_PER_KIB).toBe(2);
    // The linear budget passes the floor at 5 / 4 KiB of text, 1,280 bytes.
    const linearFrom = (CONFIRMATION_READER_BUDGET_FLOOR_MS / 4) * 1024;

    const linearWithin = checked("linearWithin");
    expect(linearWithin.findings).toEqual([]);
    // Its longest reading took more than the floor, so it passed because the budget grew with its text.
    expect(linearWithin.worstSettledMs).toBeGreaterThan(CONFIRMATION_READER_BUDGET_FLOOR_MS);
    const linearOver = checked("linearOver").findings;
    expect(linearOver.map((finding) => finding.kind)).toEqual(["over-budget"]);
    expect(bytesOf(linearOver[0]?.text ?? "")).toBeGreaterThan(linearFrom);

    expect(checked("floorWithin").findings).toEqual([]);
    const floorOver = checked("floorOver").findings;
    expect(floorOver.map((finding) => finding.kind)).toEqual(["over-budget"]);
    expect(floorOver[0]?.text).toBe("drop all");
  }, 60_000);

  test("a stall of the runner over consecutive calls is not a finding, while a reader always over its budget is", () => {
    // The first six calls take 8 ms, over the 5 ms floor of the first text they read, and every later call is fast.
    const stalled = checked("stalled");
    expect(stalled.findings).toEqual([]);
    expect(stalled.worstBudgetShare).toBeLessThan(1);
    const floorOver = checked("floorOver").findings;
    expect(floorOver.map((finding) => finding.kind)).toEqual(["over-budget"]);
  }, 60_000);

  test("a reader that loops, one that allocates without bound and one that is quadratic each fail within seconds, in the child", () => {
    const looping = performance.now();
    expect(run("looping", 3_000)).toMatchObject({ kind: "ended", reason: "timeout" });
    // The time limit plus the child's spawn, which takes well under ten seconds on every runner.
    expect(performance.now() - looping).toBeLessThan(13_000);

    const allocating = performance.now();
    expect(run("allocating")).toMatchObject({ kind: "ended", reason: "exit" });
    expect(performance.now() - allocating).toBeLessThan(20_000);

    // A nested scan of an 8 KiB text takes several times the 16 ms its rate allows, the more so on a slower runner.
    const quadratic = performance.now();
    const report = checked("quadratic");
    expect(performance.now() - quadratic).toBeLessThan(20_000);
    const over = report.findings.find((finding) => finding.kind === "over-budget");
    expect(over).toBeDefined();
    expect(bytesOf(over?.text ?? "")).toBeGreaterThan(1024);
  }, 60_000);

  test("the check reads a corpus far larger than the child's heap, one pumped text at a time", () => {
    const report = checked("wide", 60_000);
    expect(report.findings).toEqual([]);
    expect(report.inputs).toBe(1 + 2 * (240 + 1));
  }, 90_000);
});
