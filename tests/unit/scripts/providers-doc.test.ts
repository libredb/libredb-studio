/**
 * The provider list generator: `scripts/providers-doc.ts` writes `docs/DATABASE_PROVIDERS.md` and one marked block in
 * README.md and each translation from the manifests of the packages `distribution/bundled/package.json` lists, and its
 * check mode fails on any of those files that differs from what it would write.
 *
 * The command is a pure function over a planted `Io`, as the core engine prose guard is, so every case here plants a
 * small tree in memory: manifests made from the SDK's smallest valid manifest, each package's package.json, and the
 * nine READMEs with their markers. The last case measures the working tree.
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import smallest from "@libredb/provider-sdk/smallest-manifest.json";
import {
  BLOCK_END,
  BLOCK_START,
  type Io,
  main,
  PROVIDERS_DOC,
  README_FILES,
  realIo,
} from "../../../scripts/providers-doc";

const ROOT = path.resolve(import.meta.dir, "../../..");

type Files = Record<string, string>;

/** One planted engine: its id, display name, and the products its compatibility rows name besides its own. */
interface PlantedEngine {
  readonly id: string;
  readonly displayName: string;
  readonly others?: readonly string[];
}

/** A planted package's manifest and package.json, made from the smallest valid manifest, one engine per entry. */
function plantPackage(directory: string, engines: readonly PlantedEngine[]): Files {
  const base = structuredClone(smallest) as unknown as ProviderManifest;
  const manifest: ProviderManifest = {
    ...base,
    engines: engines.map(({ id, displayName }) => Object.assign(structuredClone(base.engines[0]), { id, displayName })),
    compatibility: engines.flatMap(({ id, displayName, others = [] }) =>
      [displayName, ...others].map((product) =>
        Object.assign(structuredClone(base.compatibility[0]), { engine: id, product }),
      ),
    ),
  };
  return {
    [`${directory}/libredb-provider.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
    [`${directory}/package.json`]: `${JSON.stringify({ name: `@planted/${path.basename(directory)}` })}\n`,
  };
}

/** A README with an empty marked block between two paragraphs. */
function readme(name: string): string {
  return `# ${name}\n\nBefore the list.\n\n${BLOCK_START}\n${BLOCK_END}\n\nAfter the list.\n`;
}

/** Every README with an empty marked block. */
function readmes(): Files {
  return Object.fromEntries(README_FILES.map((file) => [file, readme(file)]));
}

const QUOKKA = plantPackage("packages/provider-quokka", [
  { id: "quokka", displayName: "Quokka Store", others: ["Wallaby Server", "Bilby"] },
  { id: "numbat", displayName: "Numbat" },
]);
const ECHIDNA = plantPackage("packages/provider-echidna", [{ id: "echidna", displayName: "Echidna" }]);
const UNLISTED = plantPackage("packages/provider-dingo", [{ id: "dingo", displayName: "Dingo" }]);
const LISTED = ["packages/provider-quokka", "packages/provider-echidna"];

/**
 * The bundled package at `directory` as the bundled set answers it, its path repository-relative: its name, by default
 * the one its planted package.json states, and its manifest file.
 */
function bundledAt(directory: string, name = `@planted/${path.basename(directory)}`) {
  return { name, manifestFile: `${directory}/libredb-provider.json` };
}

/** A planted Io over `files`, the bundled packages at `packages`, recording every write, log and error. */
function planted(files: Files, packages: readonly string[] = LISTED) {
  const written: Files = {};
  const errors: string[] = [];
  const logs: string[] = [];
  const io: Io = {
    packages: () => ({ ok: true, packages: packages.map((directory) => bundledAt(directory)) }),
    read: (file) => files[file] ?? null,
    write: (file, text) => {
      written[file] = text;
    },
    log: (line) => logs.push(line),
    error: (line) => errors.push(line),
  };
  return { io, written, errors, logs };
}

/** The files a write over `files` produces, merged over them. */
function generated(files: Files, packages: readonly string[] = LISTED): Files {
  const run = planted(files, packages);
  expect(main(["--write"], run.io)).toBe(0);
  expect(run.errors).toEqual([]);
  return { ...files, ...run.written };
}

/** The text between the markers of a written README. */
function block(text: string): string {
  const start = text.indexOf(BLOCK_START);
  const end = text.indexOf(BLOCK_END);
  return text.slice(start + BLOCK_START.length, end);
}

/** The section of the generated list headed by `## title`. */
function section(list: string, title: string): string {
  const start = list.indexOf(`\n## ${title}\n`);
  expect(start).toBeGreaterThan(-1);
  const next = list.indexOf("\n## ", start + 1);
  return list.slice(start, next === -1 ? undefined : next);
}

describe("the generated provider list", () => {
  test("renders one section per engine of every listed package, in display name order", () => {
    const files = generated({ ...QUOKKA, ...ECHIDNA, ...UNLISTED, ...readmes() });
    const list = files[PROVIDERS_DOC];
    const headings = list.split("\n").filter((line) => line.startsWith("## "));
    expect(headings).toEqual(["## Echidna", "## Numbat", "## Quokka Store"]);
    expect(section(list, "Quokka Store")).toContain("| Type id | `quokka` |");
    expect(section(list, "Quokka Store")).toContain("@planted/provider-quokka");
    expect(section(list, "Echidna")).toContain("@planted/provider-echidna");
    expect(list).not.toContain("Dingo");
  });

  test("a package is named as the bundled set names it, links to its npm page, and its package.json is not read", () => {
    const run = planted({ ...QUOKKA, ...readmes(), "packages/provider-quokka/package.json": "not JSON" });
    const io: Io = {
      ...run.io,
      packages: () => ({ ok: true, packages: [bundledAt("packages/provider-quokka", "@set/provider-quokka")] }),
    };
    expect(main(["--write"], io)).toBe(0);
    expect(run.errors).toEqual([]);
    const quokka = section(run.written[PROVIDERS_DOC], "Quokka Store");
    expect(quokka).toContain(
      "| Package | [`@set/provider-quokka`](https://www.npmjs.com/package/@set/provider-quokka) |",
    );
    expect(run.written[PROVIDERS_DOC]).not.toContain("](../");
  });

  test("a member left out is rendered at its absent reading", () => {
    const list = generated({ ...ECHIDNA, ...readmes() }, ["packages/provider-echidna"])[PROVIDERS_DOC];
    const echidna = section(list, "Echidna");
    const yesNo = (value: boolean) => (value ? "Yes" : "No");
    expect(absentReading("engines[].connection.defaults.port")).toBeNull();
    expect(echidna).toContain("| Default port | none |");
    expect(echidna).toContain("| Default host | none |");
    expect(echidna).toContain(`| Exposed to MCP clients | ${yesNo(absentReading("engines[].mcp.exposable"))} |`);
    expect(echidna).toContain(
      `| Statements run by MCP clients | ${yesNo(absentReading("engines[].mcp.statementRead"))} |`,
    );
    expect(absentReading("engines[].connection.declaredFields")).toEqual([]);
    expect(echidna).toContain("| Connection fields | none |");
    expect(absentReading("compatibility[].notes")).toEqual([]);
    expect(echidna).not.toContain("Notes on");
  });

  test("the README block is the engine names and each engine's other compatible products", () => {
    const files = generated({ ...QUOKKA, ...ECHIDNA, ...readmes() });
    const text = block(files["README.md"]);
    expect(text).toContain(
      [
        "| Engine | Other compatible products |",
        "| :--- | :--- |",
        "| Echidna |  |",
        "| Numbat |  |",
        "| Quokka Store | Wallaby Server, Bilby |",
      ].join("\n"),
    );
    expect(text).toContain(`(docs/DATABASE_PROVIDERS.md)`);
    for (const file of README_FILES) expect(block(files[file])).toBe(text);
    expect(files["README.md"]).toStartWith("# README.md\n\nBefore the list.\n\n");
    expect(files["README.md"]).toEndWith("\n\nAfter the list.\n");
  });

  test("a file without both markers is refused by name and nothing is written", () => {
    const files = { ...QUOKKA, ...readmes(), "README_ja.md": `# README_ja.md\n\n${BLOCK_START}\n` };
    const run = planted(files, ["packages/provider-quokka"]);
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors).toHaveLength(1);
    expect(run.errors[0]).toContain("README_ja.md");
    expect(run.errors[0]).toContain(BLOCK_END);
  });

  test("a manifest the validator refuses is refused by its file and nothing is written", () => {
    const manifest = JSON.parse(QUOKKA["packages/provider-quokka/libredb-provider.json"]) as ProviderManifest;
    const files = {
      ...QUOKKA,
      ...readmes(),
      "packages/provider-quokka/libredb-provider.json": JSON.stringify({ ...manifest, unknownMember: true }),
    };
    const run = planted(files, ["packages/provider-quokka"]);
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors.length).toBeGreaterThan(0);
    expect(run.errors.every((line) => line.startsWith("packages/provider-quokka/libredb-provider.json: "))).toBe(true);
  });

  test("check mode names each file that differs and exits 1", () => {
    const current = generated({ ...QUOKKA, ...ECHIDNA, ...readmes() });
    const clean = planted(current);
    expect(main(["--check"], clean.io)).toBe(0);
    expect(clean.errors).toEqual([]);

    const stale = { ...current, "README_ko.md": readme("README_ko.md"), [PROVIDERS_DOC]: "# stale\n" };
    const run = planted(stale);
    expect(main(["--check"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors.filter((line) => line.includes(PROVIDERS_DOC))).toHaveLength(1);
    expect(run.errors.filter((line) => line.includes("README_ko.md"))).toHaveLength(1);
    expect(run.errors.some((line) => line.includes("README.md:"))).toBe(false);
    expect(run.errors.join("\n")).toContain("bun run providers:docs");
  });

  test("a command line other than --write or --check is refused with the usage", () => {
    const run = planted({});
    expect(main([], run.io)).toBe(2);
    expect(main(["--write", "--check"], run.io)).toBe(2);
    expect(run.errors.every((line) => line.includes("--write") && line.includes("--check"))).toBe(true);
  });

  test("the working tree's generated list and nine README blocks are current", () => {
    const io = realIo(ROOT);
    const errors: string[] = [];
    const code = main(["--check"], {
      ...io,
      write: (file) => {
        throw new Error(`check mode wrote ${file}`);
      },
      log: () => {},
      error: (line) => errors.push(line),
    });
    expect(errors).toEqual([]);
    expect(code).toBe(0);
    expect(README_FILES).toHaveLength(9);
  });
});
