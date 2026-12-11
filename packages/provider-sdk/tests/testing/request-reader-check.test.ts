/**
 * The author-time check of a request reader (`@libredb/provider-sdk/testing`): `requestReaderCorpus` builds one corpus
 * from one set of options, and `checkRequestReader`, run by `runRequestReaderCheck` in a bounded Node child, fails a
 * reader that throws, one that answers outside its form or by an undeclared code, one that answers one request two ways
 * and one over a budget linear in the text, while a reader that never returns or allocates without bound ends by the
 * child's limits.
 *
 * Every case reader that reads a request runs in a child: each child module is bundled from a temporary entry with
 * Bun.build({ target: "node" }), as tests/helpers/node-child.ts does, importing the check by the SDK's source path, with
 * the case's reader and options written into it, and runs under Node with a 256 MiB heap and a timeout of at most 20 s.
 * Only the refusal of a bad rate runs in the test process, with a reader that throws if it is ever called.
 * Paths are joined by `path.join` and the last line of the child's output is read with a trailing carriage return
 * removed, so the cases reach the same step on Linux, macOS and Windows; no file mode, link or other line ending is
 * read.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkRequestReader,
  REQUEST_READER_BUDGET_FLOOR_MS,
  REQUEST_READER_BUDGET_MS_PER_KIB,
  type RequestReaderCheckOptions,
  type RequestReaderRun,
  requestReaderCorpus,
  runRequestReaderCheck,
} from "@libredb/provider-sdk/testing";

const CHECK_SOURCE = path.join(import.meta.dir, "..", "..", "src", "testing", "request-reader-check.ts");

/** The UTF-8 length of `text`, as the check's budget counts it. */
function bytesOf(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** The corpus the cases read: a get-shaped language of 64 code units, small so a slow reader ends in seconds. */
const OPTIONS: RequestReaderCheckOptions = {
  seeds: ["get sysName", "get ifInOctets.1", "walk system"],
  tokens: ["get", "walk", " ", "sysName", ".", "1"],
  maxCharacters: 64,
  randomTexts: 40,
  mutatedSeeds: 40,
  refusalCodes: ["not-a-get"],
};

/**
 * Each case's reader, as source text: the planted get reader, total and pure, and a reader for each way a reader
 * fails. Each is a function of the request text alone, as Studio calls it.
 */
const READERS = {
  passing: `(text) => /^get [A-Za-z0-9.]+$/.test(text)
    ? { admitted: true, identity: "get:" + text.slice(4) }
    : { admitted: false, refusal: "not-a-get" }`,
  throwing: `(text) => {
    if (text === "walk system") throw new Error("the reader failed");
    return { admitted: false, refusal: "not-a-get" };
  }`,
  counting: `(() => {
    let calls = 0;
    return () => ({ admitted: true, identity: "call " + (calls += 1) });
  })()`,
  undeclared: `(text) => ({ admitted: false, refusal: text.startsWith("get") ? "not-a-get" : "no-such-word" })`,
  formless: `(text) => (text.startsWith("get") ? { admitted: true, identity: "" } : { admitted: false, refusal: "not-a-get" })`,
  slow: `(text) => {
    if (text.length > 32) {
      const until = performance.now() + 25;
      while (performance.now() < until) {}
    }
    return { admitted: false, refusal: "not-a-get" };
  }`,
  spinning: `(text) => {
    if (text.length === 64) for (;;) {}
    return { admitted: false, refusal: "not-a-get" };
  }`,
  allocating: `(text) => {
    const held = [];
    if (text.length === 64) for (;;) held.push(new Array(1024).fill(text));
    return { admitted: false, refusal: "not-a-get" };
  }`,
} as const;

/** A reader that spins for `ms` milliseconds before it refuses, as source text. */
function spinning(ms: string): string {
  return `(text) => {
    const until = performance.now() + (${ms});
    while (performance.now() < until) {}
    return { admitted: false, refusal: "not-a-get" };
  }`;
}

/** The small corpus the budget cases read: each spinning reader reads every request at most seven times in a second or two. */
const BUDGET_OPTIONS: RequestReaderCheckOptions = {
  seeds: ["get sysName"],
  tokens: ["get", "walk", " "],
  maxCharacters: 4096,
  randomTexts: 8,
  mutatedSeeds: 8,
  refusalCodes: ["not-a-get"],
  budgetMsPerKiB: 4,
};

/**
 * Requests of a three-byte character: 4,096 code units of `€` are 12 KiB of UTF-8, so a rate of 4 allows 48 ms where a
 * count by code units would allow 16.
 */
const WIDE_OPTIONS: RequestReaderCheckOptions = {
  seeds: ["\u20ac\u20ac"],
  tokens: ["\u20ac"],
  maxCharacters: 4096,
  randomTexts: 8,
  mutatedSeeds: 8,
  refusalCodes: ["not-a-get"],
  budgetMsPerKiB: 4,
};

/** Each child case: its reader as source text and the options its check reads. */
const CHILDREN: Readonly<Record<string, { readonly reader: string; readonly options: RequestReaderCheckOptions }>> = {
  ...Object.fromEntries(Object.entries(READERS).map(([name, reader]) => [name, { reader, options: OPTIONS }])),
  // The readers within the budget stay milliseconds from it: a loaded runner preempts a call that spins for long, so the
  // check settles a request's time over readings spread through it, which one stall of the runner does not cover together.
  linearWithin: { reader: spinning("1.5 * text.length / 1024"), options: BUDGET_OPTIONS },
  linearOver: { reader: spinning("8 * text.length / 1024"), options: BUDGET_OPTIONS },
  floorWithin: { reader: spinning("0.5"), options: BUDGET_OPTIONS },
  floorOver: { reader: spinning("8"), options: BUDGET_OPTIONS },
  // A runner that stalls the check's first six calls, whatever request they read, and none after them.
  stalled: {
    reader: `(() => {
        let calls = 0;
        return () => {
          calls += 1;
          if (calls <= 6) {
            const until = performance.now() + 8;
            while (performance.now() < until) {}
          }
          return { admitted: false, refusal: "not-a-get" };
        };
      })()`,
    options: BUDGET_OPTIONS,
  },
  wideCharacters: { reader: spinning("7 * text.length / 1024"), options: WIDE_OPTIONS },
  quadratic: {
    reader: `(text) => {
        let pairs = 0;
        for (let i = 0; i < text.length; i += 1)
          for (let j = 0; j < text.length; j += 1) if (text.charCodeAt(i) === text.charCodeAt(j)) pairs += 1;
        return pairs < 0 ? { admitted: true, identity: "never" } : { admitted: false, refusal: "not-a-get" };
      }`,
    options: {
      seeds: ["get sysName"],
      tokens: ["get"],
      maxCharacters: 8192,
      randomTexts: 4,
      mutatedSeeds: 4,
      refusalCodes: ["not-a-get"],
    },
  },
};

const dir = mkdtempSync(path.join(tmpdir(), "provider-sdk-request-reader-"));

/** The node on PATH; no node fails by name. */
function nodeBinary(): string {
  const onPath = Bun.which("node");
  if (onPath === null) throw new Error("No node on PATH: the request reader check runs its cases under Node");
  return onPath;
}

beforeAll(async () => {
  const entries = Object.entries(CHILDREN).map(([name, { reader, options }]) => {
    const entry = path.join(dir, `${name}.ts`);
    writeFileSync(
      entry,
      [
        `import { checkRequestReader } from ${JSON.stringify(CHECK_SOURCE)};`,
        `const reader = ${reader};`,
        `const report = checkRequestReader(reader, ${JSON.stringify(options)});`,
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
function run(name: string, timeoutMs = 20_000): RequestReaderRun {
  return runRequestReaderCheck({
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

describe("the request reader check", () => {
  // Six children run one after another, which takes a slow runner longer than bun's default 5 s.
  test("the check fails a reader that throws, one that changes its answer and one over the budget, in a bounded child", () => {
    const passing = run("passing");
    if (passing.kind !== "checked") throw new Error(`the passing child ended: ${JSON.stringify(passing)}`);
    expect(passing.report.findings).toEqual([]);
    expect(passing.report.inputs).toBe(requestReaderCorpus(OPTIONS).length);
    expect(passing.report.worstBudgetShare).toBeGreaterThan(0);
    expect(passing.report.worstBudgetShare).toBeLessThan(1);

    for (const [name, kind, text] of [
      ["throwing", "threw", "walk system"],
      ["undeclared", "undeclared-refusal", undefined],
      ["formless", "wrong-form", undefined],
      ["counting", "changed", undefined],
      ["slow", "over-budget", undefined],
    ] as const) {
      const ran = run(name);
      if (ran.kind !== "checked") throw new Error(`the ${name} child ended: ${JSON.stringify(ran)}`);
      const found = ran.report.findings.find((finding) => finding.kind === kind);
      expect({ name, kind: found?.kind }).toEqual({ name, kind });
      if (text !== undefined) expect(found?.text).toBe(text);
      if (kind === "over-budget") expect((found?.text.length ?? 0) > 32).toBe(true);
    }
  }, 60_000);

  test("the budget grows with the text over a floor, counted in UTF-8 bytes", () => {
    expect(REQUEST_READER_BUDGET_FLOOR_MS).toBe(5);
    expect(REQUEST_READER_BUDGET_MS_PER_KIB).toBe(4);
    // The linear budget passes the floor at 5 / 4 KiB of text, 1,280 bytes.
    const linearFrom = (REQUEST_READER_BUDGET_FLOOR_MS / 4) * 1024;

    const linearWithin = checked("linearWithin");
    expect(linearWithin.findings).toEqual([]);
    // Its longest reading took more than the floor, so it passed because the budget grew with its text.
    expect(linearWithin.worstSettledMs).toBeGreaterThan(REQUEST_READER_BUDGET_FLOOR_MS);
    const linearOver = checked("linearOver").findings;
    expect(linearOver.map((finding) => finding.kind)).toEqual(["over-budget"]);
    expect(bytesOf(linearOver[0]?.text ?? "")).toBeGreaterThan(linearFrom);

    expect(checked("floorWithin").findings).toEqual([]);
    const floorOver = checked("floorOver").findings;
    expect(floorOver.map((finding) => finding.kind)).toEqual(["over-budget"]);
    expect(floorOver[0]?.text).toBe("get sysName");

    // 7 ms for each KiB of code units is within 4 ms for each KiB of three-byte characters, and over it by code units.
    expect(checked("wideCharacters").findings).toEqual([]);
  }, 60_000);

  test("a stall of the runner over consecutive calls is not a finding, while a reader always over its budget is", () => {
    // The first six calls take 8 ms, over the 5 ms floor of the first request they read, and every later call is fast.
    const stalled = checked("stalled");
    expect(stalled.findings).toEqual([]);
    expect(stalled.worstBudgetShare).toBeLessThan(1);
    const floorOver = checked("floorOver").findings;
    expect(floorOver.map((finding) => finding.kind)).toEqual(["over-budget"]);
  }, 60_000);

  test("a rate that is not a finite positive number is refused before any request is read", () => {
    const never = (): unknown => {
      throw new Error("the reader was called");
    };
    for (const budgetMsPerKiB of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      expect(() => checkRequestReader(never, { ...OPTIONS, budgetMsPerKiB })).toThrow(
        new RangeError("The check's budgetMsPerKiB is not a finite positive number"),
      );
    }
  });

  test("a quadratic reader fails the budget within seconds, in the bounded child", () => {
    // A nested scan of 8,192 code units takes several times the 16 ms its rate allows, the more so on a slower runner.
    const start = performance.now();
    const report = checked("quadratic");
    expect(performance.now() - start).toBeLessThan(20_000);
    const over = report.findings.find((finding) => finding.kind === "over-budget");
    expect(over).toBeDefined();
    expect(bytesOf(over?.text ?? "")).toBeGreaterThan(1024);
  }, 60_000);

  // The spinning child's 3 s limit and the allocating child's run together pass bun's default 5 s on a slow runner.
  test("a reader that never returns ends by the child's time limit", () => {
    const start = performance.now();
    const spinning = run("spinning", 3_000);
    const elapsed = performance.now() - start;

    expect(spinning).toMatchObject({ kind: "ended", reason: "timeout" });
    // The time limit plus the child's spawn, which takes well under ten seconds on every runner.
    expect(elapsed).toBeLessThan(13_000);

    const allocating = run("allocating");
    expect(allocating).toMatchObject({ kind: "ended", reason: "exit" });
  }, 30_000);

  test("one seed builds one corpus", () => {
    const once = requestReaderCorpus({ ...OPTIONS, seed: 7 });
    expect(requestReaderCorpus({ ...OPTIONS, seed: 7 })).toEqual(once);
    expect(requestReaderCorpus({ ...OPTIONS, seed: 8 })).not.toEqual(once);
    expect(once.every((text) => text.length <= OPTIONS.maxCharacters)).toBe(true);
    // The seeds, each token and seed pumped to the bound and to half of it, and the random and mutated requests.
    expect(once).toHaveLength(3 + 2 * (6 + 3) + 40 + 40);
    expect(once).toContain("get sysName");
    expect(once).toContain("walk".repeat(16));
    expect(once).toContain(`${"get sysName".repeat(3)}get sys`.slice(0, 32));
    expect(() => requestReaderCorpus({ ...OPTIONS, tokens: [""] })).toThrow(RangeError);
    expect(() => requestReaderCorpus({ ...OPTIONS, seeds: ["g".repeat(65)] })).toThrow(RangeError);
  });
});
