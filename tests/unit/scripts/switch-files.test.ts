/**
 * The switch classifier, `scripts/switch-files.ts`: the first number of the five-number measure, the hand-edited core
 * files of a switch, read from a merged pull request's `git show --format= --name-status -M` list.
 *
 * CI checks out at depth 1, so no case here reads a real commit: the classification is a pure function over planted
 * name-status text, the command line runs against a fake `Io`, and the answers for the merged switches are recorded by
 * running the command, outside the suite.
 */
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  classifySwitch,
  COUNTED_CLASSES,
  GENERATED_TEST_OUTPUTS,
  type Io,
  main,
  SET_APART_CLASSES,
  staleGeneratedTestOutputs,
} from "../../../scripts/switch-files";

const ROOT = path.resolve(import.meta.dir, "../../..");

/** One planted name-status line of each class, in the order git prints them. */
const PLANTED = [
  "D\tsrc/lib/db/providers/stream/alpha.ts",
  "R100\tsrc/lib/db/providers/stream/alpha/client.ts\tpackages/provider-alpha/src/client.ts",
  "R087\tdocs/providers/alpha.md\tpackages/provider-alpha/docs/alpha.md",
  "A\tpackages/provider-alpha/libredb-provider.json",
  "M\tpackages/provider-alpha/package.json",
  "M\tsrc/lib/db/engine-catalog/catalog.generated.ts",
  "M\tbun.lock",
  "M\tvscode-extension/package-lock.json",
  "M\ttests/unit/isolation-ratchet.baseline.json",
  "M\ttests/unit/db/connection-form/golden/alpha.txt",
  "A\ttests/unit/db/connection-form/golden/deeper/alpha.txt",
  "M\ttests/fixtures/agent/posture/golden-posture.json",
  "M\tDockerfile",
  "M\tDockerfile.alpine",
  "M\tdistribution/bundled-providers.json",
  "M\tpackage.json",
  "M\ttests/unit/lib/db/catalog.test.ts",
  "A\te2e/alpha.spec.ts",
  "M\tvscode-extension/test/unit/host.test.ts",
  "M\tpackages/provider-sdk/tests/manifest.test.ts",
  "M\tdocs/providers/CONTRACT.md",
  "M\tsrc/lib/db/catalog.ts",
  "R095\tsrc/lib/old-name.ts\tsrc/lib/new-name.ts",
  "M\tpackages/provider-sdk/src/manifest/manifest.schema.json",
  "M\tpackages/provider-sdk/src/index.ts",
  "M\t.github/workflows/ci.yml",
].join("\n");

describe("the classification", () => {
  test("a switch's name-status list sets apart deletions, renames into the package, generated modules, lockfiles and generated test outputs, and counts the rest by class", () => {
    const classified = classifySwitch(`${PLANTED}\n`);

    expect(SET_APART_CLASSES).toEqual([
      "deleted",
      "renamed into an engine package",
      "engine package",
      "generated module",
      "lockfile",
      "generated test output",
    ]);
    expect(COUNTED_CLASSES).toEqual(["floor", "tests", "documents", "source", "other"]);
    expect(classified.setApart).toEqual({
      deleted: ["src/lib/db/providers/stream/alpha.ts"],
      "renamed into an engine package": [
        "packages/provider-alpha/src/client.ts",
        "packages/provider-alpha/docs/alpha.md",
      ],
      "engine package": ["packages/provider-alpha/libredb-provider.json", "packages/provider-alpha/package.json"],
      "generated module": ["src/lib/db/engine-catalog/catalog.generated.ts"],
      lockfile: ["bun.lock", "vscode-extension/package-lock.json"],
      "generated test output": [
        "tests/unit/isolation-ratchet.baseline.json",
        "tests/unit/db/connection-form/golden/alpha.txt",
        "tests/fixtures/agent/posture/golden-posture.json",
      ],
    });
    expect(classified.counted).toEqual({
      floor: ["Dockerfile", "Dockerfile.alpine", "distribution/bundled-providers.json", "package.json"],
      // A file in a subdirectory of a golden directory is no generated output; the SDK package's tests are tests.
      tests: [
        "tests/unit/db/connection-form/golden/deeper/alpha.txt",
        "tests/unit/lib/db/catalog.test.ts",
        "e2e/alpha.spec.ts",
        "vscode-extension/test/unit/host.test.ts",
        "packages/provider-sdk/tests/manifest.test.ts",
      ],
      documents: ["docs/providers/CONTRACT.md"],
      // A rename outside an engine package counts at its new path, and the SDK package is core.
      source: ["src/lib/db/catalog.ts", "src/lib/new-name.ts", "packages/provider-sdk/src/index.ts"],
      other: ["packages/provider-sdk/src/manifest/manifest.schema.json", ".github/workflows/ci.yml"],
    });
    expect(classified.number).toBe(15);

    // Every class is present, empty when no line falls in it.
    const empty = classifySwitch("M\tsrc/lib/x.ts\n");
    expect(empty.number).toBe(1);
    expect(Object.keys(empty.counted)).toEqual([...COUNTED_CLASSES]);
    expect(Object.keys(empty.setApart)).toEqual([...SET_APART_CLASSES]);
    expect(empty.counted.floor).toEqual([]);
  });

  test("a status, a line or a quoted path the classifier does not read is refused by name", () => {
    expect(() => classifySwitch("C100\ta.ts\tb.ts\n")).toThrow(
      'switch-files: line 1 "C100\ta.ts\tb.ts" has the status C100, which is none of A, M, D or R<score>',
    );
    expect(() => classifySwitch("M\tsrc/a.ts\nM src/b.ts\n")).toThrow(
      'switch-files: line 2 "M src/b.ts" is not <status>\\t<path>, nor R<score>\\t<old path>\\t<new path>',
    );
    expect(() => classifySwitch("R100\tsrc/a.ts\n")).toThrow(
      'switch-files: line 1 "R100\tsrc/a.ts" is not <status>\\t<path>, nor R<score>\\t<old path>\\t<new path>',
    );
    expect(() => classifySwitch('M\t"src/caf\\303\\251.ts"\n')).toThrow(
      'switch-files: line 1 "M\t"src/caf\\303\\251.ts"" holds a path git quoted, which the classifier does not read',
    );
    expect(() => classifySwitch("")).toThrow("switch-files: the name-status list is empty");
  });
});

