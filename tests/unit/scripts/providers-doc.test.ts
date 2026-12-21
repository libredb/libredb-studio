/**
 * The provider list generator: `scripts/providers-doc.ts` writes `docs/DATABASE_PROVIDERS.md` and one marked block in
 * README.md and each translation from the manifests of the packages `distribution/bundled/package.json` lists, and its
 * check mode fails on any of those files that differs from what it would write.
 *
 * The command is a pure function over a planted `Io`, as the core engine prose guard is, so every case here plants a
 * small tree in memory: manifests made from the SDK's smallest valid manifest, each package's package.json and each
 * engine's document, and the ten READMEs with their markers. The last case measures the working tree.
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

/** The plugins repository as a package.json's `repository.url` states it. */
const PLUGINS_REPOSITORY_URL = "git+https://github.com/libredb/libredb-studio-plugins.git";

/** The plugins repository's web address, which an engine's document link starts with. */
const PLUGINS_REPOSITORY = "https://github.com/libredb/libredb-studio-plugins";

/**
 * A planted package's manifest, package.json and one document per engine, made from the smallest valid manifest, one
 * engine per entry; its package.json names the plugins repository and the directory `providers/<key>`.
 */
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
  const key = path.basename(directory).replace(/^provider-/, "");
  const packageJson = {
    name: `@planted/${path.basename(directory)}`,
    version: PLANTED_VERSION,
    repository: { type: "git", url: PLUGINS_REPOSITORY_URL, directory: `providers/${key}` },
  };
  return {
    [`${directory}/libredb-provider.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
    [`${directory}/package.json`]: `${JSON.stringify(packageJson)}\n`,
    ...Object.fromEntries(engines.map(({ id }) => [`${directory}/docs/${id}.md`, `# ${id}\n`])),
  };
}

/** The version every planted package is bundled at. */
const PLANTED_VERSION = "1.2.3";

/** A README with an empty marked block between two paragraphs. */
function readme(name: string): string {
  return `# ${name}\n\nBefore the list.\n\n${BLOCK_START}\n${BLOCK_END}\n\nAfter the list.\n`;
}

/** Every README with an empty marked block. */
function readmes(): Files {
  return Object.fromEntries(README_FILES.map((file) => [file, readme(file)]));
}

const QUOKKA = plantPackage("planted/provider-quokka", [
  { id: "quokka", displayName: "Quokka Store", others: ["Wallaby Server", "Bilby"] },
  { id: "numbat", displayName: "Numbat" },
]);
const ECHIDNA = plantPackage("planted/provider-echidna", [{ id: "echidna", displayName: "Echidna" }]);
const UNLISTED = plantPackage("planted/provider-dingo", [{ id: "dingo", displayName: "Dingo" }]);
const LISTED = ["planted/provider-quokka", "planted/provider-echidna"];

/**
 * The bundled package at `directory` as the bundled set answers it, its paths repository-relative: its name, by default
 * the one its planted package.json states, its version, its package.json and its manifest file.
 */
function bundledAt(directory: string, name = `@planted/${path.basename(directory)}`) {
  return {
    name,
    version: PLANTED_VERSION,
    packageFile: `${directory}/package.json`,
    manifestFile: `${directory}/libredb-provider.json`,
  };
}

