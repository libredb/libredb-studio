/**
 * The readers of the provider packages' workspace layout outside `packages/`: no tracked file outside `packages/` names
 * a provider package's workspace path on a line that is not a comment, except the files of a closed list, each under
 * its class with the class's reason. A Markdown file is prose and names a path in no code, so it is not read.
 *
 * Two classes are debt: the files that read a bundled package or the SDK by its workspace path, which move to the
 * bundled set (scripts/bundled-set.mjs) and to the installed SDK. The other classes stay until the packages leave the
 * repository. An entry whose file no longer names such a path on a code line fails, so the list only shrinks as the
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

/** A provider package's workspace path prefix, spelled in two parts so this file's own code never names it. */
const WORKSPACE_PATH = ["packages", "provider-"].join("/");

/**
 * The closed list: every file outside `packages/` that names a provider package's workspace path on a code line, by
 * class, each class with what its readers are and what becomes of them.
 */
const READERS: Readonly<Record<string, { readonly reason: string; readonly files: readonly string[] }>> = {
  A: {
    reason:
      "reads a bundled package's manifest or the bundled list by its workspace path: debt, moves to the bundled set",
    files: [
      "e2e/milvus-provider.spec.ts",
      "e2e/oxia-provider.spec.ts",
      "e2e/qdrant-provider.spec.ts",
      "e2e/rabbitmq-provider.spec.ts",
      "tests/integration/storage/sqlite-credential-encryption-node-harness.ts",
      "tests/unit/lib/agent/declared-card.test.ts",
      "tests/unit/lib/storage/stored-record-corpus.test.ts",
      "vscode-extension/test/fakes/package-catalog.ts",
    ],
  },
  B: {
    reason:
      "reads a file of the provider SDK by its workspace path: debt, moves to a helper that resolves the installed SDK",
    files: [
      "tests/components/QueryEditor.test.tsx",
      "tests/helpers/package-catalog.ts",
      "tests/unit/db/claim-grants.test.ts",
      "tests/unit/db/connection-record-members.test.ts",
      "tests/unit/db/manifest-grant-form.test.ts",
      "tests/unit/db/manifest-vocabularies.test.ts",
      "tests/unit/db/sql-segments-compose.test.ts",
      "tests/unit/editor/editor-language-registry.test.ts",
      "tests/unit/lib/agent/declared-language-pack.test.ts",
      "tests/unit/lib/agent/package-console-request.test.ts",
      "tests/unit/lib/agent/package-request-reader.test.ts",
      "tests/unit/lib/db/connection-compose.test.ts",
      "tests/unit/lib/db/server-catalog.test.ts",
      "tests/unit/lib/provider-host/admission.test.ts",
      "tests/unit/lib/provider-host/core/contract-session.test.ts",
      "tests/unit/lib/provider-host/providers-lock.test.ts",
      "tests/unit/lib/provider-host/sql-writing-names.test.ts",
      "tests/unit/mcp/statement-arms.test.ts",
      "tests/unit/provider-sdk/call-surface-parity.test.ts",
      "tests/unit/sql/read-query-forms.test.ts",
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
      "scripts/generate-manifest-types.ts",
      "scripts/isolation-ratchet.ts",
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
      "tests/unit/db/vector/content-guard.test.ts",
      "tests/unit/db/vector/seam-guard.test.ts",
      "tests/unit/helpers/provider-layout.test.ts",
      "tests/unit/isolation-ratchet.test.ts",
      "tests/unit/lib/agent/agent-admission-imports.test.ts",
      "tests/unit/lib/agent/plan-draft-boundary.test.ts",
      "tests/unit/lib/api/object-edit-wire.test.ts",
      "tests/unit/lib/client-import-graph.test.ts",
      "tests/unit/no-bind-then-close-port.test.ts",
      "tests/unit/no-missing-document-citations.test.ts",
      "tests/unit/package-imports.test.ts",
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
      "vscode-extension/scripts/bundle-checks.mjs",
      "vscode-extension/test/unit/scripts/bundle-checks.test.ts",
    ],
  },
};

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

/** Every tracked file outside `packages/` that names a provider package's workspace path on a line that is not a comment. */
function workspacePathReaders(): string[] {
  return trackedFiles(REPOSITORY_ROOT)
    .filter((file) => !file.startsWith("packages/") && !isProse(file))
    .filter((file) => {
      const text = readFileSync(path.join(REPOSITORY_ROOT, file), "utf8");
      if (!text.includes(WORKSPACE_PATH)) return false;
      const openers = commentOpeners(file);
      return text.split("\n").some((line) => {
        if (!line.includes(WORKSPACE_PATH)) return false;
        const trimmed = line.trimStart();
        return !openers.some((opener) => trimmed.startsWith(opener));
      });
    })
    .sort();
}

describe("the readers of the provider packages' workspace layout", () => {
  test("every file outside packages/ that names a provider package's workspace path in code is a classified reader", () => {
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
