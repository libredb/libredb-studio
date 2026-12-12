/**
 * The core engine prose guard: lines of core that name an engine in any letter case, by any word a provider manifest
 * declares (type id, display name, compatibility product, fence alias) or a spelling of `EXTRA_SPELLINGS`, counted per
 * tier and held to the committed baseline `tests/unit/core-engine-prose.baseline.json` so they may only fall.
 *
 * `scripts/core-engine-prose.ts` is a pure function over a file list, a reader and the bundled manifests, as the
 * isolation ratchet is, so every case here plants a small tree in memory with planted bundled manifests and planted
 * exclusion lists, and drives the command line through a planted `Io`; the last describe block measures the working tree with the committed lists and
 * holds it to the committed baseline.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  BASELINE_FILE,
  compareWithBaseline,
  GATE_COUNTERS,
  type Io,
  type Measurement,
  main,
  measure,
  type ProseLists,
  parseBaseline,
  PROSE_LISTS_FILE,
  parseProseLists,
  REPORT_COUNTERS,
  renderBaseline,
} from "../../scripts/core-engine-prose";
import { type BundledManifest, realIo } from "../../scripts/isolation-ratchet";

const ROOT = path.resolve(import.meta.dir, "../..");
const REGENERATE = "run bun run prose:baseline and commit the result";

type Files = Record<string, string>;

/** A planted bundled package's manifest, at the path a workspace package's manifest has. */
function manifest(
  directory: string,
  engines: readonly { id: string; displayName?: string; fenceAliases?: readonly string[] }[],
  products: readonly string[] = [],
): BundledManifest {
  const value = {
    engines: engines.map(({ id, displayName, fenceAliases }) => ({
      id,
      ...(displayName === undefined ? {} : { displayName }),
      ...(fenceAliases === undefined ? {} : { editor: { fenceAliases } }),
    })),
    ...(products.length === 0 ? {} : { compatibility: products.map((product) => ({ product })) }),
  };
  return { file: `packages/provider-${directory}/libredb-provider.json`, text: `${JSON.stringify(value, null, 2)}\n` };
}

/** One planted engine whose four words differ: id, display name, compatibility product and fence alias. */
const QUOKKA: readonly BundledManifest[] = [
  manifest("quokka", [{ id: "quokka", displayName: "Numbat Store", fenceAliases: ["qql"] }], ["Wombat Server"]),
];

/** The lists a planted case starts from: the product's name is not counted, no entry. */
const EMPTY_LISTS: ProseLists = {
  productWords: ["libredb"],
  extraSpellings: [],
  excludedPaths: [],
  otherSenses: [],
  markers: [],
  exactLines: [],
  jsonMembers: [],
  debt: [],
};

/** The planted tree of `files`, with `bundled` as the bundled set's manifests. */
function tree(files: Files, bundled: readonly BundledManifest[] = QUOKKA) {
  return {
    bundled,
    files: Object.keys(files).sort(),
    read: (file: string) => {
      const text = files[file];
      if (text === undefined) throw new Error(`fixture has no file ${file}`);
      return text;
    },
  };
}

/** The planted tree `files` with the bundled manifests `engines`, measured under `lists` over the empty lists. */
function measureFiles(
  files: Files,
  lists: Partial<ProseLists> = {},
  engines: readonly BundledManifest[] = QUOKKA,
): Measurement {
  return measure(tree(files, engines), { ...EMPTY_LISTS, ...lists });
}

/** The words of each counted line, in line order. */
function wordsPerLine(measured: Measurement): string[][] {
  return measured.hits.map((hit) => [...hit.words]);
}

/** A planted command line: the tree `files`, a committed baseline text or none, and what the command wrote and said. */
function plantedIo(files: Files, committed: string | null) {
  const out = { written: null as string | null, logs: [] as string[], errors: [] as string[] };
  const planted = tree(files);
  const io: Io = {
    list: () => planted.files,
    read: planted.read,
    bundled: () => planted.bundled,
    readBaseline: () => committed,
    writeBaseline: (text) => {
      out.written = text;
    },
    log: (line) => out.logs.push(line),
    error: (line) => out.errors.push(line),
  };
  return { io, out };
}

