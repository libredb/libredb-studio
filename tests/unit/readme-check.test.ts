import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkReadmes,
  commandSpans,
  findInstallTables,
  hasPlainHttpWarning,
  hasTranslationBanner,
  LOCALIZED,
} from "../../scripts/readme-check.mjs";
import { parseTables } from "../../scripts/markdown-tables.mjs";

// The localized READMEs (#317) duplicate the install commands from README.md,
// and nothing else in the repo notices when they drift. The bugs this guard
// exists to catch are real ones that shipped in review: a Homebrew row missing
// `brew trust` and a Helm row that only added a repo. The engine list is a
// generated block (scripts/providers-doc.ts), which this guard does not read.
const SCRIPT = path.resolve(import.meta.dir, "../../scripts/readme-check.mjs");
const workDir = mkdtempSync(path.join(tmpdir(), "readme-check-test-"));

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function engineTable(engines: string[], indent = ""): string {
  const header = `${indent}| Database | Driver | Features |\n${indent}| :--- | :--- | :--- |\n`;
  return header + engines.map((e) => `${indent}| **${e}** | \`drv\` | stuff |`).join("\n");
}

function installTable(commands: string[], indent = ""): string {
  const header = `${indent}| Channel | Command |\n${indent}| :--- | :--- |\n`;
  return header + commands.map((c, i) => `${indent}| **c${i}** | \`${c}\` |`).join("\n");
}

const ENGINES = ["PostgreSQL", "MySQL", "Redis"];
const COMMANDS = ["docker run -d ghcr.io/libredb/libredb-studio:latest", "sudo snap install libredb-studio"];

/**
 * The blockquote every README carries under its quickstart. Only its shape matters to the
 * guard - a blockquote naming the variable - so the fixture text need not match the real one.
 */
const WARNING = "> Reaching Studio at anything but localhost or HTTPS needs `AUTH_COOKIE_SECURE=false`.";

/**
 * The blockquote every localized README carries above its first heading. Only its shape
 * matters to the guard - a blockquote whose link resolves to README.md from the file's own
 * directory - so the fixture need not be in any of the translated languages.
 */
const BANNER = "> This translation may lag behind the [English version](../../README.md).";

/** A localized README's name as LOCALIZED lists it, so a banner fixture resolves from its directory. */
const ZH = "docs/i18n/README.zh-CN.md";
const JA = "docs/i18n/README.ja.md";

function readme(engines = ENGINES, commands = COMMANDS, indent = ""): string {
  return `# Title\n\n${BANNER}\n\nprose\n\n${WARNING}\n\n${engineTable(engines, indent)}\n\nmore prose\n\n${installTable(commands, indent)}\n`;
}

/** README.md and every listed localized README, consistent, with `overrides` replacing or adding files. */
function fullSet(overrides: Record<string, string> = {}): Record<string, string> {
  return { "README.md": readme(), ...Object.fromEntries(LOCALIZED.map((name) => [name, readme()])), ...overrides };
}

/** The same file with its banner removed, for the exemption and the negative case. */
function withoutBanner(text: string): string {
  return text.replace(`${BANNER}\n\n`, "");
}

/** The same file with its warning blockquote removed, for the negative cases. */
function withoutWarning(text: string): string {
  return text.replace(`${WARNING}\n\n`, "");
}

