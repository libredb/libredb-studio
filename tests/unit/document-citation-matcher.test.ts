/**
 * The document citation matchers (tests/helpers/document-citation.ts), held to the forms the repository wrote and
 * the look-alikes they must leave alone: upstream and archive paths, URLs, globs, placeholders, template
 * substitutions and hyphenated words.
 *
 * The positive forms are planted in strings here, which the guard would read; the guard names this file in its
 * `PLANTED` list for that reason alone.
 */
import { describe, expect, test } from "bun:test";
import {
  type CitationContext,
  citationContext,
  citationScope,
  documentCitationFindings,
  markdownHeadings,
  readsText,
  resolveDocument,
} from "../helpers/document-citation";

const DOCUMENTS: Readonly<Record<string, string>> = {
  "docs/TOOLCHAIN.md":
    "# Toolchain\n\n## Workspace packages\n\n```md\n## Not a heading\n```\n\n### The packed library loads (`lib:load`) ##\n",
  "packages/acme/docs/acme.md": "# Acme\n\n## Read-only\n",
  "packages/acme-sdk/CONTRACT.md": "# Provider contract\n\n## Errors\n",
  "README.md": "# Studio\n",
  "docs/i18n/README.zh-CN.md": "# 快速开始\n",
  "docs/a b.md": "# Spaced\n",
  "docs/MARKS.md": "# a_b\n\n## नमस्ते\n\n## Ⓐ Plan\n",
};
const TRACKED = [...Object.keys(DOCUMENTS), "src/lib/db/factory.ts", "packages/acme/src/index.ts"];
const context: CitationContext = citationContext(TRACKED, (path) => DOCUMENTS[path] ?? "");
const found = (text: string, path = "src/lib/db/factory.ts") =>
  documentCitationFindings(path, text, context).map((finding) => `${finding.rule} ${finding.text}`);

describe("citationContext", () => {
  test("holds each document's anchors as GitHub generates them", () => {
    expect([...context.anchors("docs/TOOLCHAIN.md")]).toEqual([
      "toolchain",
      "workspace-packages",
      "the-packed-library-loads-libload",
    ]);
  });
});

describe("markdownHeadings", () => {
  test("reads each heading as written after its marks, outside fences, with a closing run of marks dropped", () => {
    expect(markdownHeadings("docs/TOOLCHAIN.md", DOCUMENTS["docs/TOOLCHAIN.md"])).toEqual([
      "Toolchain",
      "Workspace packages",
      "The packed library loads (`lib:load`)",
    ]);
  });

  test.each([
    ["a four-backtick fence holding a three-backtick line", "````\n```\n# Inside\n````\n\n## After", ["After"]],
    [
      "a backtick line whose info string holds a backtick, which opens no fence",
      "```a`b\n\n## After info",
      ["After info"],
    ],
    ["a tilde fence holding a backtick line", "~~~\n```\n~~~\n\n## After tilde", ["After tilde"]],
    ["front matter", "---\ntitle: x\n# not a heading\n---\n\n## Real", ["Real"]],
    ["an HTML block", "<div>\n# not a heading\n</div>\n\n## Real", ["Real"]],
    [
      "a setext heading, and a heading in a block quote and in a list item",
      "Setext\n===\n\n> ## Quoted\n\n- ## Listed",
      ["Setext", "Quoted", "Listed"],
    ],
    ["a closing run of marks only after a space", "## C#\n\n## C# ##", ["C#", "C#"]],
    ["a run of marks that does not end the line, or is escaped", "## E ##F\n\n## G \\#", ["E ##F", "G \\#"]],
    ["a closing run after a tab or followed by white space", "#\tTabbed\t#\n\n## Real ## \n", ["Tabbed", "Real"]],
    ["seven marks, which open no ATX heading (GitHub: `-seven`)", "####### seven\n---", ["####### seven"]],
    ["a setext heading in a block quote with a lazy line", "> Two\nlazy\n> ---", ["Two\nlazy"]],
    ["a byte-order mark before an ATX heading", "\ufeff# Title", ["Title"]],
    ["a setext heading indented and padded, trimmed (GitHub: `indented`)", "  Indented  \n  ==", ["Indented"]],
    ["an empty ATX heading (GitHub: no anchor)", "#\n\n## Real", ["", "Real"]],
    [
      "an empty ATX heading with a closing run (GitHub: no anchor)",
      "# #\n\n## ##\n\n- # #\n\n## Real ##",
      ["", "", "", "Real"],
    ],
  ])("reads the headings GitHub renders around %s", (_name, source, headings) => {
    expect(markdownHeadings("docs/x.md", source)).toEqual(headings);
  });

  test("an unclosed front matter is refused by file", () => {
    expect(() => markdownHeadings("docs/x.md", "---\ntitle: x\n# Gone")).toThrow(
      "docs/x.md: the front matter opened on line 1 is never closed",
    );
  });
});