describe("the word list is read from the manifests at run time", () => {
  test("a planted engine's id, display name, compatibility product and fence alias each count on a source line", () => {
    const measured = measureFiles({
      "src/lib/planted.ts": [
        "// The quokka engine answers here.",
        "// Shown as Numbat Store in the catalog.",
        "// A wombat-server speaks the same wire.",
        "// A block tagged qql runs on it.",
        "// This line names no engine.",
        "",
      ].join("\n"),
    });
    expect(measured.words).toEqual(expect.arrayContaining(["quokka", "Numbat Store", "Wombat Server", "qql"]));
    expect(wordsPerLine(measured)).toEqual([["quokka"], ["numbatstore"], ["wombatserver"], ["qql"]]);
    expect(measured.hits.map((hit) => `${hit.file}:${hit.line}`)).toEqual([
      "src/lib/planted.ts:1",
      "src/lib/planted.ts:2",
      "src/lib/planted.ts:3",
      "src/lib/planted.ts:4",
    ]);
    expect(measured.baseline.counters["source.lines"]).toBe(4);
    expect(measured.baseline.counters["source.files"]).toBe(1);
    expect(measured.baseline.files.source).toEqual(["src/lib/planted.ts"]);
  });

  test("a word only an unlisted planted package states counts nowhere", () => {
    const bilby = manifest("bilby", [{ id: "bilby", displayName: "Bilby" }]);
    const measured = measureFiles({
      [bilby.file]: bilby.text,
      "src/lib/planted.ts": "// The bilby engine and the quokka engine.\n",
    });

    expect(measured.words).not.toContain("bilby");
    expect(wordsPerLine(measured)).toEqual([["quokka"]]);
  });

  test("a word stops counting when no manifest declares it any more", () => {
    const files = { "src/lib/planted.ts": "// The bilby engine answers here.\n" };
    expect(measureFiles(files).baseline.counters["source.lines"]).toBe(0);
    const withBilby = [...QUOKKA, manifest("bilby", [{ id: "bilby", displayName: "Bilby" }])];
    expect(measureFiles(files, {}, withBilby).baseline.counters["source.lines"]).toBe(1);
  });

  test("an extra spelling counts; one a manifest already declares, or whose engine no manifest serves, is stale", () => {
    const measured = measureFiles(
      { "src/lib/planted.ts": "// The Quok shorthand.\n" },
      {
        extraSpellings: [
          { spelling: "Quok", engine: "quokka" },
          { spelling: "QQL", engine: "quokka" },
          { spelling: "Bandicoot", engine: "bandicoot" },
        ],
      },
    );
    expect(wordsPerLine(measured)).toEqual([["quok"]]);
    expect(measured.stale.some((line) => line.includes("QQL"))).toBe(true);
    expect(measured.stale.some((line) => line.includes("Bandicoot") && line.includes("bandicoot"))).toBe(true);
    expect(measured.stale.some((line) => line.includes("Quok") && !line.includes("QQL"))).toBe(false);
  });

  test("the product's own name does not count, even where a manifest declares it", () => {
    const engines = [...QUOKKA, manifest("libredb", [{ id: "libredb", displayName: "LibreDB" }])];
    const measured = measureFiles({ "src/lib/planted.ts": "// LibreDB keeps its own store.\n" }, {}, engines);
    expect(measured.words.map((word) => word.toLowerCase())).not.toContain("libredb");
    expect(measured.baseline.counters["source.lines"]).toBe(0);
  });

  test("a frozen copy's files and a binary file are not read, and the grant register is core", () => {
    const measured = measureFiles({
      "packages/provider-quokka/src/index.ts": "// quokka\n",
      "packages/provider-sdk/src/planted.ts": "// quokka\n",
      "packages/provider-sdk/tests/planted.test.ts": "// quokka\n",
      "packages/grant-register/src/planted.ts": "// quokka\n",
      "src/lib/planted.bin": "quokka\0quokka\n",
    });
    expect(measured.baseline.files.source).toEqual(["packages/grant-register/src/planted.ts"]);
    expect(measured.report["tests.lines"]).toBe(0);
  });

  test("a bundled manifest that is not JSON, or whose engine has no string id, is refused by name", () => {
    const file = "packages/provider-bilby/libredb-provider.json";
    expect(() => measureFiles({}, {}, [{ file, text: "{ not json\n" }])).toThrow(`${file} is not JSON`);
    expect(() => measureFiles({}, {}, [{ file, text: "{}\n" }])).toThrow(`${file} has no engines array`);
    expect(() => measureFiles({}, {}, [{ file, text: '{"engines":[{"displayName":"Bilby"}]}\n' }])).toThrow(
      `${file} has an engine with no string id`,
    );
  });
});

