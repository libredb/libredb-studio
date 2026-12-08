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
  "packages/provider-acme/docs/acme.md": "# Acme\n\n## Read-only\n",
  "packages/provider-sdk/CONTRACT.md": "# Provider contract\n\n## Errors\n",
  "README.md": "# Studio\n",
};
const TRACKED = [...Object.keys(DOCUMENTS), "src/lib/db/factory.ts", "packages/provider-acme/src/index.ts"];
const context: CitationContext = citationContext(TRACKED, (path) => DOCUMENTS[path] ?? "");
const found = (text: string, path = "src/lib/db/factory.ts") =>
  documentCitationFindings(path, text, context).map((finding) => `${finding.rule} ${finding.text}`);

describe("markdownHeadings", () => {
  test("reads each heading as written after its marks, outside fences, with a closing run of marks dropped", () => {
    expect(markdownHeadings(DOCUMENTS["docs/TOOLCHAIN.md"])).toEqual([
      "Toolchain",
      "Workspace packages",
      "The packed library loads (`lib:load`)",
    ]);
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
      "packages/provider-acme/tests/fixtures/legacy-register-row.json",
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
      "packages/provider-sdk/src/manifest/manifest.schema.json",
      "packages/provider-acme/tests/fixtures/docker/seed.sh",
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

  test("inside a workspace package a path may resolve against the package", () => {
    expect(resolveDocument("packages/provider-acme/src/index.ts", "docs/acme.md", context)).toBe(
      "packages/provider-acme/docs/acme.md",
    );
    expect(resolveDocument("src/a.ts", "docs/acme.md", context)).toBeNull();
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
    ["a package document from its package", 'docs/acme.md, "Read-only"'],
    ["a URL", "https://github.com/libredb/libredb-studio/blob/main/docs/gone.md"],
    ["an upstream path", "grpc's doc/statuscodes.md table"],
    ["a placeholder", "packages/provider-<name>/docs/<type-id>.md"],
    ["a glob", "docs/**/*.md"],
    ["a template substitution", "`${dir}/docs/gone.md`"],
    ["a path pinned at a commit", "docs/gone/x.md@6db7f11c0 as link target"],
    ["a bare root document", "CONTRIBUTING.md"],
    ["a quoted path then a quoted word, as code", '["docs/TOOLCHAIN.md", "Gone"]'],
    ["a hyphenated word", "re-run the E-mail test and the C-style loop on a CI-1 runner"],
    ["a version or a file name", "v1.C-2 and x/C-3 and C-4.md"],
  ])("leaves alone %s", (_name, text) => {
    expect(found(text, "packages/provider-acme/src/index.ts")).toEqual([]);
  });
});
