/**
 * Stand-ins for the provider install screen's route tests (tests/api/admin/providers-*.test.ts): an in-memory
 * `ProviderSetStore` with the compare and set the real stores make (src/lib/storage/types.ts), the screen's
 * dependencies around it with a runner that writes the report the installer would, and the reports and sets the
 * routes read. Nothing is spawned and nothing reaches the registry; the real stores are held by
 * tests/helpers/provider-set-store-contract.ts and the real children by tests/integration/provider-install-routes.test.ts.
 */
import { mock } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import * as realAuth from "@/lib/auth";
import type { InstallerChildRequest, InstallerChildRun } from "@/lib/provider-install/installer-child";
import { CATALOG_REPORT_SCHEMA, INSTALL_REPORT_SCHEMA } from "@/lib/provider-install/report";
import type { ScreenDependencies } from "@/lib/provider-install/screen";
import { choiceDocument, type EngineEntry, providerSetDigest } from "@/lib/provider-install/set";
import {
  ProviderSetConflict,
  ProviderSetRowError,
  type ProviderSetSave,
  type ProviderSetStore,
  type ProviderSetVersion,
  type StoredConnectionEngines,
  type StoredProviderPlan,
  type StoredReplica,
} from "@/lib/storage/types";
import { manifestGrants, packageRow, rawManifest } from "./package-catalog";

/** A sha512 integrity of the right form, its 86th character `c`. */
export function integrity(c: string): string {
  return `sha512-${c.repeat(85)}A==`;
}

export const REDIS = "@libredb/provider-redis";
export const ACME = "@libredb/provider-acme";
export const KAFKA = "@libredb/provider-kafka";
export const CATALOG_PIN = { version: "1.3.1", sequence: 15, integrity: integrity("C") };
export const LOCK_DIGEST = `sha256:${"1".repeat(64)}`;
/** Text a package states in its manifest's review notes: never answered. */
export const REASON_CANARY = "REASON-CANARY-3539-P4";

/** A catalog row of `name` at `version`, installable unless `reasons` are given. */
export function catalogRow(
  name: string,
  version: string,
  rowIntegrity: string,
  reasons: { rule: string; sentence: string }[] = [],
) {
  return {
    name,
    version,
    row: {
      integrity: rowIntegrity,
      contract: "0.1",
      engines: [name.slice("@libredb/provider-".length)],
      native: false,
      stateDirectory: false,
      unpackedSize: 1000,
      withdrawn: null,
      review: null,
    },
    installable: reasons.length === 0,
    reasons,
  };
}

/** A read catalog report holding Redis 0.1.4 and 0.1.1, Acme 2.0.0, and a Kafka the installer would refuse. */
export function catalogReport(): Record<string, unknown> {
  return {
    schema: CATALOG_REPORT_SCHEMA,
    outcome: "read",
    catalog: CATALOG_PIN,
    rows: [
      catalogRow(REDIS, "0.1.4", integrity("R")),
      catalogRow(REDIS, "0.1.1", integrity("Q")),
      catalogRow(ACME, "2.0.0", integrity("A")),
      catalogRow(KAFKA, "1.0.0", integrity("K"), [{ rule: "install-native", sentence: "it carries a native addon" }]),
    ],
    refusals: [],
    timing: { startedAt: "2026-12-15T10:00:00.000Z", durationMs: 900 },
  };
}

/** The manifest of engine `id`, its grant stating `exposable` with a review note holding `REASON_CANARY`. */
function grantedManifest(id: string): string {
  const value = rawManifest(id);
  const { grants } = packageRow({ name: "x", version: "1.0.0", digest: "" }, id, { exposable: true });
  (value.engines[0] as Record<string, unknown>).grants = {
    grants: manifestGrants(grants),
    reasons: { exposable: REASON_CANARY },
  };
  return Buffer.from(JSON.stringify(value)).toString("base64");
}

/** The trial report of the set in `setFile`: every package passed and left ungranted, or refused with `refusal`. */
export function trialReport(setFile: string, refusal?: { rule: string; subject: string; sentence: string }) {
  const set = JSON.parse(fs.readFileSync(setFile, "utf8")) as {
    packages: { name: string; version: string; integrity: string }[];
  };
  const refused = refusal !== undefined;
  return {
    schema: INSTALL_REPORT_SCHEMA,
    mode: "trial",
    outcome: refused ? "refused" : "would-write",
    set: setFile,
    out: path.join(path.dirname(setFile), "set"),
    setDigest: `sha256:${providerSetDigest(set)}`,
    catalog: { pinned: { version: "1.3.1", sequence: 15 }, newest: { version: "1.3.1", sequence: 15 } },
    packages: set.packages.map((pkg) => {
      const engine = pkg.name.slice("@libredb/provider-".length);
      return {
        name: pkg.name,
        version: pkg.version,
        integrity: pkg.integrity,
        outcome: refused ? "refused" : "passed",
        engines: [engine],
        unpackedSize: 1000,
        native: false,
        stateDirectory: false,
        ungrantedEngines: refused ? null : [engine],
        lockDigest: refused ? null : LOCK_DIGEST,
        manifest: grantedManifest(engine),
      };
    }),
    refusals: refused ? [refusal] : [],
    timing: { startedAt: "2026-12-15T10:00:00.000Z", durationMs: 4200, admissionMs: refused ? null : 300 },
  };
}