describe("the matching rule", () => {
  /** Engines whose words sit inside other words: a word before a lower-case letter or inside a longer token. */
  const EDGE: readonly BundledManifest[] = [
    manifest("spark", [{ id: "spark", displayName: "Apache Spark" }]),
    manifest("s3", [{ id: "s3", displayName: "S3-compatible object storage" }]),
    manifest("postgres", [{ id: "postgres", displayName: "PostgreSQL" }], ["Materialize"]),
    manifest("mssql", [{ id: "mssql", displayName: "SQL Server" }]),
    manifest("redis", [{ id: "redis", displayName: "Redis" }]),
    manifest("oracle", [{ id: "oracle", displayName: "Oracle" }]),
  ];

  test.each([
    ["a word followed by a lower-case letter", "const sparkline = draw();", []],
    ["a word inside a longer lower-case word", "redistribute the rows", []],
    ["a plural", "two oracles agree", []],
    ["a word preceded by a lower-case letter", "const xpostgres = 1;", []],
    ["a word ending in a capital before another capital", "CREATE MATERIALIZED VIEW v", []],
    ["a word ending in a digit before another digit", "the s390x build", []],
    ["the product word on its own", "Materialize reads it", ["materialize"]],
    ["a word at a camel-case boundary", "const isPostgres = true;", ["postgres"]],
    ["a word before an underscore in upper case", "POSTGRES_URL=", ["postgres"]],
    ["a display name in upper snake case", "SQL_SERVER", ["sqlserver"]],
    ["a display name in camel case", "SqlServer", ["sqlserver"]],
    ["a display name in kebab case", "sql-server", ["sqlserver"]],
    ["a display name with its space", "a SQL Server answer", ["sqlserver"]],
    ["the longer word where two start at one place", "PostgreSQL", ["postgresql"]],
    ["a word in upper case", "ORACLE", ["oracle"]],
    ["a word before a scheme separator", "s3://bucket", ["s3"]],
    ["two words on one line, which count one line", "spark and redis", ["redis", "spark"]],
  ] as const)("%s", (_title, line, expected) => {
    const measured = measureFiles({ "src/lib/planted.ts": `${line}\n` }, {}, EDGE);
    expect(wordsPerLine(measured)).toEqual(expected.length === 0 ? [] : [[...expected]]);
    expect(measured.baseline.counters["source.lines"]).toBe(expected.length === 0 ? 0 : 1);
  });
});

describe("tiers", () => {
  test.each([
    ["src/lib/planted.ts", "source"],
    ["bin/planted.mjs", "source"],
    ["scripts/planted.ts", "source"],
    ["vscode-extension/src/planted.ts", "source"],
    ["vscode-extension/scripts/planted.mjs", "source"],
    ["packages/grant-register/src/planted.ts", "source"],
    ["docker/planted.mjs", "source"],
    ["docker/planted.sh", "source"],
    ["docker-entrypoint.sh", "source"],
    ["tests/unit/planted.test.ts", "tests"],
    ["e2e/planted.spec.ts", "tests"],
    ["vscode-extension/test/planted.test.ts", "tests"],
    ["packages/grant-register/tests/planted.test.ts", "tests"],
    ["playwright.config.ts", "tests"],
    ["playwright.planted.config.ts", "tests"],
    ["docker/quokka/init.sh", "config"],
    ["Dockerfile", "config"],
    ["charts/planted/values.yaml", "config"],
    [".env.example", "config"],
    ["package.json", "config"],
  ] as const)("%s is in the %s tier", (file, tier) => {
    const measured = measureFiles({ [file]: "the quokka engine\n" });
    expect(measured.hits.map((hit) => hit.tier)).toEqual([tier]);
    expect(measured.baseline.counters["source.lines"]).toBe(tier === "source" ? 1 : 0);
    expect(measured.baseline.counters["config.lines"]).toBe(tier === "config" ? 1 : 0);
    expect(measured.report["tests.lines"]).toBe(tier === "tests" ? 1 : 0);
    expect(measured.report["tests.files"]).toBe(tier === "tests" ? 1 : 0);
  });
});

