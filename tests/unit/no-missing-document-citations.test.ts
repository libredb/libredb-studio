/**
 * No tracked file cites a document that is not there, a section its document does not have, or a provider contract
 * clause id.
 *
 * A citation of a retired document or of a renamed section sends the reader nowhere, and nothing tells them it went
 * stale. The provider contract (packages/provider-sdk/CONTRACT.md) is numbered by its own sections and carries no
 * clause ids, so a `C-n`, `M-n`, `S-n`, `E-n` or `V-n` names nothing: a sentence states its rule instead, and names
 * the code, the test or the contract section that holds it.
 *
 * What is read and how a citation is told from an upstream path, a URL or a hyphenated word is described in
 * tests/helpers/document-citation.ts. Three closed lists hold the exceptions, each entry with its reason, and the
 * last test fails on an entry that no longer holds a finding, so a list only shrinks.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  citationContext,
  type DocumentCitationFinding,
  type DocumentCitationRule,
  documentCitationFindings,
} from "../helpers/document-citation";
import { trackedFiles } from "../helpers/repo-text-scope";

const ROOT = resolve(import.meta.dir, "../..");

/**
 * A provider package's manifest test that holds its grant reasons to the legacy register row quotes the row's words,
 * a citation of Studio's retired engine document included, to name what the package's reason restates.
 */
const LEGACY_REASON =
  "quotes the legacy register row's reason, which cites Studio's retired engine document, as the text it restates";

/** Test files that plant document paths and clause ids of their own, as the inputs of what they test. */
const PLANTED: Readonly<Record<string, string>> = {
  "tests/unit/document-citation-matcher.test.ts":
    "the matchers' own fixture test plants every form this guard refuses, in strings the guard would read",
  "tests/unit/bind-then-close-matcher.test.ts":
    "plants a Markdown path among the paths its matcher leaves out of scope",
  "tests/unit/claude-plugin-mirror-workflow.test.ts":
    "plants a second plugin's README in a scratch repository the mirror workflow must leave out",
  "tests/unit/core-engine-prose.test.ts":
    "plants Markdown files in the trees and path patterns the prose guard measures",
  "tests/unit/distribution-check.test.ts": "plants document paths as the inputs and answers of the guide link helpers",
  "tests/unit/doc-links.test.ts":
    "plants Markdown files and links, broken ones included, in the trees the link guard reads",
  "tests/unit/fixed-tool-count-matcher.test.ts": "plants a retired engine document among the paths its matcher scopes",
  "tests/unit/helm-chart-agent.test.ts":
    "asserts that the chart's agent warning no longer names the retired backlog document",
  "tests/unit/helpers/provider-layout.test.ts":
    "plants package documents in throwaway roots to show that a document claims no type-id",
  "tests/unit/isolation-ratchet.test.ts": "plants document paths in the trees the ratchet's counters measure",
  "tests/unit/lib/db/provider-imports.test.ts":
    "plants Markdown files in the trees the import scanner must leave alone",
  "tests/unit/scripts/switch-files.test.ts":
    "plants package and Studio document paths as the files a switch's diff classifies",
  "tests/unit/security-check.test.ts": "plants Markdown links in the posture pages the security check reads",
  "tests/unit/source-line-citation-matcher.test.ts":
    "plants document paths, retired ones included, as the files and texts the line citation matchers read",
  "packages/provider-cassandra/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-clickhouse/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-couchbase/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-db2/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-elasticsearch/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-libsql/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-milvus/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-mtconnect/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-neo4j/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-netconf/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-opcua/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-oracle/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-qdrant/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-redis/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-snmp/tests/unit/manifest.test.ts": LEGACY_REASON,
  "packages/provider-weaviate/tests/unit/manifest.test.ts": LEGACY_REASON,
};

/** Id-shaped tokens that are something other than a clause id, by the file that holds them. */
const NOT_A_CLAUSE: ReadonlyArray<{ readonly path: string; readonly id: string; readonly reason: string }> = [];

/** Path prefixes not yet swept, each removed by the pull request that sweeps it. */
const UNSWEPT: Readonly<Record<string, string>> = {
  "CLAUDE.md": "the maintainers restate CLAUDE.md's list of parked documents by hand when the sweep of tests/ lands",
};

const read = (path: string): string => readFileSync(resolve(ROOT, path), "utf8");

function allFindings(): DocumentCitationFinding[] {
  const tracked = trackedFiles(ROOT);
  const context = citationContext(tracked, read);
  return tracked.flatMap((path) => documentCitationFindings(path, read(path), context));
}

let cached: DocumentCitationFinding[] | undefined;
const findings = (): DocumentCitationFinding[] => {
  cached ??= allFindings();
  return cached;
};

const unswept = (path: string): boolean => Object.keys(UNSWEPT).some((prefix) => path.startsWith(prefix));
const notAClause = (finding: DocumentCitationFinding): boolean =>
  finding.rule === "clause-id" &&
  NOT_A_CLAUSE.some((entry) => entry.path === finding.path && entry.id === finding.text);

function refused(rule: DocumentCitationRule): string[] {
  return findings()
    .filter((finding) => finding.rule === rule && !Object.hasOwn(PLANTED, finding.path) && !unswept(finding.path))
    .filter((finding) => !notAClause(finding))
    .map((finding) => `${finding.path}:${finding.line} ${finding.text}`);
}

describe("no missing document citations", () => {
  test("no tracked file cites a document path that names no tracked file", () => {
    expect(refused("missing-document"), "point the path at its successor document, or remove it").toEqual([]);
  }, 120_000);

  test("a section title cited after a document path is a heading of that document", () => {
    expect(refused("missing-heading"), "cite the heading the document has now").toEqual([]);
  }, 120_000);

  test("no tracked file cites a provider contract clause id", () => {
    expect(refused("clause-id"), "delete the clause id and keep the rule its sentence states").toEqual([]);
  }, 120_000);

  test("every entry of PLANTED, NOT_A_CLAUSE and UNSWEPT still holds a finding", () => {
    const all = findings();
    const stale = [
      ...Object.keys(PLANTED).filter((path) => !all.some((finding) => finding.path === path)),
      ...NOT_A_CLAUSE.filter(
        (entry) =>
          !all.some(
            (finding) => finding.rule === "clause-id" && finding.path === entry.path && finding.text === entry.id,
          ),
      ).map((entry) => `${entry.path} ${entry.id}`),
      ...Object.keys(UNSWEPT).filter((prefix) => !all.some((finding) => finding.path.startsWith(prefix))),
    ];
    expect(stale, "remove each entry that no longer holds a finding").toEqual([]);
  }, 120_000);
});