describe("citationScope and readsText", () => {
  test("leaves out changelogs, lockfiles, public assets, recorded JSON captures and vendored grammars", () => {
    for (const path of [
      "CHANGELOG.md",
      "charts/libredb-studio/CHANGELOG.md",
      "bun.lock",
      "vscode-extension/package-lock.json",
      "public/x.js",
      "tests/fixtures/acme/capture.json",
      "packages/acme/tests/fixtures/legacy-register-row.json",
      "src/x/grammar.g4",
      "src/x/api.proto",
    ])
      expect(citationScope(path)).toBe(false);
  });

  test("reads code, Markdown, YAML, JSON and fixture scripts", () => {
    for (const path of [
      "src/lib/a.ts",
      "docs/MCP.md",
      "charts/x/values.yaml",
      "packages/acme-sdk/src/manifest/manifest.schema.json",
      "packages/acme/tests/fixtures/docker/seed.sh",
    ])
      expect(citationScope(path)).toBe(true);
  });

  test("a file with a NUL byte is binary and not read", () => {
    expect(readsText("PNG\0docs/gone.md")).toBe(false);
    expect(found("PNG\0docs/gone.md")).toEqual([]);
  });
});

describe("resolveDocument", () => {
  test("a repository-relative path names a tracked file as written", () => {
    expect(resolveDocument("src/a.ts", "docs/TOOLCHAIN.md", context)).toBe("docs/TOOLCHAIN.md");
    expect(resolveDocument("src/a.ts", "docs/providers/CONTRACT.md", context)).toBeNull();
  });

  test("a dotted path resolves beside the citing file or from the root, and names nothing outside the repository", () => {
    expect(resolveDocument("docs/x.md", "../README.md", context)).toBe("README.md");
    expect(resolveDocument(".github/workflows/x.yml", "./README.md", context)).toBe("README.md");
    expect(resolveDocument("CLAUDE.md", "../elsewhere/docs/AGENT.md", context)).toBeNull();
  });

  test("a path whose first directory is no top-level directory is an upstream or archive path and is not read", () => {
    expect(resolveDocument("src/a.ts", "doc/statuscodes.md", context)).toBeUndefined();
    expect(resolveDocument("src/a.ts", "package/README.md", context)).toBeUndefined();
  });
});

