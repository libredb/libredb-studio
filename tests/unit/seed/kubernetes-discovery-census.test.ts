/**
 * The census of Kubernetes discovery: every case of tests/helpers/kubernetes-discovery/census-corpus.ts run end to end
 * and compared with the committed recording, tests/fixtures/kubernetes-discovery-census.json.
 *
 * A scanned case plants its objects in the fake API server, runs the exporter's `main` once with a fixed clock, and
 * records the requests it sent (method and path), its log lines, its exit code and the export it wrote. A crafted case
 * records the export it builds and sends nothing. Studio then parses each export and maps every database under the
 * published packages' catalog, with their function tables, and the recording keeps each database's id key and either
 * its whole connection with its Secret reference or the reason it is refused.
 *
 * WHY: discovery's per-kind facts are moving out of core into the provider packages, and the recording is what that
 * move must leave unchanged but for the differences it names, each shown as a diff of this file's fixture.
 *
 * The recording is a golden file: `UPDATE_GOLDEN=1` writes it from the current tree and the test then throws, so a
 * rewrite is never a silent pass (tests/unit/golden-update-guard.test.ts).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog, type ServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { mapKubernetesDatabase } from "@/lib/seed/kubernetes-discovery-contract";
import {
  KUBERNETES_DISCOVERY_EXPORT_VERSION,
  KUBERNETES_DISCOVERY_PROBLEMS,
  parseKubernetesDiscoveryExport,
} from "@/lib/seed/kubernetes-discovery-export";
import { main } from "../../../docker/discover-kubernetes.mjs";
import { CENSUS_CASES, type CensusCase, PlantedValues } from "../../helpers/kubernetes-discovery/census-corpus";
import { type FakeDiscoveryApi, startFakeDiscoveryApi } from "../../helpers/kubernetes-discovery/fake-api";
import { publishedPackageEngineDeclarations } from "../../helpers/published-engines";
import { publishedFunctionTables, publishedPackagesAdmitted } from "../../helpers/planted-client-catalog";

const RECORDING = join(import.meta.dir, "..", "..", "fixtures", "kubernetes-discovery-census.json");
const T0 = Date.parse("2026-12-07T08:00:00.000Z");
const CLUSTER_DOMAIN = "SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN";
const savedClusterDomain = process.env[CLUSTER_DOMAIN];

/**
 * The forms of the reasons the mapping gives from a database's Secret values and its host, names left out: each must
 * occur in the recording, so no reason of the mapping goes unrecorded.
 */
const MAPPING_SENTENCE_FORMS: readonly RegExp[] = [
  / has no username$/,
  / has no password$/,
  / has no dbname$/,
  / has no valid port$/,
  / has no user$/,
  / holds a user other than \S+$/,
  / has no host$/,
  / holds a host other than \S+$/,
  / holds a username other than \S+$/,
  / has no connectionString\.standard$/,
  / is not a \S+ connection string$/,
  / names no host$/,
  / names a host outside \S+$/,
  /^the resource's metadata\.name is not a single DNS label, which the host's Service name needs$/,
  /^the host is not a DNS name: it is over 253 characters$/,
  /^the host is not a DNS name: one of its labels is not 1 to 63 characters$/,
];

interface MappedDatabase {
  readonly key: string;
  readonly connection?: unknown;
  readonly secret?: unknown;
  readonly reason?: string;
}

interface CaseRecord {
  readonly name: string;
  readonly requests: readonly string[];
  readonly log: readonly string[];
  readonly exitCode: number | null;
  readonly export: unknown;
  readonly mapping: { readonly refused: string } | { readonly databases: readonly MappedDatabase[] };
}

let api: FakeDiscoveryApi;
let catalog: ServerCatalog;

beforeAll(async () => {
  api = await startFakeDiscoveryApi();
  // The packages bundled, as Studio's distribution ships them: the export's parser reads only a bundled package's kinds.
  const { admitted, rows } = publishedPackagesAdmitted({ bundled: true, functions: await publishedFunctionTables() });
  catalog = composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows));
});

afterAll(async () => {
  await api.close();
  forgetServerCatalog();
  if (savedClusterDomain === undefined) delete process.env[CLUSTER_DOMAIN];
  else process.env[CLUSTER_DOMAIN] = savedClusterDomain;
});

/** The export a crafted case's entries make: an ok scan of the case's namespaces at T0. */
function craftedExport(c: CensusCase, databases: readonly unknown[]): unknown {
  const at = new Date(T0).toISOString();
  return {
    version: KUBERNETES_DISCOVERY_EXPORT_VERSION,
    platform: "kubernetes",
    generatedAt: at,
    checkedAt: at,
    status: { ok: true },
    namespaces: c.namespaces.split(",").map((name) => ({ name, status: { ok: true } })),
    databases,
  };
}

/** What Studio maps the export `document` to, under the case's cluster domain and catalog. */
function mapped(c: CensusCase, document: unknown): CaseRecord["mapping"] {
  if (c.clusterDomain === undefined) delete process.env[CLUSTER_DOMAIN];
  else process.env[CLUSTER_DOMAIN] = c.clusterDomain;
  if (c.unserved === true) forgetServerCatalog();
  else installServerCatalog(catalog);
  try {
    const parsed = parseKubernetesDiscoveryExport(JSON.stringify(document));
    if (!parsed.ok) return { refused: parsed.reason };
    return {
      databases: parsed.value.databases.map((entry): MappedDatabase => {
        const result = mapKubernetesDatabase(entry);
        return result.ok
          ? { key: result.key, connection: result.connection, secret: result.secret }
          : { key: result.key, reason: result.reason };
      }),
    };
  } finally {
    forgetServerCatalog();
  }
}