/** `report` with its package `name` as one Studio ships at `bundledVersion`, so the trial installs the others alone. */
export function shippedInReport(report: ReturnType<typeof trialReport>, name: string, bundledVersion: string) {
  const nothingRead = {
    engines: null,
    unpackedSize: null,
    native: null,
    stateDirectory: null,
    ungrantedEngines: null,
    lockDigest: null,
    manifest: null,
  };
  return {
    ...report,
    packages: report.packages.map((pkg) =>
      pkg.name === name ? { ...pkg, outcome: "bundled", bundledVersion, ...nothingRead } : pkg,
    ),
  };
}

/** A stored set document of `packages`, as the store keeps it, and its row at `version`. */
export function setVersion(
  version: number,
  packages: { name: string; version: string; integrity: string }[],
  action: ProviderSetVersion["action"] = "install",
): ProviderSetVersion {
  const document = JSON.stringify({
    schema: "libredb.provider-set/1",
    catalog: { version: "1.3.0", integrity: integrity("O") },
    packages,
  });
  return {
    version,
    document,
    digest: providerSetDigest(JSON.parse(document)),
    author: "alice",
    action,
    subject: packages[0] === undefined ? "none" : `${packages[0].name}@${packages[0].version}`,
    createdAt: "2026-12-15T09:00:00.000Z",
  };
}

/** A stored version at `version` that holds the choice `entries` and pins `packages`. */
export function choiceVersion(
  version: number,
  choice: readonly EngineEntry[],
  packages: { name: string; version: string; integrity: string }[] = [],
): ProviderSetVersion {
  const pinned = packages.map((pkg) => ({ ...pkg, downgrade: false }));
  const catalog = packages.length === 0 ? null : { version: "1.3.0", integrity: integrity("O") };
  return { ...setVersion(version, packages, "choose"), ...choiceDocument({ catalog, packages: pinned, choice }) };
}

const UNKNOWN_ACTION = 'the row holds the unknown action "borrow"';

/** An in-memory `ProviderSetStore` with the real stores' compare and set; `connections` its stored connections. */
export class FakeProviderSetStore implements ProviderSetStore {
  readonly versions: ProviderSetVersion[] = [];
  readonly plans = new Map<string, StoredProviderPlan>();
  readonly replicas = new Map<string, StoredReplica>();
  connections: StoredConnectionEngines = { connections: [], unreadable: [] };
  /** The versions whose row holds an action this build does not know, which the real stores refuse by name. */
  readonly damaged = new Set<number>();

  private readable<Row extends { version: number }>(row: Row): Row {
    if (this.damaged.has(row.version)) throw new ProviderSetRowError(row.version, UNKNOWN_ACTION);
    return row;
  }

  async readDesiredProviderSet() {
    const row = this.versions.at(-1);
    return row === undefined ? null : this.readable(row);
  }

  async listProviderSetVersions() {
    return this.versions.toReversed().map((row) => {
      const { document: _document, ...summary } = this.readable(row);
      return summary;
    });
  }

  async readProviderSetVersion(version: number) {
    const row = this.versions.find((held) => held.version === version);
    return row === undefined ? null : this.readable(row);
  }

  async writeProviderPlan(plan: StoredProviderPlan, purgeExpiredBefore: string) {
    for (const [id, stored] of this.plans) if (stored.expiresAt < purgeExpiredBefore) this.plans.delete(id);
    if (this.plans.has(plan.id)) throw new Error("duplicate plan id");
    this.plans.set(plan.id, plan);
  }

  async readProviderPlan(id: string) {
    return this.plans.get(id) ?? null;
  }

  async applyProviderPlan({ id, author, now }: { id: string; author: string; now: string }) {
    const plan = this.plans.get(id);
    if (plan === undefined) throw new ProviderSetConflict("plan-missing");
    if (plan.expiresAt <= now) throw new ProviderSetConflict("plan-expired");
    const row = await this.saveProviderSet({ ...plan, author, now });
    this.plans.delete(id);
    return row;
  }