function runCLI(files: Record<string, string>): { exitCode: number | null; stdout: string; stderr: string } {
  const root = mkdtempSync(path.join(workDir, "root-"));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  const result = Bun.spawnSync(["node", SCRIPT, "--root", root]);
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

describe("parseTables", () => {
  test("returns header and rows for each table, ignoring prose", () => {
    const tables = parseTables(readme());
    expect(tables).toHaveLength(2);
    expect(tables[0].header).toEqual(["Database", "Driver", "Features"]);
    expect(tables[0].rows).toHaveLength(3);
    expect(tables[0].rows[0]).toEqual(["**PostgreSQL**", "`drv`", "stuff"]);
  });

  test("tolerates the leading indentation README.md uses on its install table", () => {
    const tables = parseTables(readme(ENGINES, COMMANDS, "  "));
    expect(tables).toHaveLength(2);
    expect(tables[1].rows).toHaveLength(2);
  });

  test("ignores a pipe block with no delimiter row", () => {
    expect(parseTables("| not | a table |\n| still | not |\n")).toEqual([]);
  });

  test("reads a header and its delimiter alone as a table with no rows, as GitHub does", () => {
    expect(parseTables("| a | b |\n| :--- | :--- |\n")).toEqual([{ line: 1, header: ["a", "b"], rows: [] }]);
  });
});

describe("table lookup", () => {
  test("finds the install table by its docker run command", () => {
    const [table] = findInstallTables(parseTables(readme()));
    expect(table.rows).toHaveLength(2);
  });

  test("returns none when the marker row is absent", () => {
    const tables = parseTables(readme(["MySQL"], ["npx @libredb/studio"]));
    expect(findInstallTables(tables)).toEqual([]);
  });
});

describe("extraction", () => {
  test("commandSpans collects every code span in the table", () => {
    expect(commandSpans(findInstallTables(parseTables(readme()))[0])).toEqual(COMMANDS);
  });

  test("commandSpans reads a command holding an escaped pipe whole, as GitHub renders it", () => {
    const [table] = parseTables("| Channel | Command |\n| --- | --- |\n| X | `tool a \\| tee b` |\n");
    expect(commandSpans(table)).toEqual(["tool a | tee b"]);
  });

  test("commandSpans collects both commands from a two-command cell", () => {
    const table = { header: ["a", "b"], rows: [["**Flatpak**", "`one`<br>`two`"]] };
    expect(commandSpans(table)).toEqual(["one", "two"]);
  });

  test("commandSpans returns nothing for a link-only row", () => {
    const table = { header: ["a", "b"], rows: [["**deb**", "[Releases](https://example.com)"]] };
    expect(commandSpans(table)).toEqual([]);
  });

  test("commandSpans ignores code-formatted notes outside the command column", () => {
    // README.md's install table has a Notes column carrying `brew update` and
    // `sudo snap logs libredb-studio`. Those are not install commands, and
    // admitting them would let a localized file put a note in its Command cell.
    const table = {
      header: ["Channel", "Command", "Notes"],
      rows: [["**Homebrew**", "`brew install x`", "run `brew update` first"]],
    };
    expect(commandSpans(table)).toEqual(["brew install x"]);
  });

  test("commandSpans skips a row with no command column at all", () => {
    expect(commandSpans({ header: ["a", "b"], rows: [["only one cell"]] })).toEqual([]);
  });
});

describe("hasPlainHttpWarning", () => {
  // README.md carried the variable only as a row of its environment table, where a reader
  // following the quickstart never reaches it, while all five translations carried the
  // warning as a blockquote right under the quickstart. The blockquote is what the guard
  // keys on, because it is the one form that survives translation: the heading text is in
  // Chinese, Japanese, Spanish, Urdu and Hindi, but `AUTH_COOKIE_SECURE` is not.
  test("accepts a blockquote naming the variable", () => {
    expect(hasPlainHttpWarning(readme())).toBe(true);
  });

  test("rejects a file that names the variable only in a table row", () => {
    const tableOnly = "| `AUTH_COOKIE_SECURE` | no | drops the Secure flag |\n";
    expect(hasPlainHttpWarning(tableOnly)).toBe(false);
  });

  test("rejects a file that does not name the variable at all", () => {
    expect(hasPlainHttpWarning(withoutWarning(readme()))).toBe(false);
  });

  test("accepts the indented blockquote form", () => {
    expect(hasPlainHttpWarning("  > set `AUTH_COOKIE_SECURE=false` on a LAN")).toBe(true);
  });

  test("rejects a blockquote that does not name the variable", () => {
    expect(hasPlainHttpWarning("> Need Helm, Homebrew, Snap, winget, or deb/rpm?")).toBe(false);
  });
});

describe("hasTranslationBanner", () => {
  // Invariants 1 to 3 cannot see feature lists, counts, dates or measured numbers, so a
  // localized README can be stale in ways the guard never reports (#1055). The banner is
  // how the reader learns that. It has to sit above the first heading, because a banner
  // below the fold warns nobody, and its link has to reach README.md from the translation's
  // own directory, because naming the file that wins is the whole content of the warning.
  test("accepts a blockquote above the first heading whose link reaches README.md", () => {
    expect(hasTranslationBanner(`# Title\n\n${BANNER}\n\n## Quick Start\n\nprose\n`, ZH)).toBe(true);
  });

  test("accepts README.md by the link that reaches it from a file at the root", () => {
    const banner = "> This translation may lag behind the [English version](README.md).";
    expect(hasTranslationBanner(`# Title\n\n${banner}\n\n## Quick Start\n`, "README_xx.md")).toBe(true);
  });

  test("rejects a link that reaches no README.md from the translation's directory", () => {
    // The fixed string the guard used to look for: from docs/i18n/ it names a README.md beside the translation, which does not exist.
    const banner = "> This translation may lag behind the [English version](README.md).";
    expect(hasTranslationBanner(`# Title\n\n${banner}\n\n## Quick Start\n`, ZH)).toBe(false);
  });

  test("rejects a banner whose link reaches another root file", () => {
    const banner = "> This translation may lag behind the [English version](../../CONTRIBUTING.md).";
    expect(hasTranslationBanner(`# Title\n\n${banner}\n\n## Quick Start\n`, ZH)).toBe(false);
  });

  test("accepts a link to a README.md section", () => {
    const banner = "> This translation may lag behind the [English version](../../README.md#install).";
    expect(hasTranslationBanner(`# Title\n\n${banner}\n\n## Quick Start\n`, ZH)).toBe(true);
  });

  test("accepts a link written in angle brackets, as CommonMark allows", () => {
    const banner = "> This translation may lag behind the [English version](<../../README.md>).";
    expect(hasTranslationBanner(`# Title\n\n${banner}\n\n## Quick Start\n`, ZH)).toBe(true);
  });

  test("accepts a link with a query, which still names README.md", () => {
    const banner = "> This translation may lag behind the [English version](../../README.md?plain=1).";
    expect(hasTranslationBanner(`# Title\n\n${banner}\n\n## Quick Start\n`, ZH)).toBe(true);
  });

  test("rejects a root-absolute link, which not every renderer resolves", () => {
    const banner = "> This translation may lag behind the [English version](/README.md).";
    expect(hasTranslationBanner(`# Title\n\n${banner}\n\n## Quick Start\n`, ZH)).toBe(false);
  });

  test("rejects a banner that sits below the first heading", () => {
    expect(hasTranslationBanner(`# Title\n\n## Quick Start\n\n${BANNER}\n`, ZH)).toBe(false);
  });

  test("rejects a file with no banner at all", () => {
    expect(hasTranslationBanner("# Title\n\nprose\n\n## Quick Start\n", ZH)).toBe(false);
  });

  test("rejects a blockquote that does not link to README.md", () => {
    expect(hasTranslationBanner("> Need Helm, Homebrew, Snap, winget, or deb/rpm?\n\n## Quick Start\n", ZH)).toBe(
      false,
    );
  });

  test("accepts the RTL span form the Urdu translation uses", () => {
    const rtl = '> <span dir="rtl">aa [bb](../../README.md) cc</span>';
    expect(hasTranslationBanner(`# Title\n\n${rtl}\n\n## Quick Start\n`, "docs/i18n/README.ur.md")).toBe(true);
  });

  test("accepts a file that has no heading at all", () => {
    expect(hasTranslationBanner(`# Title\n\n${BANNER}\n`, ZH)).toBe(true);
  });

  test("rejects a prose line that links to README.md without the blockquote", () => {
    expect(hasTranslationBanner("See the [English version](../../README.md).\n\n## Quick Start\n", ZH)).toBe(false);
  });
});

describe("checkReadmes", () => {
  const canonical = readme();

  test("accepts a localized file that abridges the commands", () => {
    const localized = readme(ENGINES, [COMMANDS[0]]);
    expect(checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] })).toEqual([]);
  });

  test("reads no engine table: the engine list is a generated block the provider list check holds", () => {
    const localized = readme(["PostgreSQL", "Trino"]);
    expect(checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] })).toEqual([]);
  });

  test("rejects a command that does not appear verbatim in README.md", () => {
    // The Snap row shipped in #317 without its `sudo`. Keep the Docker row so
    // the table is still findable - the paraphrase is what must be caught.
    const localized = readme(ENGINES, [COMMANDS[0], "snap install libredb-studio"]);
    const violations = checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("snap install libredb-studio");
  });

  test("rejects a drifted command that holds an escaped pipe", () => {
    const localized = readme(ENGINES, [COMMANDS[0], "tool a \\| tee b"]);
    expect(checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] })).toEqual([
      `${ZH}: install command \`tool a | tee b\` does not appear verbatim in README.md`,
    ]);
  });

  test("rejects a drifted command below a lone pipe, which ends the table on GitHub and leaves the command in view", () => {
    const localized = readme(ENGINES, [COMMANDS[0], "snap install libredb-studio"]).replace(
      "| **c1** |",
      "|\n| **c1** |",
    );
    expect(checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] })).toEqual([
      `${ZH}: install command \`snap install libredb-studio\` does not appear verbatim in README.md`,
    ]);
  });

  test.each([
    ["a line of text", `Try \`${COMMANDS[0]}\` first.`],
    ["a row with the command in its second cell", `Docker | \`${COMMANDS[0]}\``],
  ])("rejects a drifted command when %s right under an earlier table holds the Docker command", (_name, line) => {
    const localized = readme(ENGINES, [COMMANDS[0], "snap install libredb-studio"]).replace(
      "\n\nmore prose",
      `\n${line}\n\nmore prose`,
    );
    expect(checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] })).toContain(
      `${ZH}: install command \`snap install libredb-studio\` does not appear verbatim in README.md`,
    );
  });

  test("rejects a code span in the first column of an install table, where no command is compared", () => {
    const localized = readme().replace("| **c1** |", "| **c1** \\|");
    expect(checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] })).toEqual([
      `${ZH}: \`${COMMANDS[1]}\` stands in the first column of the install table, where no command is compared with README.md`,
    ]);
  });

  test.each([
    ["a carriage return", "\r"],
    ["a carriage return and a line feed", "\r\n"],
  ])("reads a page whose lines end in %s as it reads one of line feeds", (_name, end) => {
    const text = readme(ENGINES, [COMMANDS[0], "snap install libredb-studio"]);
    const at = (page: string) => page.replaceAll("\n", end);
    expect(checkReadmes({ canonical: at(canonical), localized: [{ name: ZH, text: at(text) }] })).toEqual([
      `${ZH}: install command \`snap install libredb-studio\` does not appear verbatim in README.md`,
    ]);
  });

  test("rejects a localized command that only appears in README.md's Notes column", () => {
    const withNotes =
      `# Title\n\n${WARNING}\n\n${engineTable(ENGINES)}\n\n` +
      "| Channel | Command | Notes |\n| :--- | :--- | :--- |\n" +
      `| **Docker** | \`${COMMANDS[0]}\` | run \`brew update\` first |\n`;
    const localized = readme(ENGINES, [COMMANDS[0], "brew update"]);
    const violations = checkReadmes({ canonical: withNotes, localized: [{ name: ZH, text: localized }] });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("brew update");
  });

  test("reports every localized file, not just the first", () => {
    const broken = withoutWarning(readme());
    const violations = checkReadmes({
      canonical,
      localized: [
        { name: ZH, text: broken },
        { name: JA, text: broken },
      ],
    });
    expect(violations).toHaveLength(2);
  });

  test("reports a canonical file with no install table instead of throwing", () => {
    const violations = checkReadmes({ canonical: "# nothing", localized: [{ name: ZH, text: canonical }] });
    expect(violations[0]).toContain("README.md");
    expect(violations[0]).toContain("install table");
  });

  test("reports a localized file with no install table", () => {
    const localized = `# Title\n\n${engineTable(ENGINES)}\n`;
    const violations = checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] });
    expect(violations[0]).toContain("install table");
  });

  test("reports README.md when it is the file missing the plain-HTTP warning", () => {
    // The direction that actually shipped: every translation warned and the canonical
    // file did not, so the guard has to check the canonical side too.
    const violations = checkReadmes({
      canonical: withoutWarning(canonical),
      localized: [{ name: ZH, text: readme() }],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("README.md");
    expect(violations[0]).toContain("AUTH_COOKIE_SECURE");
  });

  test("reports a localized file missing its translation-lag banner", () => {
    const localized = withoutBanner(readme());
    const violations = checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(ZH);
    expect(violations[0]).toContain("translation-lag banner");
  });

  test("exempts README.md from the banner: it is the file the banner points at", () => {
    const violations = checkReadmes({
      canonical: withoutBanner(canonical),
      localized: [{ name: ZH, text: readme() }],
    });
    expect(violations).toEqual([]);
  });

  test("reports a localized file missing the plain-HTTP warning", () => {
    const violations = checkReadmes({
      canonical,
      localized: [{ name: JA, text: withoutWarning(readme()) }],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(JA);
  });

  test("a file missing both the warning and the banner reports both", () => {
    const localized = withoutBanner(withoutWarning(readme()));
    const violations = checkReadmes({ canonical, localized: [{ name: ZH, text: localized }] });
    expect(violations).toHaveLength(2);
    expect(violations.some((v) => v.includes("translation-lag banner"))).toBe(true);
    expect(violations.some((v) => v.includes("AUTH_COOKIE_SECURE"))).toBe(true);
  });
});

describe("readme-check CLI", () => {
  test("lists every localized README under docs/i18n by its BCP 47 name", () => {
    expect(LOCALIZED).toEqual([
      "docs/i18n/README.zh-CN.md",
      "docs/i18n/README.ja.md",
      "docs/i18n/README.es.md",
      "docs/i18n/README.ur.md",
      "docs/i18n/README.hi.md",
      "docs/i18n/README.pt-BR.md",
      "docs/i18n/README.ru.md",
      "docs/i18n/README.ko.md",
      "docs/i18n/README.id.md",
    ]);
  });

  test("passes on a consistent set and names the invariant it checked", () => {
    const { exitCode, stdout } = runCLI(fullSet({ [ZH]: readme(ENGINES, [COMMANDS[0]]) }));
    expect(exitCode).toBe(0);
    expect(stdout).toContain("OK");
    expect(stdout).toContain("install commands");
  });

  test("fails with the drift on stderr and points at the fix", () => {
    const { exitCode, stderr } = runCLI(
      fullSet({ [ZH]: readme(ENGINES, [COMMANDS[0], "snap install libredb-studio"]) }),
    );
    expect(exitCode).toBe(1);
    expect(stderr).toContain("snap install libredb-studio");
    expect(stderr).toContain("README.md");
  });

  test("fails on a listed localized file that does not exist, naming it", () => {
    // A move that leaves LOCALIZED behind would otherwise check nothing and still print OK.
    const files = fullSet();
    delete files[ZH];
    const { exitCode, stdout, stderr } = runCLI(files);
    expect(exitCode).toBe(1);
    expect(stderr).toContain(`${ZH}: the file is missing`);
    expect(stderr).not.toContain(JA);
    expect(stdout).not.toContain("OK");
  });

  test("fails on a translation whose banner link does not reach README.md from its directory", () => {
    const rootRelative = readme().replace("(../../README.md)", "(README.md)");
    const { exitCode, stderr } = runCLI(fullSet({ [JA]: rootRelative }));
    expect(exitCode).toBe(1);
    expect(stderr).toContain(`${JA}: no translation-lag banner`);
  });

  test("fails when README.md itself is missing", () => {
    const files = fullSet();
    delete files["README.md"];
    const { exitCode, stderr } = runCLI(files);
    expect(exitCode).toBe(1);
    expect(stderr).toContain("README.md");
  });

  test("defaults to the repo root and passes on the real files", () => {
    const result = Bun.spawnSync(["node", SCRIPT]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain("OK");
  });
});