/** One case run end to end, with every generated value written as its placeholder. */
async function run(c: CensusCase): Promise<CaseRecord> {
  api.reset();
  const values = new PlantedValues();
  let record: CaseRecord;
  if (c.crafted !== undefined) {
    const document = craftedExport(c, c.crafted(values));
    record = { name: c.name, requests: [], log: [], exitCode: null, export: document, mapping: mapped(c, document) };
  } else {
    c.plant?.({ api, values });
    const log: string[] = [];
    const exitCode = await main({
      env: api.env({ KUBERNETES_DISCOVERY_NAMESPACES: c.namespaces, KUBERNETES_DISCOVERY_KINDS: c.kinds }),
      now: () => T0,
      stdout: (line: string) => log.push(`out: ${line.trimEnd()}`),
      stderr: (line: string) => log.push(`err: ${line.trimEnd()}`),
    });
    const document = api.writtenExport();
    record = {
      name: c.name,
      requests: api.seen.map((request) => `${request.method} ${request.path}`),
      log,
      exitCode,
      export: document,
      mapping: mapped(c, document),
    };
  }
  return JSON.parse(values.placeholders(JSON.stringify(record))) as CaseRecord;
}

let census: Promise<readonly CaseRecord[]> | undefined;

/** Every case's record, run once for the file, one case after another on the one fake API server. */
function recordAll(): Promise<readonly CaseRecord[]> {
  census ??= (async () => {
    const records: CaseRecord[] = [];
    // oxlint-disable-next-line no-await-in-loop -- the cases share one fake API server, reset before each.
    for (const c of CENSUS_CASES) records.push(await run(c));
    return records;
  })();
  return census;
}

/** The committed recording, or the current tree's written over it under UPDATE_GOLDEN=1. */
async function recording(): Promise<readonly CaseRecord[]> {
  const actual = await recordAll();
  if (process.env.UPDATE_GOLDEN === "1") {
    writeFileSync(RECORDING, `${JSON.stringify({ cases: actual }, null, 2)}\n`);
    throw new Error("golden files written, commit them");
  }
  return (JSON.parse(readFileSync(RECORDING, "utf8")) as { cases: CaseRecord[] }).cases;
}

/** The census is a minute of exporter runs at most, well inside this bound on every platform. */
const CENSUS_TIMEOUT_MS = 120_000;

describe("Kubernetes discovery census", () => {
  test(
    "every census case sends the recorded requests and writes the recorded export",
    async () => {
      const expected = await recording();
      const actual = await recordAll();
      expect(actual.map((record) => record.name)).toEqual(expected.map((record) => record.name));
      for (const [index, record] of actual.entries()) {
        const { name, requests, log, exitCode } = record;
        expect({ name, requests, log, exitCode, export: record.export }).toEqual({
          name: expected[index].name,
          requests: expected[index].requests,
          log: expected[index].log,
          exitCode: expected[index].exitCode,
          export: expected[index].export,
        });
      }
    },
    CENSUS_TIMEOUT_MS,
  );

  test(
    "every exported database maps to the recorded connection, Secret and id, or to the recorded reason",
    async () => {
      const expected = await recording();
      const actual = await recordAll();
      expect(actual.map((record) => record.name)).toEqual(expected.map((record) => record.name));
      for (const [index, record] of actual.entries()) {
        expect({ name: record.name, mapping: record.mapping }).toEqual({
          name: expected[index].name,
          mapping: expected[index].mapping,
        });
      }
    },
    CENSUS_TIMEOUT_MS,
  );

  test(
    "the census holds every kind, every problem code and every refusal sentence of the mapping",
    async () => {
      const cases = await recording();
      const databases = cases.flatMap(
        (record) =>
          ((record.export as { databases?: unknown[] } | undefined)?.databases ?? []) as {
            kind: string;
            secret: { problem?: string };
          }[],
      );
      const reasons = cases.flatMap((record) =>
        "databases" in record.mapping ? record.mapping.databases.flatMap((entry) => entry.reason ?? []) : [],
      );
      const kinds = new Set(databases.map((entry) => entry.kind));
      const problems = new Set(databases.flatMap((entry) => entry.secret.problem ?? []));
      const declared = publishedPackageEngineDeclarations().flatMap(
        (engine) => (engine.resourceDiscovery as { kinds: { slug: string }[] } | undefined)?.kinds ?? [],
      );
      expect(declared.map(({ slug }) => slug).filter((kind) => !kinds.has(kind))).toEqual([]);
      expect(KUBERNETES_DISCOVERY_PROBLEMS.filter((problem) => !problems.has(problem))).toEqual([]);
      expect(MAPPING_SENTENCE_FORMS.filter((form) => !reasons.some((reason) => form.test(reason)))).toEqual([]);
    },
    CENSUS_TIMEOUT_MS,
  );
});
