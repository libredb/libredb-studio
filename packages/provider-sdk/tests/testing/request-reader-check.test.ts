/**
 * The author-time check of a request reader (`@libredb/provider-sdk/testing`): `requestReaderCorpus` builds one corpus
 * from one set of options, and `checkRequestReader`, run by `runRequestReaderCheck` in a bounded Node child, fails a
 * reader that throws, one that answers outside its form or by an undeclared code, one that answers one request two ways
 * and one over the budget, while a reader that never returns or allocates without bound ends by the child's limits.
 *
 * No case reader runs in the test process: each child module is bundled from a temporary entry with
 * Bun.build({ target: "node" }), as tests/helpers/node-child.ts does, importing the check by the SDK's source path and
 * the case's reader from a temporary module, and runs under Node with a 256 MiB heap and a timeout of at most 20 s.
 * Paths are joined by `path.join` and the last line of the child's output is read with a trailing carriage return
 * removed, so the cases reach the same step on Linux, macOS and Windows; no file mode, link or other line ending is
 * read.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  REQUEST_READER_BUDGET_MS,
  type RequestReaderRun,
  requestReaderCorpus,
  runRequestReaderCheck,
} from "@libredb/provider-sdk/testing";

const CHECK_SOURCE = path.join(import.meta.dir, "..", "..", "src", "testing", "request-reader-check.ts");

/** The corpus the cases read: a get-shaped language of 64 code units, small so a slow reader ends in seconds. */
const OPTIONS = {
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
const READERS: Readonly<Record<string, string>> = {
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
};

const dir = mkdtempSync(path.join(tmpdir(), "provider-sdk-request-reader-"));

/** The node on PATH; no node fails by name. */
function nodeBinary(): string {
  const onPath = Bun.which("node");
  if (onPath === null) throw new Error("No node on PATH: the request reader check runs its cases under Node");
  return onPath;
}

beforeAll(async () => {
  const entries = Object.entries(READERS).map(([name, source]) => {
    const entry = path.join(dir, `${name}.ts`);
    writeFileSync(
      entry,
      [
        `import { checkRequestReader } from ${JSON.stringify(CHECK_SOURCE)};`,
        `const reader = ${source};`,
        `const report = checkRequestReader(reader, ${JSON.stringify(OPTIONS)});`,
        'process.stdout.write(JSON.stringify(report) + "\\n");',
        "",
      ].join("\n"),
    );
    return entry;
  });
  const build = await Bun.build({ entrypoints: entries, target: "node", format: "esm", outdir: dir });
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

describe("the request reader check", () => {
  // Six children run one after another, which takes a slow runner longer than bun's default 5 s.
  test("the check fails a reader that throws, one that changes its answer and one over the budget, in a bounded child", () => {
    const passing = run("passing");
    if (passing.kind !== "checked") throw new Error(`the passing child ended: ${JSON.stringify(passing)}`);
    expect(passing.report.findings).toEqual([]);
    expect(passing.report.inputs).toBe(requestReaderCorpus(OPTIONS).length);
    expect(passing.report.worstSettledMs).toBeLessThan(REQUEST_READER_BUDGET_MS);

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
