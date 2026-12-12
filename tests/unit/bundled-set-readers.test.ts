/**
 * The readers of the provider packages' workspace layout outside `packages/`: no tracked file outside `packages/` names
 * a provider package's workspace path on a line that is not a comment, except the files of a closed list, each under
 * its class with the class's reason. A Markdown file is prose and names a path in no code, so it is not read.
 *
 * A reader of a bundled package reads it through the bundled set (scripts/bundled-set.mjs), so no class holds one. One
 * class is debt: the files that read the SDK by its workspace path, which move to the installed SDK. The other classes
 * stay until the packages leave the repository. An entry whose file no longer names such a path on a code line fails, so the list only shrinks as the
 * readers move; a new reader fails until it reads the bundled set or is classified here.
 *
 * The census helpers under tests/helpers read the bundled set, never the workspace's provider package listing; the
 * one helper that still lists the workspace guards the packages' own layout.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { trackedFiles } from "../helpers/repo-text-scope";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..");

/** A provider package's workspace path prefix, spelled so that this file's own code matches none of its spellings. */
const WORKSPACE_PATH = ["packages", "/provider-"].join("");

/**
 * The closed list: every file outside `packages/` that names a provider package's workspace path on a code line, by
 * class, each class with what its readers are and what becomes of them.
 */
const READERS: Readonly<Record<string, { readonly reason: string; readonly files: readonly string[] }>> = {
  B: {
    reason:
      "reads a file of the provider SDK by its workspace path: debt, moves to a helper that resolves the installed SDK",
    files: [
      "tests/components/QueryEditor.test.tsx",
      "tests/helpers/package-catalog.ts",
      "tests/integration/storage/sqlite-credential-encryption-node-harness.ts",
      "tests/unit/db/claim-grants.test.ts",
      "tests/unit/db/connection-record-members.test.ts",
      "tests/unit/db/limiter-clause-anchoring-bounds.test.ts",
      "tests/unit/db/manifest-grant-form.test.ts",
      "tests/unit/db/manifest-vocabularies.test.ts",
      "tests/unit/db/sql-segments-compose.test.ts",
      "tests/unit/editor/editor-language-registry.test.ts",
      "tests/unit/lib/agent/declared-language-pack.test.ts",
      "tests/unit/lib/agent/package-console-request.test.ts",
      "tests/unit/lib/agent/package-request-reader.test.ts",
      "tests/unit/lib/db/connection-compose.test.ts",
      "tests/unit/lib/db/server-catalog.test.ts",
      "tests/unit/lib/engine-presentation.test.ts",
      "tests/unit/lib/provider-host/admission.test.ts",
      "tests/unit/lib/provider-host/core/contract-session.test.ts",
      "tests/unit/lib/provider-host/providers-lock.test.ts",
      "tests/unit/lib/provider-host/sql-writing-names.test.ts",
      "tests/unit/mcp/statement-arms.test.ts",
      "tests/unit/provider-sdk/call-surface-parity.test.ts",
      "tests/unit/sql/read-query-forms.test.ts",
      "vscode-extension/test/fakes/package-catalog.ts",
      "vscode-extension/test/fakes/planted-package.ts",
      "vscode-extension/test/unit/connections/profile.test.ts",
    ],
  },
  C: {
    reason:
      "tests or guards a package's own code, fixtures or layout, or the SDK's source: moves to the plugins repository, or splits into a Studio half that reads the installed set",
    files: [
      "e2e/helpers/firestore-stub.ts",
      "e2e/helpers/kubernetes-stub.ts",
      "e2e/helpers/rabbitmq-stub.ts",
      "e2e/netconf-provider.spec.ts",
      "scripts/core-engine-prose.ts",
      "scripts/generate-manifest-types.ts",
      "scripts/isolation-ratchet.ts",
      "scripts/out-of-tree-acceptance.ts",
      "scripts/providers-pack.ts",
      "scripts/sdk-pack.ts",
      "tests/helpers/grpc-seam-holdings.ts",
      "tests/helpers/provider-layout.ts",
      "tests/unit/ci-image-node.test.ts",
      "tests/unit/core-engine-prose.test.ts",
      "tests/unit/db/confirmation-gate-imports.test.ts",
      "tests/unit/db/connection-fields/census.test.ts",
      "tests/unit/db/grpc/sdk-binding.test.ts",
      "tests/unit/db/grpc/seam-guard.test.ts",
      "tests/unit/db/http/net-shared-implementations.test.ts",
      "tests/unit/db/provider-error-kinds.test.ts",
      "tests/unit/db/provider-triad.test.ts",
      "tests/unit/db/vector/content-guard.test.ts",
      "tests/unit/db/vector/seam-guard.test.ts",
      "tests/unit/helpers/provider-layout.test.ts",
      "tests/unit/isolation-ratchet.test.ts",
      "tests/unit/lib/agent/agent-admission-imports.test.ts",
      "tests/unit/lib/agent/plan-draft-boundary.test.ts",
      "tests/unit/lib/api/object-edit-wire.test.ts",
      "tests/unit/lib/api/retryable-readers.test.ts",
      "tests/unit/lib/client-import-graph.test.ts",
      "tests/unit/lib/db/provider-environment-scan.test.ts",
      "tests/unit/no-bind-then-close-port.test.ts",
      "tests/unit/no-missing-document-citations.test.ts",
      "tests/unit/package-imports.test.ts",
      "tests/unit/patched-dependencies.test.ts",
      "tests/unit/provider-package-builds.test.ts",
      "tests/unit/provider-sdk-published-form.test.ts",
      "tests/unit/provider-source-coupling-lint.test.ts",
      "tests/unit/schema-diff/migration-generator.test.ts",
      "tests/unit/scripts/out-of-tree-acceptance.test.ts",
      "tests/unit/scripts/providers-pack.test.ts",
    ],
  },
  D: {
    reason:
      "plants a fake provider package in a temporary tree for a Studio guard or script: stays as it is while its guard stays",
    files: [
      "tests/unit/bind-then-close-matcher.test.ts",
      "tests/unit/bundled-set.test.ts",
      "tests/unit/check-lib-load.test.ts",
      "tests/unit/db/register-package-row-census.test.ts",
      "tests/unit/document-citation-matcher.test.ts",
      "tests/unit/helpers/published-engines.test.ts",
      "tests/unit/scripts/bundled-providers.test.ts",
      "tests/unit/scripts/check-build-output.test.ts",
      "tests/unit/scripts/library-providers.test.ts",
      "tests/unit/scripts/providers-doc.test.ts",
      "tests/unit/security-check.test.ts",
      "tests/unit/shipped-engines.test.ts",
      "tests/unit/workspace-packages.test.ts",
    ],
  },
  E: {
    reason: "names the workspace layout in general, which still holds for packages/grant-register: stays",
    files: [
      "scripts/only-check.mjs",
      "scripts/security-check.mjs",
      "scripts/workspace-packages.mjs",
      "tests/helpers/source-plane.ts",
      "tests/unit/check-coverage.test.ts",
      "tests/unit/docker-workspace-install.test.ts",
      "tests/unit/lib/provider-host/package-open-failures.test.ts",
      "tests/unit/lib/provider-loader/packaging.test.ts",
      "tests/unit/package-gates.test.ts",
      "tests/unit/packaging-payload-prune.test.ts",
    ],
  },
  F: {
    reason:
      "a config, a generated file, a ledger or the bundled list itself: changes or goes when the packages leave the repository",
    files: [
      ".github/CODEOWNERS",
      ".github/workflows/ci.yml",
      ".github/workflows/security-scan.yml",
      ".gitignore",
      "bun.lock",
      "database-compose.yml",
      "distribution/bundled-providers.json",
      "eslint.config.mjs",
      "knip.json",
      "scripts/core-engine-prose.lists.json",
      "sonar-project.properties",
      "tests/unit/codeowners.test.ts",
      "tests/unit/isolation-parity-ledger.json",
      "tests/unit/scripts/switch-files.test.ts",
      "tests/unit/sonar-project-properties.test.ts",
      "vscode-extension/scripts/bundle-checks.mjs",
      "vscode-extension/test/unit/scripts/bundle-checks.test.ts",
    ],
  },
  H: {
    reason: "the word names something else: the list's own key, or the showcase's group of package channels",
    files: [
      "scripts/bundled-set.mjs",
      "scripts/generate-channel-showcase.mjs",
      "src/lib/distribution/channels.generated.ts",
      "src/lib/distribution/deploy-groups.ts",
      "tests/unit/generate-channel-showcase.test.ts",
    ],
  },
};

