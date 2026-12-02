/**
 * The order the built-in samples are listed in (src/lib/seed/sample-order.ts): distribution data, not engine knowledge,
 * stated by distribution/sample-order.json, so no package orders itself and core names no engine to order them.
 *
 * The first case reads planted values; the second reads the committed file, the sample table and the manifests of the
 * packages distribution/bundled-providers.json lists; the third composes those packages as boot admits them and reads
 * which sample the sample service lists first under the committed order, after a planted order it refuses.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RegisterPackageRow } from "@libredb/grant-register";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { servedEngines } from "@/lib/db/server-catalog";
import { type AdmittedForCatalog, composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { forgetStorageLocation } from "@/lib/data-dir";
import { bundledPackageSamples } from "@/lib/provider-host/declared-samples";
import { samplePathVariable, sampleSeedId, sampleSwitchVariable } from "@/lib/seed/sample-names";
import { readSampleOrder, SAMPLE_ORDER_FILE, SampleOrderError } from "@/lib/seed/sample-order";
import { resetSampleSeedStates, SAMPLE_ORDER, SAMPLES, sampleAdmissions } from "@/lib/seed/samples";
import { bundledProviderPackages } from "../../../scripts/bundled-providers";
import { admittedFor, admittedManifest, packageRow, withCatalog, withSample } from "../../helpers/package-catalog";
import { publishedPackagesAdmitted } from "../../helpers/planted-client-catalog";

const REPOSITORY_ROOT = path.resolve(import.meta.dir, "..", "..", "..");

describe("the sample order", () => {
  test("the sample order is one list of distinct engine ids, and anything else is refused by name", () => {
    expect(readSampleOrder({ engines: ["acmeone", "acmetwo"] })).toEqual(["acmeone", "acmetwo"]);
    expect(readSampleOrder({ engines: [] })).toEqual([]);
    expect(Object.isFrozen(readSampleOrder({ engines: ["acmeone"] }))).toBe(true);

    const refusals: [unknown, string][] = [
      [null, "it is not an object"],
      [["acmeone"], "it is not an object"],
      [{}, "it holds no engines list"],
      [{ engines: "acmeone" }, "it holds no engines list"],
      [{ engines: [], order: [] }, 'it holds the member "order", which a sample order has not'],
      [{ engines: ["acmeone", 7] }, "the entry at 1 is not an engine id"],
      [{ engines: ["Acme"] }, "the entry at 0 is not an engine id"],
      [{ engines: ["acmeone", "acmetwo", "acmeone"] }, 'the engine "acmeone" is listed twice, at 0 and at 2'],
    ];
    for (const [value, why] of refusals) {
      expect(() => readSampleOrder(value)).toThrow(SampleOrderError);
      expect(() => readSampleOrder(value)).toThrow(
        `${SAMPLE_ORDER_FILE} is not a sample order: ${why}. It holds one member, engines, a list of distinct engine ids.`,
      );
    }
  });

  test("the committed sample order lists every row of the sample table in the table's order and every sample a bundled package's manifest states", () => {
    const committed = readSampleOrder(JSON.parse(readFileSync(path.join(REPOSITORY_ROOT, SAMPLE_ORDER_FILE), "utf8")));
    expect(SAMPLE_ORDER).toEqual(committed);

    const rows = [...SAMPLES.keys()];
    expect(committed.filter((engine) => rows.includes(engine as never))).toEqual(rows);

    const listed = bundledProviderPackages(REPOSITORY_ROOT);
    if (!listed.ok) throw new Error(listed.refusal);
    const declared = listed.packages.flatMap((directory) => {
      const manifest = JSON.parse(
        readFileSync(path.join(REPOSITORY_ROOT, ...directory.split("/"), "libredb-provider.json"), "utf8"),
      ) as { engines: { id: string; sample?: unknown }[] };
      return manifest.engines.filter(({ sample }) => sample !== undefined).map(({ id }) => id);
    });
    for (const engine of declared) expect(committed).toContain(engine);
  });
});

/** The planted engine of the refused order: a bundled package's, declaring a sample, granted no statement language. */
const PLANTED_ENGINE = "acmeleadnoagent";