  async saveProviderSet(save: ProviderSetSave) {
    const highest = this.versions.at(-1)?.version ?? 0;
    if (highest !== save.baseVersion) throw new ProviderSetConflict("base-moved");
    const { document, digest, author, action, subject, now } = save;
    const row: ProviderSetVersion = { version: highest + 1, document, digest, author, action, subject, createdAt: now };
    this.versions.push(row);
    return row;
  }

  async readProviderSetHistory(limit: number) {
    return this.versions
      .toReversed()
      .slice(0, limit)
      .map((row) =>
        this.damaged.has(row.version)
          ? { version: row.version, unreadable: UNKNOWN_ACTION }
          : { version: row.version, row },
      );
  }

  async reportReplica(row: StoredReplica) {
    this.replicas.set(row.replica, row);
  }

  async listReplicas() {
    return [...this.replicas.values()].sort((a, b) => (a.replica < b.replica ? -1 : 1));
  }

  async pruneReplicas() {
    return 0;
  }

  async listConnectionEngines() {
    return this.connections;
  }
}

/** The flag value `name` of `request`. */
export function flag(request: InstallerChildRequest, name: string): string {
  return request.args[request.args.indexOf(name) + 1] as string;
}

/** How the fake runner answers: the catalog report and a trial's report, or a run of its own. */
export interface RunnerScript {
  catalog: () => { report?: unknown; run?: Partial<InstallerChildRun> };
  trial: (setFile: string) => { report?: unknown; run?: Partial<InstallerChildRun> };
}

/** The screen's dependencies over `store`, the clock at `now`, and a runner following `script`. */
export function screenDependencies(store: FakeProviderSetStore, now = new Date("2026-12-15T10:00:00.000Z")) {
  const requests: InstallerChildRequest[] = [];
  const script: RunnerScript = {
    catalog: () => ({ report: catalogReport() }),
    trial: (setFile) => ({ report: trialReport(setFile) }),
  };
  let ids = 0;
  const clock = { now };
  const deps: ScreenDependencies = {
    store: async () => store,
    runInstaller: async (request) => {
      requests.push(request);
      const { report, run } = request.command === "catalog" ? script.catalog() : script.trial(flag(request, "--set"));
      if (report !== undefined) fs.writeFileSync(flag(request, "--report"), JSON.stringify(report));
      return { code: 0, signal: null, timedOut: false, cancelled: false, stdout: "", stderr: "", ...run };
    },
    now: () => clock.now,
    installerProblem: () => null,
    replica: () => "studio-0",
    randomId: () => {
      ids += 1;
      return ids.toString(16).padStart(32, "0");
    },
    packageStates: () => [
      {
        directory: "bundled",
        name: "@libredb/provider-postgres",
        version: "1.0.0",
        engines: ["postgres"],
        digest: LOCK_DIGEST,
        state: "admitted",
        refusal: null,
        source: "local",
        grantSource: "manifest",
        loosenedClaims: [],
        reservedWithoutLine: [],
        nativeAddon: false,
      },
    ],
    seeded: async () => [{ id: "seed-redis", name: "Shared cache", type: "redis" }],
    restartFacts: () => ({
      authSecrets: { jwtSecret: "environment", adminPassword: "environment" },
      dataPersistence: "persistent",
      authProvider: "local",
      sharedStore: true,
      agentLocalLedger: false,
      memoryLimit: { kind: "unknown" },
    }),
  };
  return { deps, requests, script, clock };
}

/** The session a route test signs in as, and the dependencies its routes run with, each replaced per test. */
export interface ScreenRouteHarness {
  session: { role: string; username: string } | null;
  deps: ScreenDependencies;
}

/**
 * Replaces getSession (spread over the real @/lib/auth, as tests/api/admin/providers.test.ts does) and the screen's
 * dependencies module with the harness's, so each route runs over the fake store and runner. Call it before the
 * route's dynamic import.
 */
export function mockScreenRoute(): ScreenRouteHarness {
  const harness: ScreenRouteHarness = {
    session: { role: "admin", username: "admin" },
    deps: screenDependencies(new FakeProviderSetStore()).deps,
  };
  mock.module("@/lib/auth", () => ({
    ...realAuth,
    getSession: async () => harness.session,
    readSession: async () =>
      harness.session === null ? { kind: "anonymous" } : { kind: "authenticated", session: harness.session },
  }));
  mock.module("@/lib/provider-install/screen-dependencies", () => ({
    SCREEN_DEPENDENCIES: new Proxy({} as ScreenDependencies, {
      get: (_target, key) => harness.deps[key as keyof ScreenDependencies],
    }),
  }));
  return harness;
}

/** The JSON lines a console.log spy captured, which is where audit events go. */
export function auditLines(sink: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return sink.mock.calls
    .map((call) => String(call[0]))
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}