/** This file, whose own code spells what it looks for. */
const SELF = "tests/unit/bundled-set-readers.test.ts";

/** The comment openers of a file, by its name; none for a file whose format has no comment, such as JSON. */
function commentOpeners(file: string): readonly string[] {
  const name = path.posix.basename(file);
  const extension = path.posix.extname(name);
  if ([".ts", ".tsx", ".js", ".mjs", ".cjs", ".mts", ".cts", ".jsonc"].includes(extension)) return ["//", "/*", "*"];
  if ([".sh", ".yml", ".yaml", ".properties", ".toml", ".py"].includes(extension)) return ["#"];
  if (name.startsWith("Dockerfile") || [".gitignore", ".dockerignore", "CODEOWNERS"].includes(name)) return ["#"];
  if (extension === ".sql") return ["--"];
  if ([".html", ".xml", ".svg"].includes(extension)) return ["<!--"];
  return [];
}

/** Whether `file` is prose, whose every line is read as a comment. */
function isProse(file: string): boolean {
  return [".md", ".mdx"].includes(path.posix.extname(file));
}

/** The lines of `text` that are not a comment of `file`'s format, joined again, so a spelling may span lines. */
function codeText(file: string, text: string): string {
  const openers = commentOpeners(file);
  return text
    .split("\n")
    .filter((line) => !openers.some((opener) => line.trimStart().startsWith(opener)))
    .join("\n");
}