/** The variables the leading sample case sets or clears, restored after it. */
const ENV_KEYS = [
  "GOVERNANCE_SOURCE",
  "KUBERNETES_ACCESS_REVIEW",
  "LIBREDB_ENABLED_PROVIDERS",
  "SEED_ASSETS_DIR",
  "STORAGE_SQLITE_PATH",
  ...new Set(
    [...SAMPLE_ORDER, PLANTED_ENGINE].flatMap((engine) => [sampleSwitchVariable(engine), samplePathVariable(engine)]),
  ),
];

describe("the sample listed first", () => {
  const saved: Record<string, string | undefined> = {};
  let directory = "";

  beforeEach(() => {
    directory = mkdtempSync(path.join(tmpdir(), "sample-order-lead-"));
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.STORAGE_SQLITE_PATH = path.join(directory, "libredb-storage.db");
    // A test run considers only a sample whose path override is set (`sampleConsidered`).
    for (const engine of [...SAMPLE_ORDER, PLANTED_ENGINE]) {
      process.env[samplePathVariable(engine)] = path.join(directory, `${engine}.sample`);
    }
    resetSampleSeedStates();
    forgetStorageLocation();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetSampleSeedStates();
    forgetStorageLocation();
    rmSync(directory, { recursive: true, force: true });
  });

  /**
   * What the sample service lists first under `order`, from `admitted` composed against Studio's register with `rows`
   * added, as boot hands it the bundled packages' declared samples: whether it is the order's first entry, whether a
   * bundled package declares it and its asset is read from that package's artifact, whether its seed id is the naming
   * rule's, the roles it is listed to, and whether its engine is granted a statement language, which is what the agent
   * reads as an engine it can run on (the `statementLanguage: null` the planted agent cases refuse an engine by).
   */
  function leadingSample(
    admitted: readonly AdmittedForCatalog[],
    rows: readonly RegisterPackageRow[],
    order: readonly string[],
  ) {
    return withCatalog(composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows)), () => {
      const [first] = sampleAdmissions(bundledPackageSamples(), order);
      if (first === undefined) throw new Error("the sample service lists no sample");
      const record = servedEngines().get(first.type);
      const pkg = record?.source.package ?? null;
      return {
        firstOfOrder: first.type === order[0],
        bundledPackageSample:
          pkg !== null &&
          pkg.bundled &&
          first.artifact === pkg.directory &&
          pkg.manifest.engines.some(({ id, sample }) => id === first.type && sample !== undefined),
        seedIdByRule: first.spec.seedId === sampleSeedId(first.type),
        roles: first.spec.roles,
        agentCapable: record !== undefined && record.grants.statementLanguage !== null,
      };
    });
  }

  const LEADS = {
    firstOfOrder: true,
    bundledPackageSample: true,
    seedIdByRule: true,
    roles: ["admin"],
    agentCapable: true,
  };

  test("the committed order's first entry is a bundled package's declared sample, listed first by its seed id to administrators only, on an engine the agent runs on; a planted order led by an engine granted no statement language is refused", async () => {
    const { admitted, rows } = publishedPackagesAdmitted({ bundled: true });

    const bytes = randomBytes(32);
    const planted = admittedFor(
      "acme-lead-no-agent",
      admittedManifest(
        PLANTED_ENGINE,
        withSample({
          name: "Sample (No Agent)",
          fileName: "no-agent.db",
          asset: "sample/data.db",
          sha256: createHash("sha256").update(bytes).digest("hex"),
          bytes: bytes.length,
        }),
      ),
      { bundled: true, directory },
    );
    const plantedOrder = [PLANTED_ENGINE, ...SAMPLE_ORDER];
    expect(
      await leadingSample([...admitted, planted], [...rows, packageRow(planted, PLANTED_ENGINE)], plantedOrder),
    ).toEqual({ ...LEADS, agentCapable: false });

    expect(await leadingSample(admitted, rows, SAMPLE_ORDER)).toEqual(LEADS);
  });
});