describe("the command line", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567";

  function fakeIo(parents: string, nameStatus: string) {
    const out = { log: [] as string[], error: [] as string[], asked: [] as string[] };
    const io: Io = {
      parents: (sha) => {
        out.asked.push(`parents ${sha}`);
        return parents;
      },
      nameStatus: (sha) => {
        out.asked.push(`name-status ${sha}`);
        return nameStatus;
      },
      log: (line) => out.log.push(line),
      error: (line) => out.error.push(line),
    };
    return { io, out };
  }

  test("the command line prints the number then each class with its paths, --json the record, and refuses a usage, a commit with other than one parent and a refusal of the list", () => {
    const list = "D\tsrc/old.ts\nM\tsrc/lib/a.ts\nM\tREADME.md\n";
    const printed = fakeIo(`${SHA} fedcba9876543210fedcba9876543210fedcba98\n`, list);
    expect(main([SHA], printed.io)).toBe(0);
    expect(printed.out.asked).toEqual([`parents ${SHA}`, `name-status ${SHA}`]);
    expect(printed.out.error).toEqual([]);
    expect(printed.out.log).toEqual([
      "2",
      "floor 0",
      "tests 0",
      "documents 1",
      "  README.md",
      "source 1",
      "  src/lib/a.ts",
      "other 0",
      "set apart",
      "deleted 1",
      "  src/old.ts",
      "renamed into an engine package 0",
      "engine package 0",
      "generated module 0",
      "lockfile 0",
      "generated test output 0",
    ]);

    const json = fakeIo(`${SHA} fedcba9876543210fedcba9876543210fedcba98\n`, list);
    expect(main(["--json", "abc1234"], json.io)).toBe(0);
    expect(json.out.log.length).toBe(1);
    expect(JSON.parse(json.out.log[0] as string)).toEqual({
      commit: "abc1234",
      number: 2,
      counted: { floor: [], tests: [], documents: ["README.md"], source: ["src/lib/a.ts"], other: [] },
      setApart: {
        deleted: ["src/old.ts"],
        "renamed into an engine package": [],
        "engine package": [],
        "generated module": [],
        lockfile: [],
        "generated test output": [],
      },
    });

    for (const argv of [[], ["--json"], ["HEAD"], ["abc"], [SHA, SHA], ["--text", SHA]]) {
      const usage = fakeIo("", "");
      expect(main(argv, usage.io)).toBe(2);
      expect(usage.out.error).toEqual(["Usage: bun scripts/switch-files.ts [--json] <commit sha>"]);
      expect(usage.out.asked).toEqual([]);
    }

    const merge = fakeIo(`${SHA} a b\n`, list);
    expect(main([SHA], merge.io)).toBe(1);
    expect(merge.out.error).toEqual([
      `switch-files: ${SHA} has 2 parents; the classifier reads a squash merge, which has one`,
    ]);
    expect(merge.out.asked).toEqual([`parents ${SHA}`]);

    const refused = fakeIo(`${SHA} a\n`, "X\tsrc/a.ts\n");
    expect(main([SHA], refused.io)).toBe(1);
    expect(refused.out.error).toEqual([
      'switch-files: line 1 "X\tsrc/a.ts" has the status X, which is none of A, M, D or R<score>',
    ]);
    expect(refused.out.log).toEqual([]);
  });
});