/**
 * Every spelling of a provider package's workspace path, or of a listing of the workspace's packages, that a reader may
 * build: the whole path; a `packages` segment followed by a `provider-` segment, as path pieces or a template; a
 * `packages` segment followed by a variable, as path pieces or a template; and a path call whose last piece is the
 * `packages` directory, which lists or reaches into the workspace; and the bare `packages` or `packages/` segment as a
 * string, which a reader compares or prefixes a workspace path with.
 */
const SPELLINGS: readonly RegExp[] = [
  new RegExp(WORKSPACE_PATH),
  /(["'`])packages\1\s*,\s*["'`]provider-/,
  /(["'`])packages\1\s*,\s*[A-Za-z_$]/,
  /`packages\/\$\{/,
  /\$\{PACKAGES_DIRECTORY\}\//,
  /\b(?:join|resolve)\([^()]*?(?:(["'`])packages\1|PACKAGES_DIRECTORY)\s*\)/,
  /(["'`])packages\/?\1(?!\s*:)/,
];

/**
 * Every tracked file outside `packages/` that spells a provider package's workspace path, or a listing of the
 * workspace's packages, in code: on lines that are not a comment, in any of {@link SPELLINGS}.
 */
function workspacePathReaders(): string[] {
  return trackedFiles(REPOSITORY_ROOT)
    .filter((file) => !file.startsWith("packages/") && !isProse(file) && file !== SELF)
    .filter((file) => {
      const text = readFileSync(path.join(REPOSITORY_ROOT, file), "utf8");
      if (!text.includes("packages") && !text.includes("PACKAGES_DIRECTORY")) return false;
      const code = codeText(file, text);
      return SPELLINGS.some((spelling) => spelling.test(code));
    })
    .sort();
}

/**
 * A read of the bundled list itself: a call of the list's readers, which answer its entries as workspace directories,
 * or a read of the list's file by its path.
 */
const LIST_READ =
  /\b(?:bundledProviderPackages|bundledList)\(|\(\s*["'`]distribution\/bundled-providers\.json["'`]\s*\)|["'`]distribution["'`]\s*,\s*["'`]bundled-providers\.json["'`]/;

/** A take of the list's entries, the `packages` its answer or its file holds. */
const LIST_ENTRIES = /\.packages\b|\{\s*packages\s*\}/;

/**
 * The files that read the bundled list's entries, each a workspace directory, instead of the bundled set's packages,
 * each with the reason it does. A reader of the entries joins its own path to a package's files onto each, which the
 * bundled set's `directory`, `manifestFile` and `name` answer, so any other file reads `bundledPackages`.
 */
const LIST_ENTRY_READERS: Readonly<Record<string, string>> = {
  "scripts/bundled-set.mjs": "the module that reads the list and answers the bundled set",
  "scripts/bundled-providers.ts":
    "the bundled step, which packs the listed workspace directories: it moves to an installed set on its own",
  "tests/unit/bundled-set.test.ts": "tests the module's reading of planted lists",
  "tests/unit/scripts/bundled-providers.test.ts": "tests the bundled step's reading of planted lists",
  "tests/unit/shipped-engines.test.ts":
    "holds the list's entries equal to the workspace's provider packages, the layout the set reads today",
};

/** Every tracked file outside `packages/` whose code reads the bundled list and takes its entries. */
function listEntryReaders(): string[] {
  return trackedFiles(REPOSITORY_ROOT)
    .filter((file) => !file.startsWith("packages/") && !isProse(file) && file !== SELF)
    .filter((file) => commentOpeners(file).length > 0)
    .filter((file) => {
      const code = codeText(file, readFileSync(path.join(REPOSITORY_ROOT, file), "utf8"));
      return LIST_READ.test(code) && LIST_ENTRIES.test(code);
    })
    .sort();
}

describe("the readers of the provider packages' workspace layout", () => {
  test("only the list's module, its bundled step and their tests read the bundled list's entries", () => {
    const readers = listEntryReaders();
    const listed = Object.keys(LIST_ENTRY_READERS);
    expect({
      unlisted: readers.filter((file) => !listed.includes(file)),
      stale: listed.filter((file) => !readers.includes(file)).sort(),
    }).toEqual({ unlisted: [], stale: [] });
  });

  test("every file outside packages/ that spells a provider package's workspace path in code is a classified reader", () => {
    const listed = Object.values(READERS).flatMap(({ files }) => files);
    expect(new Set(listed).size).toBe(listed.length);
    const readers = workspacePathReaders();
    expect({
      unclassified: readers.filter((file) => !listed.includes(file)),
      stale: listed.filter((file) => !readers.includes(file)).sort(),
    }).toEqual({ unclassified: [], stale: [] });
  });

  test("the census helpers read the bundled set, and only the layout guard lists the workspace's provider packages", () => {
    const listers = trackedFiles(REPOSITORY_ROOT)
      .filter((file) => file.startsWith("tests/helpers/"))
      .filter((file) =>
        /\bproviderPackageDirectories\b|\bPACKAGES_ROOT\b/.test(readFileSync(path.join(REPOSITORY_ROOT, file), "utf8")),
      );
    expect(listers).toEqual(["tests/helpers/provider-layout.ts"]);
  });
});