describe("documentCitationFindings", () => {
  test.each([
    [
      "a retired document in a docblock",
      " * (docs/providers/CONTRACT.md, clause",
      "missing-document docs/providers/CONTRACT.md",
    ],
    ["a retired document in backticks", "see `docs/PROVIDER_IMPORTS.md`", "missing-document docs/PROVIDER_IMPORTS.md"],
    [
      "a document outside the repository",
      "# ../elsewhere/docs/AGENT.md",
      "missing-document ../elsewhere/docs/AGENT.md",
    ],
    [
      "a missing title after a comma",
      'docs/TOOLCHAIN.md, "Phase four"',
      'missing-heading docs/TOOLCHAIN.md, "Phase four"',
    ],
    [
      "a missing title in parentheses",
      'docs/TOOLCHAIN.md ("Phase four")',
      'missing-heading docs/TOOLCHAIN.md, "Phase four"',
    ],
    ["a missing title past a backtick", '`docs/TOOLCHAIN.md`, "Gone"', 'missing-heading docs/TOOLCHAIN.md, "Gone"'],
    ["a clause id", "the lock (C-93) pins it", "clause-id C-93"],
    ["a manifest clause id", "clauses M-54 and", "clause-id M-54"],
    ["a suffixed clause id", "under S-6a", "clause-id S-6a"],
    [
      "a missing anchor after a path",
      "see docs/TOOLCHAIN.md#phase-four.",
      "missing-anchor docs/TOOLCHAIN.md#phase-four",
    ],
    [
      "a wrong-case anchor after a path",
      "(docs/TOOLCHAIN.md#Workspace-packages)",
      "missing-anchor docs/TOOLCHAIN.md#Workspace-packages",
    ],
    [
      "a missing anchor in a link to this repository's main branch",
      'url: "https://github.com/libredb/libredb-studio/blob/main/docs/TOOLCHAIN.md#gone"',
      "missing-anchor https://github.com/libredb/libredb-studio/blob/main/docs/TOOLCHAIN.md#gone",
    ],
    [
      "a missing anchor in a link to this repository's root, which shows README.md",
      "https://github.com/libredb/libredb-studio#gone",
      "missing-anchor https://github.com/libredb/libredb-studio#gone",
    ],
    [
      "a missing anchor in a templated link to this repository's tree",
      "[checks](https://github.com/${REPOSITORY}/blob/${VERSION}/docs/TOOLCHAIN.md#gone).",
      "missing-anchor https://github.com/${REPOSITORY}/blob/${VERSION}/docs/TOOLCHAIN.md#gone",
    ],
    [
      "a missing anchor in a link to a document on main through tree",
      "https://github.com/libredb/libredb-studio/tree/main/docs/TOOLCHAIN.md#gone",
      "missing-anchor https://github.com/libredb/libredb-studio/tree/main/docs/TOOLCHAIN.md#gone",
    ],
    [
      "a missing anchor in a templated link through tree",
      "https://github.com/${REPOSITORY}/tree/${REF}/docs/TOOLCHAIN.md#gone",
      "missing-anchor https://github.com/${REPOSITORY}/tree/${REF}/docs/TOOLCHAIN.md#gone",
    ],
    [
      "a missing anchor in a templated link on main",
      "https://github.com/${REPOSITORY}/blob/main/docs/TOOLCHAIN.md#gone",
      "missing-anchor https://github.com/${REPOSITORY}/blob/main/docs/TOOLCHAIN.md#gone",
    ],
    [
      "a missing non-ASCII anchor after a path",
      "see docs/TOOLCHAIN.md#快速 here",
      "missing-anchor docs/TOOLCHAIN.md#快速",
    ],
    [
      "a missing non-ASCII anchor in a link to this repository's main branch",
      "https://github.com/libredb/libredb-studio/blob/main/docs/TOOLCHAIN.md#快速 here",
      "missing-anchor https://github.com/libredb/libredb-studio/blob/main/docs/TOOLCHAIN.md#快速",
    ],
    [
      "a missing anchor of this repository's root with a trailing slash",
      "https://github.com/libredb/libredb-studio/#gone",
      "missing-anchor https://github.com/libredb/libredb-studio/#gone",
    ],
    [
      "a missing anchor of this repository's root on its readme tab",
      "https://github.com/libredb/libredb-studio?tab=readme-ov-file#gone",
      "missing-anchor https://github.com/libredb/libredb-studio?tab=readme-ov-file#gone",
    ],
    [
      "GitHub's readme anchor in a link to a document other than the root",
      "https://github.com/libredb/libredb-studio/blob/main/docs/TOOLCHAIN.md#readme",
      "missing-anchor https://github.com/libredb/libredb-studio/blob/main/docs/TOOLCHAIN.md#readme",
    ],
    [
      "a missing anchor in a link whose path is percent-encoded",
      "https://github.com/libredb/libredb-studio/blob/main/docs/a%20b.md#gone",
      "missing-anchor https://github.com/libredb/libredb-studio/blob/main/docs/a%20b.md#gone",
    ],
    [
      "a missing anchor that opens with an alphabetic symbol",
      "see docs/MARKS.md#ⓐ-gone",
      "missing-anchor docs/MARKS.md#ⓐ-gone",
    ],
    [
      "a missing anchor that opens with an alphabetic symbol in a link to this repository's main branch",
      "https://github.com/libredb/libredb-studio/blob/main/docs/MARKS.md#ⓐ-gone",
      "missing-anchor https://github.com/libredb/libredb-studio/blob/main/docs/MARKS.md#ⓐ-gone",
    ],
    ["a missing anchor holding a number the slug drops", "see docs/MARKS.md#a_b²", "missing-anchor docs/MARKS.md#a_b²"],
    [
      "a missing anchor holding a number the slug drops in a link to this repository's main branch",
      "https://github.com/libredb/libredb-studio/blob/main/docs/MARKS.md#a_b²",
      "missing-anchor https://github.com/libredb/libredb-studio/blob/main/docs/MARKS.md#a_b²",
    ],
    [
      "a malformed percent escape in an anchor",
      "https://github.com/libredb/libredb-studio/blob/main/README.md#a%zz",
      "missing-anchor https://github.com/libredb/libredb-studio/blob/main/README.md#a%zz",
    ],
  ])("finds %s", (_name, text, expected) => {
    expect(found(text)).toEqual([expected]);
  });

  test("finds every clause id of a range", () => {
    expect(found("clauses C-91 to C-94, E-9 and V-2")).toEqual([
      "clause-id C-91",
      "clause-id C-94",
      "clause-id E-9",
      "clause-id V-2",
    ]);
  });

  test("names the one-based line of each finding", () => {
    const findings = documentCitationFindings("src/a.ts", "first\nsecond docs/gone/x.md\n", context);
    expect(findings).toEqual([{ path: "src/a.ts", line: 2, rule: "missing-document", text: "docs/gone/x.md" }]);
  });

  test.each([
    ["a tracked document", "see docs/TOOLCHAIN.md"],
    ["a heading after a comma", 'docs/TOOLCHAIN.md, "Workspace packages"'],
    ["a heading with code in parentheses", 'docs/TOOLCHAIN.md ("The packed library loads (`lib:load`)")'],
    ["a URL", "https://github.com/libredb/libredb-studio/blob/main/docs/gone.md"],
    ["an upstream path", "grpc's doc/statuscodes.md table"],
    ["a placeholder", "packages/<name>/docs/<type-id>.md"],
    ["a glob", "docs/**/*.md"],
    ["a template substitution", "`${dir}/docs/gone.md`"],
    ["a path pinned at a commit", "docs/gone/x.md@6db7f11c0 as link target"],
    ["a bare root document", "CONTRIBUTING.md"],
    ["a quoted path then a quoted word, as code", '["docs/TOOLCHAIN.md", "Gone"]'],
    ["a hyphenated word", "re-run the E-mail test and the C-style loop on a CI-1 runner"],
    ["a version or a file name", "v1.C-2 and x/C-3 and C-4.md"],
    ["an anchor of the document", "docs/TOOLCHAIN.md#workspace-packages, then"],
    ["an anchor of a heading with code and a closing run", "`docs/TOOLCHAIN.md#the-packed-library-loads-libload`"],
    ["a percent-encoded anchor", "packages/acme/docs/acme.md#read%2Donly"],
    [
      "an anchor of a link to this repository's main branch",
      "https://github.com/libredb/libredb-studio/blob/main/docs/TOOLCHAIN.md#toolchain",
    ],
    [
      "a link to a tag of this repository",
      "https://github.com/libredb/libredb-studio/blob/0.9.28/docs/TOOLCHAIN.md#gone",
    ],
    ["a link to another repository", "https://github.com/libredb/other/blob/main/docs/TOOLCHAIN.md#gone"],
    ["an anchor of this repository's root", "https://github.com/libredb/libredb-studio#studio"],
    ["an anchor of this repository's root with a trailing slash", "https://github.com/libredb/libredb-studio/#studio"],
    [
      "an anchor of this repository's readme tab",
      "https://github.com/libredb/libredb-studio?tab=readme-ov-file#studio",
    ],
    [
      "GitHub's own readme anchor on the readme tab",
      "https://github.com/libredb/libredb-studio?tab=readme-ov-file#readme",
    ],
    ["a non-ASCII anchor of the document", "docs/i18n/README.zh-CN.md#快速开始"],
    ["an anchor holding an underscore", "docs/MARKS.md#a_b"],
    ["an anchor holding combining marks", "docs/MARKS.md#नमस्ते"],
    ["an anchor of a heading that opens with an alphabetic symbol", "docs/MARKS.md#ⓐ-plan"],
    [
      "an anchor of a link whose path is percent-encoded",
      "https://github.com/libredb/libredb-studio/blob/main/docs/a%20b.md#spaced",
    ],
    ["GitHub's own readme anchor of this repository's root", "https://github.com/libredb/libredb-studio#readme"],
    ["an anchor of a templated link", "https://github.com/${REPOSITORY}/tree/${REF}/docs/TOOLCHAIN.md#toolchain"],
    ["a templated repository root", "https://github.com/${REPOSITORY}#gone"],
    ["a repository whose name only starts with this one's", "https://github.com/libredb/libredb-studio-plugins#gone"],
    ["an issue reference", "fixed in libredb/libredb-studio#1"],
    [
      "a link to a file this repository does not track",
      "https://github.com/libredb/libredb-studio/blob/main/docs/GONE.md#gone",
    ],
  ])("leaves alone %s", (_name, text) => {
    expect(found(text)).toEqual([]);
  });

  test("reads the anchor of a dotted path in the document the path names beside the citing file", () => {
    expect(found("`../README.md#install`", "docs/x.md")).toEqual(["missing-anchor ../README.md#install"]);
    expect(found("`../README.md#studio`", "docs/x.md")).toEqual([]);
  });

  test("reads a link to this repository's main branch in a Markdown file too, bare, autolinked, fenced or linked", () => {
    const url = "https://github.com/libredb/libredb-studio/blob/main/docs/TOOLCHAIN.md#gone";
    const text = `see ${url} or <${url}>\n\n\`\`\`\n${url}\n\`\`\`\n[x](${url})`;
    expect(found(text, "docs/x.md")).toEqual([
      `missing-anchor ${url}`,
      `missing-anchor ${url}`,
      `missing-anchor ${url}`,
      `missing-anchor ${url}`,
    ]);
    expect(found("see docs/TOOLCHAIN.md#gone", "docs/x.md")).toEqual(["missing-anchor docs/TOOLCHAIN.md#gone"]);
  });
});
