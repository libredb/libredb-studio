/**
 * The provider install screen's routes end to end, short of the registry: the real route handlers and the server's
 * screen dependencies (src/lib/provider-install/screen-dependencies.ts) over a real SQLite server store, each catalog
 * read and trial a real installer child (the stand-in tests/fixtures/provider-install-boot/screen-installer.mjs, since
 * the real installer reads registry.npmjs.org), and the trial's manifest the bundled @libredb/provider-prometheus's,
 * read by the SDK's validator. Only getSession is replaced. The real installer is exercised against the registry by
 * the kind run on main only.
 *
 * Needs `bun run bundled:install`, as tests/integration/provider-install-boot.test.ts does.
 */
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import * as realAuth from "@/lib/auth";
import { bootstrapAuth, forgetAuthSecretOrigins } from "@/lib/auth-bootstrap";
import { forgetProviderPackageStates, recordProviderPackageStates } from "@/lib/provider-host/package-states";
import { forgetProviderInstallConfig, recordProviderInstallConfig } from "@/lib/provider-install/install-outcome";
import { forgetScreenRuns } from "@/lib/provider-install/screen-runs";
import { resetShutdownHooks } from "@/lib/shutdown";
import { closeStorageProvider, getStorageProvider } from "@/lib/storage/factory";
import { removeScratch, scratchDirectory } from "../helpers/provider-artifacts";

mock.module("@/lib/auth", () => ({
  ...realAuth,
  getSession: async () => ({ role: "admin", username: "admin" }),
  readSession: async () => ({ kind: "authenticated", session: { role: "admin", username: "admin" } }),
}));

const { GET: catalog } = await import("@/app/api/admin/providers/catalog/route");
const { POST: plan } = await import("@/app/api/admin/providers/plans/route");
const { POST: apply } = await import("@/app/api/admin/providers/plans/[id]/apply/route");
const { DELETE: remove } = await import("@/app/api/admin/providers/packages/[name]/route");
const { GET: rollout } = await import("@/app/api/admin/providers/rollout/route");

const ROOT = path.resolve(import.meta.dir, "..", "..");
const STUB = path.join(ROOT, "tests", "fixtures", "provider-install-boot", "screen-installer.mjs");
const PACKAGE = path.join(ROOT, "distribution", "bundled", "node_modules", "@libredb", "provider-prometheus");
const PROMETHEUS = "@libredb/provider-prometheus";
const KEYS = ["STORAGE_PROVIDER", "STORAGE_SQLITE_PATH", "JWT_SECRET", "ADMIN_PASSWORD", "LIBREDB_DATA_PERSISTENCE"];
const scratch = scratchDirectory("libredb-provider-install-routes-");
const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
const install = path.join(scratch, "install");

beforeAll(() => {
  process.env.STORAGE_PROVIDER = "sqlite";
  process.env.STORAGE_SQLITE_PATH = path.join(scratch, "store.db");
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  process.env.ADMIN_PASSWORD = randomUUID();
  process.env.LIBREDB_DATA_PERSISTENCE = "persistent";
  bootstrapAuth();
  fs.mkdirSync(path.join(install, os.hostname()), { recursive: true });
  recordProviderInstallConfig({ directory: install, grantsFile: null, installer: STUB, bundledDirectory: scratch });
  recordProviderPackageStates([]);
});

afterAll(async () => {
  await closeStorageProvider();
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  forgetAuthSecretOrigins();
  forgetProviderInstallConfig();
  forgetProviderPackageStates();
  forgetScreenRuns();
  resetShutdownHooks();
  removeScratch(scratch);
});

const post = (url: string, body?: unknown) =>
  new Request(`http://localhost:3000${url}`, {
    method: "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function applied(id: string) {
  return apply(post(`/api/admin/providers/plans/${id}/apply`), { params: Promise.resolve({ id }) });
}

describe("the install screen over a real SQLite store and real installer children", () => {
  test("reads the catalog, plans and applies an install, refuses a stale plan, removes, and reports the rollout", async () => {
    const audit = spyOn(console, "log").mockImplementation(() => {});
    try {
      const { version } = JSON.parse(fs.readFileSync(path.join(PACKAGE, "package.json"), "utf8")) as {
        version: string;
      };
      const read = await catalog(new Request("http://localhost:3000/api/admin/providers/catalog"));
      expect(read.status).toBe(200);
      expect((await read.json()).rows.map((row: Record<string, unknown>) => [row.name, row.inSet])).toEqual([
        [PROMETHEUS, null],
      ]);

      const first = await plan(post("/api/admin/providers/plans", { action: "install", name: PROMETHEUS, version }));
      expect(first.status).toBe(201);
      const made = await first.json();
      expect(made.report.outcome).toBe("would-write");
      expect(made.claims.map((claims: Record<string, unknown>) => claims.name)).toEqual([PROMETHEUS]);
      expect(made.claims[0].engines[0].engine).toBe("prometheus");
      expect(made.restartCost.cases.map((found: Record<string, unknown>) => found.case)).toEqual([
        "single-replica",
        "unshared-store",
      ]);
      expect(fs.readdirSync(path.join(install, os.hostname()))).toEqual([]);
      const stale = await (
        await plan(post("/api/admin/providers/plans", { action: "install", name: PROMETHEUS, version }))
      ).json();

      const appliedFirst = await applied(made.plan.id);
      expect(appliedFirst.status).toBe(200);
      expect(await appliedFirst.json()).toMatchObject({ version: 1, action: "install", author: "admin" });
      const second = await applied(stale.plan.id);
      expect([second.status, (await second.json()).reason]).toEqual([409, "base-moved"]);

      const store = (await getStorageProvider())!;
      const expired = { ...(await store.readProviderPlan(stale.plan.id))!, id: "e".repeat(32) };
      await store.writeProviderPlan({ ...expired, expiresAt: "2026-01-01T00:00:00.000Z" }, "2026-01-01T00:00:00.000Z");
      const late = await applied(expired.id);
      expect([late.status, (await late.json()).reason]).toEqual([410, "plan-expired"]);

      await store.reportReplica({
        replica: os.hostname(),
        runningVersion: null,
        runningDigest: null,
        state: "serving",
        detail: null,
        bootedAt: new Date().toISOString(),
        seenAt: new Date().toISOString(),
      });
      expect(
        (await (await rollout(new Request("http://localhost:3000/api/admin/providers/rollout"))).json())
          .restartRequired,
      ).toBe(true);

      const removal = await (
        await plan(post("/api/admin/providers/plans", { action: "remove", name: PROMETHEUS }))
      ).json();
      expect(removal.removal).toMatchObject({ enginesKnown: true, engines: ["prometheus"], stored: [] });
      const removed = await remove(
        new Request(`http://localhost:3000/api/admin/providers/packages/prometheus?plan=${removal.plan.id}`, {
          method: "DELETE",
        }),
        { params: Promise.resolve({ name: "prometheus" }) },
      );
      expect([removed.status, (await removed.json()).version]).toEqual([200, 2]);
      const after = await (await rollout(new Request("http://localhost:3000/api/admin/providers/rollout"))).json();
      expect([after.desired.version, after.restartRequired, after.versions.length]).toEqual([2, false, 2]);
    } finally {
      audit.mockRestore();
    }
  });
});