describe("the working tree", () => {
  /** Every tracked path, through git's own listing, so the check runs the same on every platform. */
  const tracked = (): string[] =>
    execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
      .split("\0")
      .filter((file) => file !== "");

  /**
   * The committed outputs a writer in the tree writes: each file directly in the `golden/` directory beside a test that
   * reads `UPDATE_GOLDEN`, and each file of the tree a regeneration line (`bun`, a module path, any arguments, `>`, a
   * JSON path) in a file under `tests/` writes.
   */
  function writtenOutputs(files: readonly string[], read: (file: string) => string): string[] {
    const outputs = new Set<string>();
    const tests = files.filter((file) => file.startsWith("tests/") && /\.(ts|tsx)$/.test(file));
    for (const file of tests) {
      const text = read(file);
      if (text.includes("process.env.UPDATE_GOLDEN")) {
        const golden = `${path.posix.dirname(file)}/golden/`;
        for (const candidate of files) {
          if (candidate.startsWith(golden) && !candidate.slice(golden.length).includes("/")) outputs.add(candidate);
        }
      }
      for (const match of text.matchAll(/\bbun (\S+\.ts)(?: [^\s>]+)* > (\S+\.json)\b/g)) {
        if (files.includes(match[2] as string)) outputs.add(match[2] as string);
      }
    }
    return [...outputs].sort();
  }

  test("every golden a writer in the tree writes is a generated test output", () => {
    const files = tracked();
    const outputs = writtenOutputs(files, (file) => readFileSync(path.join(ROOT, file), "utf8"));
    const unlisted = outputs.filter(
      (file) => classifySwitch(`M\t${file}\n`).setApart["generated test output"].length === 0,
    );

    expect(outputs.length).toBeGreaterThan(0);
    expect(unlisted).toEqual([]);
    for (const entry of GENERATED_TEST_OUTPUTS) expect(entry.writer.length).toBeGreaterThan(0);

    // The control: a planted golden test, a planted regeneration line and one that passes the module an argument are
    // each found and named.
    const planted: Record<string, string> = {
      "tests/unit/alpha/golden.test.ts": 'if (process.env.UPDATE_GOLDEN === "1") throw new Error("x");\n',
      "tests/unit/alpha/golden/one.txt": "",
      "tests/fixtures/alpha/writer.ts": " *   bun tests/fixtures/alpha/writer.ts > tests/fixtures/alpha/out.json\n",
      "tests/fixtures/alpha/out.json": "{}\n",
      "tests/unit/beta/one.test.ts": " *   bun tests/fixtures/alpha/writer.ts beta > tests/unit/beta/out.json\n",
      "tests/unit/beta/out.json": "{}\n",
    };
    const found = writtenOutputs(Object.keys(planted), (file) => planted[file] as string);
    expect(found).toEqual([
      "tests/fixtures/alpha/out.json",
      "tests/unit/alpha/golden/one.txt",
      "tests/unit/beta/out.json",
    ]);
    expect(
      found.filter((file) => classifySwitch(`M\t${file}\n`).setApart["generated test output"].length === 0),
    ).toEqual(found);
  });

  test("every generated test output entry matches a tracked file, and one that matches none is named", () => {
    expect(staleGeneratedTestOutputs(tracked())).toEqual([]);

    // The control: with the baseline and every connection form golden gone, both entries are named.
    const without = tracked().filter(
      (file) => file !== GENERATED_TEST_OUTPUTS[0]?.path && !file.startsWith("tests/unit/db/connection-form/golden/"),
    );
    expect(staleGeneratedTestOutputs(without)).toEqual([
      "GENERATED_TEST_OUTPUTS: tests/unit/isolation-ratchet.baseline.json matches no tracked file",
      "GENERATED_TEST_OUTPUTS: tests/unit/db/connection-form/golden/*.txt matches no tracked file",
    ]);
  });
});