/** `files` with the package.json of the planted package at `directory` rewritten by `change`. */
function withPackageJson(files: Files, directory: string, change: (stated: Record<string, unknown>) => void): Files {
  const file = `${directory}/package.json`;
  const stated: Record<string, unknown> = JSON.parse(files[file]);
  change(stated);
  return { ...files, [file]: `${JSON.stringify(stated)}\n` };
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

  test("a package is named as the bundled set names it and links to its npm page", () => {
    const run = planted({ ...QUOKKA, ...readmes() });
    const io: Io = {
      ...run.io,
      packages: () => ({ ok: true, packages: [bundledAt("planted/provider-quokka", "@set/provider-quokka")] }),
    };
    expect(main(["--write"], io)).toBe(0);
    expect(run.errors).toEqual([]);
    const quokka = section(run.written[PROVIDERS_DOC], "Quokka Store");
    expect(quokka).toContain(
      "| Package | [`@set/provider-quokka`](https://www.npmjs.com/package/@set/provider-quokka) |",
    );
    expect(run.written[PROVIDERS_DOC]).not.toContain("](../");
  });

  test("each engine links its own document in the plugins repository at the bundled release's tag", () => {
    const list = generated({ ...QUOKKA, ...ECHIDNA, ...readmes() })[PROVIDERS_DOC];
    const tag = `@planted/provider-quokka@${PLANTED_VERSION}`;
    expect(section(list, "Quokka Store")).toContain(
      `| Document | [\`providers/quokka/docs/quokka.md\`](${PLUGINS_REPOSITORY}/blob/${tag}/providers/quokka/docs/quokka.md) |`,
    );
    expect(section(list, "Numbat")).toContain(
      `| Document | [\`providers/quokka/docs/numbat.md\`](${PLUGINS_REPOSITORY}/blob/${tag}/providers/quokka/docs/numbat.md) |`,
    );
    expect(section(list, "Echidna")).toContain(
      `(${PLUGINS_REPOSITORY}/blob/@planted/provider-echidna@${PLANTED_VERSION}/providers/echidna/docs/echidna.md)`,
    );
  });

  test("an engine whose package holds no document of its own is refused by package and engine, and nothing is written", () => {
    const engine = "numbat";
    const files: Files = { ...QUOKKA, ...ECHIDNA, ...readmes() };
    delete files[`planted/provider-quokka/docs/${engine}.md`];
    const run = planted(files);
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors).toEqual([
      `planted/provider-quokka/docs/${engine}.md: the file is missing, so the engine "${engine}" of @planted/provider-quokka has no document to link; the package must ship docs/${engine}.md.`,
    ]);
  });

  test("a package.json without a string repository directory is refused by package and engine, and nothing is written", () => {
    const files = withPackageJson({ ...ECHIDNA, ...readmes() }, "planted/provider-echidna", (stated) => {
      stated.repository = { type: "git", url: PLUGINS_REPOSITORY_URL };
    });
    const run = planted(files, ["planted/provider-echidna"]);
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors).toEqual([
      'planted/provider-echidna/package.json: @planted/provider-echidna does not state a string "repository.directory", so the document of its engine "echidna" has no link.',
    ]);
  });

  test("a package.json naming another repository is refused by package and engine, and nothing is written", () => {
    const foreign = (stated: Record<string, unknown>) => {
      stated.repository = {
        type: "git",
        url: "git+https://github.com/example/fork.git",
        directory: "providers/echidna",
      };
    };
    for (const change of [
      foreign,
      (stated: Record<string, unknown>) => {
        stated.repository = undefined;
      },
    ]) {
      const files = withPackageJson({ ...ECHIDNA, ...readmes() }, "planted/provider-echidna", change);
      const run = planted(files, ["planted/provider-echidna"]);
      expect(main(["--write"], run.io)).toBe(1);
      expect(run.written).toEqual({});
      expect(run.errors).toEqual([
        `planted/provider-echidna/package.json: @planted/provider-echidna does not state "repository.url" ${PLUGINS_REPOSITORY_URL}, so the document of its engine "echidna" has no link.`,
      ]);
    }
  });

  test("a member left out is rendered at its absent reading", () => {
    const list = generated({ ...ECHIDNA, ...readmes() }, ["planted/provider-echidna"])[PROVIDERS_DOC];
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

  test("the README block is an HTML table of the engine names, four to a row, each with its other compatible products", () => {
    const files = generated({ ...QUOKKA, ...ECHIDNA, ...readmes() });
    const text = block(files["README.md"]);
    expect(text).toContain(
      [
        "<table>",
        "<tr><td>Echidna</td><td>Numbat</td><td>Quokka Store<br><sub>Wallaby Server, Bilby</sub></td><td></td></tr>",
        "</table>",
      ].join("\n"),
    );
    expect(text).not.toContain("| Engine |");
    expect(text).toContain(`(docs/DATABASE_PROVIDERS.md)`);
    for (const file of README_FILES) {
      const link = path.posix.relative(path.posix.dirname(file), PROVIDERS_DOC);
      expect(block(files[file])).toBe(text.replace("(docs/DATABASE_PROVIDERS.md)", `(${link})`));
    }
    expect(files["README.md"]).toStartWith("# README.md\n\nBefore the list.\n\n");
    expect(files["README.md"]).toEndWith("\n\nAfter the list.\n");
  });

  test("the README block keeps the generated note, then the table, then one sentence linking the list", () => {
    const files = generated({ ...QUOKKA, ...ECHIDNA, ...readmes() });
    const lines = block(files["README.md"]).split("\n");
    expect(lines[0]).toBe("");
    expect(lines[1]).toStartWith("<!-- Generated by `bun run providers:docs`");
    expect(lines.slice(2, 4)).toEqual(["", "<table>"]);
    const close = lines.indexOf("</table>");
    expect(lines.slice(close + 1)).toEqual([
      "",
      expect.stringMatching(/^[^\n]*\[the provider list\]\(docs\/DATABASE_PROVIDERS\.md\)\.$/),
      "",
    ]);
  });

  test("the README table pads its last row with empty cells and starts a row after every fourth engine", () => {
    const zoo = plantPackage("planted/provider-zoo", [
      { id: "bilby", displayName: "Bilby" },
      { id: "dingo", displayName: "Dingo" },
    ]);
    const files = generated({ ...QUOKKA, ...ECHIDNA, ...zoo, ...readmes() }, [...LISTED, "planted/provider-zoo"]);
    const rows = block(files["README.md"])
      .split("\n")
      .filter((line) => line.startsWith("<tr>"));
    expect(rows).toEqual([
      "<tr><td>Bilby</td><td>Dingo</td><td>Echidna</td><td>Numbat</td></tr>",
      "<tr><td>Quokka Store<br><sub>Wallaby Server, Bilby</sub></td><td></td><td></td><td></td></tr>",
    ]);
  });

  test("the README table fills its rows exactly when the engine count is a multiple of four", () => {
    const zoo = plantPackage("planted/provider-zoo", [{ id: "bilby", displayName: "Bilby" }]);
    const files = generated({ ...QUOKKA, ...ECHIDNA, ...zoo, ...readmes() }, [...LISTED, "planted/provider-zoo"]);
    const rows = block(files["README.md"])
      .split("\n")
      .filter((line) => line.startsWith("<tr>"));
    expect(rows).toEqual([
      "<tr><td>Bilby</td><td>Echidna</td><td>Numbat</td><td>Quokka Store<br><sub>Wallaby Server, Bilby</sub></td></tr>",
    ]);
  });

  test("the README table names a compatible product once however many rows name it, and never the engine itself", () => {
    const fork = plantPackage("planted/provider-fork", [
      { id: "fork", displayName: "Forked Store", others: ["Mirror", "Forked Store", "Mirror", "Replica"] },
    ]);
    const files = generated({ ...fork, ...readmes() }, ["planted/provider-fork"]);
    expect(block(files["README.md"])).toContain(
      "<tr><td>Forked Store<br><sub>Mirror, Replica</sub></td><td></td><td></td><td></td></tr>",
    );
  });

  test("the README table escapes the characters HTML gives a meaning to, in names and products", () => {
    const odd = plantPackage("planted/provider-odd", [
      { id: "odd", displayName: 'R&D <Store> "one"', others: ["A&B <fork>"] },
    ]);
    const files = generated({ ...odd, ...readmes() }, ["planted/provider-odd"]);
    expect(block(files["README.md"])).toContain(
      "<tr><td>R&amp;D &lt;Store&gt; &quot;one&quot;<br><sub>A&amp;B &lt;fork&gt;</sub></td><td></td><td></td><td></td></tr>",
    );
  });

  test("a translation's block links the provider list relative to its own directory", () => {
    const files = generated({ ...QUOKKA, ...readmes() }, ["planted/provider-quokka"]);
    const translation = block(files["docs/i18n/README.ja.md"]);
    expect(translation).toContain(`[the provider list](../${path.posix.basename(PROVIDERS_DOC)})`);
    expect(translation).not.toContain("(docs/DATABASE_PROVIDERS.md)");
    expect(block(files["README.md"])).toContain("[the provider list](docs/DATABASE_PROVIDERS.md)");
  });

  test("a file without both markers is refused by name and nothing is written", () => {
    const files = { ...QUOKKA, ...readmes(), "docs/i18n/README.ja.md": `# README.ja.md\n\n${BLOCK_START}\n` };
    const run = planted(files, ["planted/provider-quokka"]);
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors).toHaveLength(1);
    expect(run.errors[0]).toContain("docs/i18n/README.ja.md");
    expect(run.errors[0]).toContain(BLOCK_END);
  });

  test("a manifest the validator refuses is refused by its file and nothing is written", () => {
    const manifest = JSON.parse(QUOKKA["planted/provider-quokka/libredb-provider.json"]) as ProviderManifest;
    const files = {
      ...QUOKKA,
      ...readmes(),
      "planted/provider-quokka/libredb-provider.json": JSON.stringify({ ...manifest, unknownMember: true }),
    };
    const run = planted(files, ["planted/provider-quokka"]);
    expect(main(["--write"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors.length).toBeGreaterThan(0);
    expect(run.errors.every((line) => line.startsWith("planted/provider-quokka/libredb-provider.json: "))).toBe(true);
  });

  test("check mode names each file that differs and exits 1", () => {
    const current = generated({ ...QUOKKA, ...ECHIDNA, ...readmes() });
    const clean = planted(current);
    expect(main(["--check"], clean.io)).toBe(0);
    expect(clean.errors).toEqual([]);

    const stale = {
      ...current,
      "docs/i18n/README.ko.md": readme("docs/i18n/README.ko.md"),
      [PROVIDERS_DOC]: "# stale\n",
    };
    const run = planted(stale);
    expect(main(["--check"], run.io)).toBe(1);
    expect(run.written).toEqual({});
    expect(run.errors.filter((line) => line.includes(PROVIDERS_DOC))).toHaveLength(1);
    expect(run.errors.filter((line) => line.includes("docs/i18n/README.ko.md"))).toHaveLength(1);
    expect(run.errors.some((line) => line.includes("README.md:"))).toBe(false);
    expect(run.errors.join("\n")).toContain("bun run providers:docs");
  });

  test("a command line other than --write or --check is refused with the usage", () => {
    const run = planted({});
    expect(main([], run.io)).toBe(2);
    expect(main(["--write", "--check"], run.io)).toBe(2);
    expect(run.errors.every((line) => line.includes("--write") && line.includes("--check"))).toBe(true);
  });

  test("the working tree's generated list and ten README blocks are current", () => {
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
    expect(README_FILES).toHaveLength(10);
  });
});
