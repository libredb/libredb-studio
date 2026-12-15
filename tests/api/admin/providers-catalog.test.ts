/**
 * GET /api/admin/providers/catalog: the newest provider catalog the installer verified, each row with whether this
 * Studio could install it and whether the desired set holds it (#3539). The runner and the store are stand-ins
 * (tests/helpers/provider-install-screen.ts); the route, its guard and the screen's logic are the real ones.
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import { forgetProviderInstallConfig, recordProviderInstallConfig } from "@/lib/provider-install/install-outcome";
import { forgetScreenRuns } from "@/lib/provider-install/screen-runs";
import {
  ACME,
  auditLines,
  CATALOG_PIN,
  catalogReport,
  catalogRow,
  FakeProviderSetStore,
  integrity,
  KAFKA,
  mockScreenRoute,
  REDIS,
  screenDependencies,
  setVersion,
} from "../../helpers/provider-install-screen";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const harness = mockScreenRoute();
const { GET } = await import("@/app/api/admin/providers/catalog/route");

const scratch = scratchDirectory("libredb-providers-catalog-route-");
const saved = { governance: process.env.GOVERNANCE_SOURCE, storage: process.env.STORAGE_PROVIDER };
let store: FakeProviderSetStore;
let fake: ReturnType<typeof screenDependencies>;

beforeEach(() => {
  clearRateLimitState();
  forgetScreenRuns();
  harness.session = { role: "admin", username: "admin" };
  store = new FakeProviderSetStore();
  fake = screenDependencies(store);
  harness.deps = fake.deps;
  const directory = fs.mkdtempSync(path.join(scratch, "install-"));
  fs.mkdirSync(path.join(directory, "studio-0"));
  recordProviderInstallConfig({ directory, grantsFile: null, installer: "/opt/i.mjs", bundledDirectory: "/app/p" });
});

afterEach(() => {
  forgetProviderInstallConfig();
  for (const [key, value] of [
    ["GOVERNANCE_SOURCE", saved.governance],
    ["STORAGE_PROVIDER", saved.storage],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

afterAll(() => {
  removeScratch(scratch);
});

function request(): Request {
  return new Request("http://localhost:3000/api/admin/providers/catalog");
}

describe("GET /api/admin/providers/catalog", () => {
  test("answers the verified catalog, each row installable or with the installer's reasons, and what the set holds", async () => {
    store.versions.push(setVersion(1, [{ name: REDIS, version: "0.1.1", integrity: integrity("Q") }]));
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.catalog).toEqual(CATALOG_PIN);
    expect(body.readAt).toBe("2026-12-15T10:00:00.000Z");
    expect(
      body.rows.map((row: Record<string, unknown>) => [row.name, row.version, row.installable, row.inSet]),
    ).toEqual([
      [REDIS, "0.1.4", true, "other-version"],
      [REDIS, "0.1.1", true, "same"],
      [ACME, "2.0.0", true, null],
      [KAFKA, "1.0.0", false, null],
    ]);
    expect(body.rows[3]).toEqual({
      name: KAFKA,
      version: "1.0.0",
      engines: ["kafka"],
      unpackedSize: 1000,
      native: false,
      stateDirectory: false,
      withdrawn: null,
      installable: false,
      reasons: [{ rule: "install-native", sentence: "it carries a native addon" }],
      inSet: null,
    });
    expect(body.unlisted).toEqual([]);
  });

  test("a set package whose version or whose name the catalog no longer lists is answered as unlisted, so it can be removed", async () => {
    store.versions.push(
      setVersion(1, [
        { name: ACME, version: "2.0.0", integrity: integrity("S") },
        { name: "@libredb/provider-gone", version: "1.0.0", integrity: integrity("R") },
        { name: REDIS, version: "0.0.9", integrity: integrity("Q") },
      ]),
    );
    const body = await (await GET(request())).json();
    expect(body.unlisted).toEqual([
      { name: "@libredb/provider-gone", version: "1.0.0", missing: "name" },
      { name: REDIS, version: "0.0.9", missing: "version" },
    ]);
  });

  test("a row's reasons name the bundled directory, never its path", async () => {
    fake.script.catalog = () => {
      const report = catalogReport();
      const rows = report.rows as ReturnType<typeof catalogRow>[];
      rows[3] = catalogRow(KAFKA, "1.0.0", integrity("K"), [
        { rule: "bundled-package", sentence: "it serves an engine of the package under /app/p/kafka" },
      ]);
      return { report };
    };
    const body = await (await GET(request())).json();
    expect(body.rows[3].reasons).toEqual([
      { rule: "bundled-package", sentence: "it serves an engine of the package under <bundled directory>/kafka" },
    ]);
  });

  test("a catalog the installer could not read is answered with its status, reason and refusals", async () => {
    fake.script.catalog = () => ({ run: { code: null, signal: "SIGKILL", timedOut: true } });
    const res = await GET(request());
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({
      error: "The installer could not read the provider catalog.",
      reason: "catalog-timeout",
      refusals: [],
    });
  });

  test("an installer whose admission module is missing is refused before the catalog child runs", async () => {
    harness.deps = { ...fake.deps, installerProblem: () => "admission-missing" };
    const res = await GET(request());
    expect([res.status, (await res.json()).reason]).toEqual([500, "installer-incomplete"]);
    expect(fake.requests).toEqual([]);
  });

  test("off mode is 409 with the reason the screen is read-only, governance first, and no audit event", async () => {
    forgetProviderInstallConfig();
    process.env.STORAGE_PROVIDER = "sqlite";
    const sink = spyOn(console, "log").mockImplementation(() => {});
    try {
      const off = await GET(request());
      expect(off.status).toBe(409);
      expect((await off.json()).reason).toBe("install-switch-off");
      process.env.GOVERNANCE_SOURCE = "postgres";
      expect((await (await GET(request())).json()).reason).toBe("install-governance");
      delete process.env.GOVERNANCE_SOURCE;
      delete process.env.STORAGE_PROVIDER;
      expect((await (await GET(request())).json()).reason).toBe("install-local-storage");
      expect(auditLines(sink)).toEqual([]);
      expect(fake.requests).toEqual([]);
    } finally {
      sink.mockRestore();
    }
  });

  test("401 without a session, and 403 for a user, the denial audited", async () => {
    harness.session = null;
    expect((await GET(request())).status).toBe(401);
    harness.session = { role: "user", username: "bob" };
    const sink = spyOn(console, "log").mockImplementation(() => {});
    try {
      expect((await GET(request())).status).toBe(403);
      expect(auditLines(sink)).toContainEqual(
        expect.objectContaining({ event: "permission_denied", reason: "insufficient_role", actor: "bob" }),
      );
    } finally {
      sink.mockRestore();
    }
  });

  test("a store that cannot be read is 500 and logged, as every admin route answers an unexpected error", async () => {
    store.readDesiredProviderSet = async () => {
      throw new Error("connection refused");
    };
    const error = spyOn(logger, "error").mockImplementation(() => {});
    try {
      const res = await GET(request());
      expect(res.status).toBe(500);
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });
});