describe("exclusions", () => {
  const REASON = "a planted reason";

  test("an excluded path removes every line of the files it matches, and one that excludes nothing is stale", () => {
    const measured = measureFiles(
      { "docs/planted.md": "The quokka engine.\n", "src/lib/planted.ts": "// quokka\n" },
      {
        excludedPaths: [
          { paths: /^docs\//, reason: REASON },
          { paths: /^nowhere\//, reason: REASON },
        ],
      },
    );
    expect(measured.hits.map((hit) => hit.file)).toEqual(["src/lib/planted.ts"]);
    expect(measured.baseline.counters["config.lines"]).toBe(0);
    expect(measured.stale.some((line) => line.includes("nowhere"))).toBe(true);
    expect(measured.stale.some((line) => line.includes("docs"))).toBe(false);
  });

  test("another sense removes only its words under its paths, and one that removes nothing is stale", () => {
    const measured = measureFiles(
      {
        "src/lib/store/planted.ts": ["// quokka holds the rows", "// quokka beside qql", ""].join("\n"),
        "src/lib/planted.ts": "// quokka holds the rows\n",
      },
      {
        otherSenses: [
          { paths: /^src\/lib\/store\//, words: ["quokka"], reason: "the planted store's name" },
          { paths: /^src\/lib\/store\//, words: ["Wombat Server"], reason: "a planted sense that never occurs" },
        ],
      },
    );
    expect(measured.hits.map((hit) => `${hit.file}:${hit.line} ${hit.words.join(",")}`)).toEqual([
      "src/lib/planted.ts:1 quokka",
      "src/lib/store/planted.ts:2 qql",
    ]);
    expect(measured.stale.some((line) => line.includes("a planted sense that never occurs"))).toBe(true);
    expect(measured.stale.some((line) => line.includes("the planted store's name"))).toBe(false);
  });

  test("a marker removes its words on the lines that hold its token, and one that removes nothing is stale", () => {
    const measured = measureFiles(
      {
        "src/lib/planted.ts": ["const url = env.QUOKKA_STORE_URL; // quokka", "// the quokka engine", ""].join("\n"),
      },
      {
        markers: [
          { token: "QUOKKA_STORE_URL", words: ["quokka"], reason: REASON },
          { token: "NUMBAT_HOME", words: ["Numbat Store"], reason: REASON },
        ],
      },
    );
    expect(measured.hits.map((hit) => hit.line)).toEqual([2]);
    expect(measured.stale.some((line) => line.includes("NUMBAT_HOME"))).toBe(true);
    expect(measured.stale.some((line) => line.includes("QUOKKA_STORE_URL"))).toBe(false);
  });

  test("an exact line removes its words on that trimmed line of that file only, and one that matches nothing is stale", () => {
    const kept = 'export const SAMPLE = "quokka";';
    const measured = measureFiles(
      {
        "src/lib/planted.ts": `  ${kept}\n`,
        "src/lib/other.ts": `${kept}\n`,
      },
      {
        exactLines: [
          { file: "src/lib/planted.ts", line: kept, words: ["quokka"], reason: REASON },
          { file: "src/lib/planted.ts", line: "gone();", words: ["quokka"], reason: REASON },
        ],
      },
    );
    expect(measured.hits.map((hit) => hit.file)).toEqual(["src/lib/other.ts"]);
    expect(measured.stale.some((line) => line.includes("gone();"))).toBe(true);
    expect(measured.stale.some((line) => line.includes(kept))).toBe(false);
  });

  test("a debt path moves its source lines to the report counter source.debtLines; one with no line, or naming no issue, is stale", () => {
    const measured = measureFiles(
      {
        "src/lib/explain/quokka.ts": ["// quokka plan", "// qql plan", ""].join("\n"),
        "src/lib/planted.ts": "// quokka\n",
      },
      {
        debt: [
          { paths: /^src\/lib\/explain\//, issue: "#3255", reason: REASON },
          { paths: /^src\/lib\/discovery\//, issue: "#3256", reason: REASON },
          { paths: /^src\/lib\/planted\.ts$/, issue: "soon", reason: REASON },
        ],
      },
    );
    expect(measured.baseline.counters["source.lines"]).toBe(0);
    expect(measured.report["source.debtLines"]).toBe(3);
    expect(measured.stale.some((line) => line.includes("discovery"))).toBe(true);
    expect(measured.stale.some((line) => line.includes("soon"))).toBe(true);
    expect(measured.stale.some((line) => line.includes("explain"))).toBe(false);
  });

  test("a JSON member removes every word on the lines of its list, and one that removes nothing is stale", () => {
    const listing = JSON.stringify(
      { name: "planted", description: "Query quokka.", keywords: ["sql", "quokka", "Numbat Store"], tags: ["sql"] },
      null,
      2,
    );
    const measured = measureFiles(
      { "package.json": `${listing}\n`, "other.json": `${listing}\n` },
      {
        jsonMembers: [
          { file: "package.json", member: "keywords", reason: "the planted listing copy" },
          { file: "package.json", member: "tags", reason: "a planted member that names no engine" },
        ],
      },
    );
    expect(measured.hits.map((hit) => `${hit.file}:${hit.line} ${hit.words.join(",")}`)).toEqual([
      "other.json:3 quokka",
      "other.json:6 quokka",
      "other.json:7 numbatstore",
      "package.json:3 quokka",
    ]);
    expect(measured.report["excluded.wordLines"]).toBe(2);
    expect(measured.stale.some((line) => line.includes("a planted member that names no engine"))).toBe(true);
    expect(measured.stale.some((line) => line.includes("the planted listing copy"))).toBe(false);
  });

  test.each([
    ["not JSON", "quokka {\n"],
    ["a member that is not a list of strings", `${JSON.stringify({ keywords: "quokka" }, null, 2)}\n`],
    ["a list not written one item per line", '{ "keywords": ["quokka", "sql"] }\n'],
    [
      "a member key written twice",
      `${JSON.stringify({ keywords: ["quokka"], nested: { keywords: ["quokka"] } }, null, 2)}\n`,
    ],
  ] as const)("a JSON member in a file that is %s is refused by name", (_title, text) => {
    expect(() =>
      measureFiles(
        { "package.json": text },
        { jsonMembers: [{ file: "package.json", member: "keywords", reason: "the planted listing copy" }] },
      ),
    ).toThrow("package.json keywords");
  });

  test("an entry of any form with an empty reason is stale", () => {
    const measured = measureFiles(
      { "docs/planted.md": "quokka\n", "src/lib/planted.ts": "// quokka\n" },
      { excludedPaths: [{ paths: /^docs\//, reason: "" }] },
    );
    expect(measured.stale.some((line) => line.includes("docs") && line.includes("reason"))).toBe(true);
  });

  test("a planted tree with no entries has nothing stale", () => {
    expect(measureFiles({ "src/lib/planted.ts": "// quokka\n" }).stale).toEqual([]);
  });
});

describe("the gate", () => {
  const LOWER = { "src/lib/a.ts": "// quokka\n// numbat store\n" };

  test("a rise in source lines is refused by name, and a fall passes", () => {
    const committed = measureFiles(LOWER).baseline;
    const risen = measureFiles({ "src/lib/a.ts": "// quokka\n// numbat store\n// qql\n" }).baseline;
    const fallen = measureFiles({ "src/lib/a.ts": "// quokka\n" }).baseline;
    const worse = compareWithBaseline(committed, risen).filter((finding) => finding.kind === "worse");
    expect(worse.map((finding) => finding.message).join("\n")).toContain("source.lines");
    const fall = compareWithBaseline(committed, fallen);
    expect(fall.filter((finding) => finding.kind === "worse")).toEqual([]);
    expect(fall.some((finding) => finding.kind === "better" && finding.message.includes("source.lines"))).toBe(true);
  });

  test("a new file naming an engine is refused by name at an unchanged line count", () => {
    const committed = measureFiles(LOWER).baseline;
    const moved = measureFiles({ "src/lib/a.ts": "// quokka\n", "src/lib/b.ts": "// qql\n" }).baseline;
    expect(moved.counters["source.lines"]).toBe(committed.counters["source.lines"]);
    const worse = compareWithBaseline(committed, moved).filter((finding) => finding.kind === "worse");
    expect(worse.map((finding) => finding.message).join("\n")).toContain("src/lib/b.ts");
  });

  test("a rise in configuration lines is refused", () => {
    const committed = measureFiles({ Dockerfile: "# quokka\n" }).baseline;
    const risen = measureFiles({ Dockerfile: "# quokka\n# qql\n" }).baseline;
    const worse = compareWithBaseline(committed, risen).filter((finding) => finding.kind === "worse");
    expect(worse.map((finding) => finding.message).join("\n")).toContain("config.lines");
  });

  test("test lines are reported and never compared", () => {
    const committed = measureFiles({ "tests/unit/a.test.ts": "// quokka\n" });
    const risen = measureFiles({ "tests/unit/a.test.ts": "// quokka\n// qql\n", "tests/unit/b.test.ts": "// qql\n" });
    expect(risen.report["tests.lines"]).toBe(3);
    expect(risen.report["tests.files"]).toBe(2);
    expect(compareWithBaseline(committed.baseline, risen.baseline)).toEqual([]);
  });

  test("the baseline renders every gate counter and both file lists, and parses back to the same value", () => {
    const baseline = measureFiles({ ...LOWER, Dockerfile: "# qql\n" }).baseline;
    const text = renderBaseline(baseline);
    expect(text.endsWith("}\n")).toBe(true);
    expect(parseBaseline(text)).toEqual(baseline);
    const value = JSON.parse(text);
    expect(Object.keys(value.counters)).toEqual([...GATE_COUNTERS]);
    expect(value.files).toEqual({ source: ["src/lib/a.ts"], config: ["Dockerfile"] });
  });

  test("a baseline with an unknown or a missing counter is refused by name", () => {
    const value = JSON.parse(renderBaseline(measureFiles(LOWER).baseline));
    expect(() =>
      parseBaseline(JSON.stringify({ ...value, counters: { ...value.counters, "tests.lines": 1 } })),
    ).toThrow("tests.lines");
    const missing = Object.fromEntries(Object.entries(value.counters).filter(([name]) => name !== "config.files"));
    expect(() => parseBaseline(JSON.stringify({ ...value, counters: missing }))).toThrow("config.files");
  });
});

describe("the command line", () => {
  const FILES: Files = { "src/lib/a.ts": "// quokka\n// qql\n", "tests/unit/a.test.ts": "// qql\n" };

  test("with no argument it prints every gate counter and every report counter", () => {
    const { io, out } = plantedIo(FILES, null);
    expect(main([], io, EMPTY_LISTS)).toBe(0);
    for (const name of GATE_COUNTERS) expect(out.logs.some((line) => line.startsWith(`gate ${name} `))).toBe(true);
    for (const name of REPORT_COUNTERS) expect(out.logs.some((line) => line.startsWith(`report ${name} `))).toBe(true);
    expect(out.logs).toContain("gate source.lines 2");
    expect(out.logs).toContain("report tests.lines 1");
    expect(out.written).toBeNull();
  });

  test("--list prints each counted line under the given paths, with its words and tier", () => {
    const { io, out } = plantedIo(FILES, null);
    expect(main(["--list", "src/"], io, EMPTY_LISTS)).toBe(0);
    expect(out.logs).toEqual(["src/lib/a.ts:1\tquokka\tsource", "src/lib/a.ts:2\tqql\tsource"]);
  });

  test("--write writes the baseline when none exists", () => {
    const { io, out } = plantedIo(FILES, null);
    expect(main(["--write"], io, EMPTY_LISTS)).toBe(0);
    expect(out.written).toBe(renderBaseline(measure(tree(FILES), EMPTY_LISTS).baseline));
    expect(out.logs.join("\n")).toContain(BASELINE_FILE);
  });

  test("--write writes a lower baseline", () => {
    const committed = renderBaseline(measure(tree(FILES), EMPTY_LISTS).baseline);
    const lower = { ...FILES, "src/lib/a.ts": "// quokka\n" };
    const { io, out } = plantedIo(lower, committed);
    expect(main(["--write"], io, EMPTY_LISTS)).toBe(0);
    expect(out.written).toBe(renderBaseline(measure(tree(lower), EMPTY_LISTS).baseline));
  });

  test("--write refuses to raise a gate counter, writing nothing", () => {
    const committed = renderBaseline(measure(tree({ ...FILES, "src/lib/a.ts": "// quokka\n" }), EMPTY_LISTS).baseline);
    const { io, out } = plantedIo(FILES, committed);
    expect(main(["--write"], io, EMPTY_LISTS)).toBe(1);
    expect(out.written).toBeNull();
    expect(out.errors.join("\n")).toContain("source.lines");
    expect(out.errors.join("\n")).toContain("never raises");
  });

  test("--write refuses while an exclusion entry is stale, writing nothing", () => {
    const lists: ProseLists = { ...EMPTY_LISTS, excludedPaths: [{ paths: /^nowhere\//, reason: "a planted reason" }] };
    const { io, out } = plantedIo(FILES, null);
    expect(main(["--write"], io, lists)).toBe(1);
    expect(out.written).toBeNull();
    expect(out.errors.join("\n")).toContain("nowhere");
  });

  test("an unknown argument prints the usage and exits 2", () => {
    const { io, out } = plantedIo(FILES, null);
    expect(main(["--raise"], io, EMPTY_LISTS)).toBe(2);
    expect(out.errors.join("\n")).toContain("Usage");
  });
});

describe("the lists file", () => {
  /** A lists file's text, every list present and empty but the ones `members` sets. */
  function listsText(members: Record<string, unknown> = {}): string {
    return JSON.stringify({
      productWords: ["libredb"],
      extraSpellings: [],
      excludedPaths: [],
      debt: [],
      otherSenses: [],
      markers: [],
      exactLines: [],
      jsonMembers: [],
      ...members,
    });
  }

  test("each entry is read with its paths as a regular expression", () => {
    const lists = parseProseLists(
      listsText({
        extraSpellings: [{ spelling: "Quok", engine: "quokka" }],
        excludedPaths: [{ paths: "^docs/", reason: "a planted reason" }],
        debt: [{ paths: "^src/lib/explain/", issue: "#3255", reason: "a planted reason" }],
        otherSenses: [{ paths: "^src/lib/store/", words: ["quokka"], reason: "a planted reason" }],
        markers: [{ token: "QUOKKA_STORE_URL", words: ["quokka"], reason: "a planted reason" }],
        exactLines: [{ file: "src/lib/a.ts", line: "kept();", words: ["quokka"], reason: "a planted reason" }],
        jsonMembers: [{ file: "package.json", member: "keywords", reason: "a planted reason" }],
      }),
    );
    expect(lists.productWords).toEqual(["libredb"]);
    expect(lists.extraSpellings).toEqual([{ spelling: "Quok", engine: "quokka" }]);
    expect(lists.excludedPaths[0]?.paths.test("docs/a.md")).toBe(true);
    expect(lists.debt[0]?.paths.test("src/lib/explain/a.ts")).toBe(true);
    expect(lists.otherSenses[0]?.paths.test("src/lib/store/a.ts")).toBe(true);
    expect(lists.markers[0]?.token).toBe("QUOKKA_STORE_URL");
    expect(lists.exactLines[0]?.line).toBe("kept();");
    expect(lists.jsonMembers[0]?.member).toBe("keywords");
  });

  test.each([
    ["an unknown member", listsText({ engines: [] }), "engines"],
    ["a missing list", JSON.stringify({ productWords: ["libredb"] }), "extraSpellings"],
    [
      "an entry with an unknown member",
      listsText({ markers: [{ token: "T", words: [], reason: "r", x: 1 }] }),
      "markers[0]",
    ],
    ["an entry missing a member", listsText({ debt: [{ paths: "^a/", reason: "r" }] }), "debt[0]"],
    [
      "a path that is not a regular expression",
      listsText({ excludedPaths: [{ paths: "(", reason: "r" }] }),
      "excludedPaths[0]",
    ],
    [
      "words that are not strings",
      listsText({ otherSenses: [{ paths: "^a/", words: [1], reason: "r" }] }),
      "otherSenses[0]",
    ],
  ] as const)("%s is refused by name", (_title, text, name) => {
    expect(() => parseProseLists(text)).toThrow(name);
  });
});

describe("the working tree", () => {
  test("the working tree names engines in core on no more lines and files than the committed baseline, and a fall passes without a new baseline", () => {
    const lists = parseProseLists(readFileSync(path.join(ROOT, PROSE_LISTS_FILE), "utf8"));
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const measured = measure({ files: io.list(), read: io.read, bundled: io.bundled() }, lists);
    const committedText = io.readBaseline();
    if (committedText === null) throw new Error(`${BASELINE_FILE} is missing; ${REGENERATE}`);
    const committed = parseBaseline(committedText);

    for (const name of GATE_COUNTERS) {
      console.log(
        `gate ${name}: ${measured.baseline.counters[name]} (baseline ${committed.counters[name]}, only falls)`,
      );
    }
    for (const name of REPORT_COUNTERS) console.log(`report ${name}: ${measured.report[name]}`);

    const findings = compareWithBaseline(committed, measured.baseline);
    for (const finding of findings.filter((each) => each.kind === "better")) console.log(`better ${finding.message}`);

    expect(measured.stale).toEqual([]);
    expect(findings.filter((finding) => finding.kind === "worse").map((finding) => finding.message)).toEqual([]);
  }, 30_000);

  test("the source tier names no engine: no counted line, no counted file and no debt entry", () => {
    // The floor the closing sweep of #3258 reached. The baseline alone is not the floor: a fall passes without a new
    // baseline, so the measured tree and the committed baseline are both held at zero here.
    const lists = parseProseLists(readFileSync(path.join(ROOT, PROSE_LISTS_FILE), "utf8"));
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const measured = measure({ files: io.list(), read: io.read, bundled: io.bundled() }, lists);
    const committedText = io.readBaseline();
    if (committedText === null) throw new Error(`${BASELINE_FILE} is missing; ${REGENERATE}`);
    const committed = parseBaseline(committedText);

    expect(lists.debt).toEqual([]);
    expect(measured.report["source.debtLines"]).toBe(0);
    expect(
      measured.hits
        .filter((hit) => hit.tier === "source")
        .map((hit) => `${hit.file}:${hit.line} ${hit.words.join(" ")}`),
    ).toEqual([]);
    expect(measured.baseline.files.source).toEqual([]);
    expect({ lines: committed.counters["source.lines"], files: committed.counters["source.files"] }).toEqual({
      lines: 0,
      files: 0,
    });
    expect(committed.files.source).toEqual([]);
  }, 30_000);

  test("the two discovery exporters name no engine on any line once the debt list is emptied", () => {
    // The exporters read every engine fact from the bundled packages' manifests, so a debt entry that still covers
    // them removes no line of theirs; its lifting is left to the change that empties the entry's other files.
    const exporters = ["docker/discover.mjs", "docker/discover-kubernetes.mjs"];
    const lists = parseProseLists(readFileSync(path.join(ROOT, PROSE_LISTS_FILE), "utf8"));
    const io = realIo(ROOT, path.join(ROOT, BASELINE_FILE));
    const files = io.list();
    for (const exporter of exporters) expect(files).toContain(exporter);
    const measured = measure({ files, read: io.read, bundled: io.bundled() }, { ...lists, debt: [] });
    const hits = measured.hits.filter((hit) => exporters.includes(hit.file));
    expect(hits.map((hit) => `${hit.file}:${hit.line} ${hit.words.join(" ")}`)).toEqual([]);
  }, 30_000);
});
