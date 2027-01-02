/**
 * POST /api/admin/providers/plans/[id]/apply and DELETE /api/admin/providers/packages/[name]?plan=<id>: a plan applied
 * as the next set version by the store's compare and set, a removal only through DELETE with its plan (#3539). The
 * store is a stand-in with the real stores' compare and set (tests/helpers/provider-install-screen.ts).
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { forgetProviderInstallConfig, recordProviderInstallConfig } from "@/lib/provider-install/install-outcome";
import { forgetScreenRuns } from "@/lib/provider-install/screen-runs";
import {
  ACME,
  auditLines,
  choiceVersion,
  FakeProviderSetStore,
  integrity,
  mockScreenRoute,
  REDIS,
  screenDependencies,
  setVersion,
  trialReport,
} from "../../helpers/provider-install-screen";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const harness = mockScreenRoute();
const { POST: plan } = await import("@/app/api/admin/providers/plans/route");
const { POST: apply } = await import("@/app/api/admin/providers/plans/[id]/apply/route");
const { DELETE: remove } = await import("@/app/api/admin/providers/packages/[name]/route");

const scratch = scratchDirectory("libredb-providers-apply-route-");
let store: FakeProviderSetStore;
let fake: ReturnType<typeof screenDependencies>;

const REDIS_014 = { name: REDIS, version: "0.1.4", integrity: integrity("R") };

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
});

afterAll(() => {
  removeScratch(scratch);
});

/** Makes a plan of `body` as `author`; answers its id. */
async function planOf(body: unknown, author = "alice"): Promise<string> {
  harness.session = { role: "admin", username: author };
  const res = await plan(
    new Request("http://localhost:3000/api/admin/providers/plans", { method: "POST", body: JSON.stringify(body) }),
  );
  if (res.status !== 201) throw new Error(`the plan was refused: ${await res.text()}`);
  harness.session = { role: "admin", username: "admin" };
  return (await res.json()).plan.id as string;
}

function applyRequest(id: string) {
  return [
    new Request(`http://localhost:3000/api/admin/providers/plans/${id}/apply`, { method: "POST" }),
    { params: Promise.resolve({ id }) },
  ] as const;
}

function removeRequest(name: string, id?: string) {
  const query = id === undefined ? "" : `?plan=${id}`;
  return [
    new Request(`http://localhost:3000/api/admin/providers/packages/${name}${query}`, { method: "DELETE" }),
    { params: Promise.resolve({ name }) },
  ] as const;
}

async function audited<T>(run: () => Promise<T>): Promise<{ value: T; lines: Record<string, unknown>[] }> {
  const sink = spyOn(console, "log").mockImplementation(() => {});
  try {
    const value = await run();
    return { value, lines: auditLines(sink) };
  } finally {
    sink.mockRestore();
  }
}

describe("POST /api/admin/providers/plans/[id]/apply", () => {
  test("appends the plan's set as the next version, the applier its author, audited", async () => {
    store.versions.push(setVersion(1, [REDIS_014]));
    const id = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    const stored = store.plans.get(id);
    const { value: res, lines } = await audited(() => apply(...applyRequest(id)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      version: 2,
      digest: stored?.digest,
      action: "install",
      subject: `${ACME}@2.0.0`,
      author: "admin",
      createdAt: "2026-12-15T10:00:00.000Z",
    });
    expect(store.versions.at(-1)?.document).toBe(stored?.document);
    expect(store.plans.has(id)).toBe(false);
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "provider_set",
        action: "apply",
        outcome: "success",
        actor: "admin",
        route: `${ACME}@2.0.0`,
      }),
    );
  });

  test("an unknown id, or one not of the form, is 404 plan-missing, audited", async () => {
    for (const id of ["f".repeat(32), "not-an-id"]) {
      const { value: res, lines } = await audited(() => apply(...applyRequest(id)));
      expect([res.status, (await res.json()).reason]).toEqual([404, "plan-missing"]);
      expect(lines).toContainEqual(
        expect.objectContaining({
          event: "provider_set",
          action: "apply",
          outcome: "failure",
          reason: "provider_set_conflict",
          route: "POST /api/admin/providers/plans/[id]/apply",
        }),
      );
    }
  });

  test("an expired plan is 410, audited as expired", async () => {
    const id = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    fake.clock.now = new Date("2026-12-15T10:15:00.000Z");
    const { value: res, lines } = await audited(() => apply(...applyRequest(id)));
    expect([res.status, (await res.json()).reason]).toEqual([410, "plan-expired"]);
    expect(lines).toContainEqual(
      expect.objectContaining({ action: "apply", outcome: "failure", reason: "provider_plan_expired" }),
    );
  });

  test("a plan over a version that moved since is 409 base-moved and writes nothing; the store's other refusals map too", async () => {
    const first = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    const second = await planOf({ action: "install", name: REDIS, version: "0.1.4" });
    expect((await apply(...applyRequest(first))).status).toBe(200);
    const { value: res, lines } = await audited(() => apply(...applyRequest(second)));
    expect([res.status, (await res.json()).reason]).toEqual([409, "base-moved"]);
    expect(store.versions.length).toBe(1);
    expect(lines).toContainEqual(
      expect.objectContaining({ action: "apply", outcome: "failure", reason: "provider_set_conflict" }),
    );
    // A plan applied by another replica between the read and the compare and set, and one that expired in between.
    for (const reason of ["plan-missing", "plan-expired"] as const) {
      const id = await planOf({ action: "install", name: REDIS, version: "0.1.4" });
      const real = store.applyProviderPlan.bind(store);
      store.applyProviderPlan = async () => {
        const { ProviderSetConflict } = await import("@/lib/storage/types");
        throw new ProviderSetConflict(reason);
      };
      const raced = await apply(...applyRequest(id));
      expect([raced.status, (await raced.json()).reason]).toEqual([reason === "plan-missing" ? 404 : 410, reason]);
      store.applyProviderPlan = real;
    }
  });

  test("a plan made before a choice was saved is 409 base-moved after it, and the choice stays", async () => {
    store.versions.push(setVersion(1, [REDIS_014]));
    const id = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    const { document, digest } = choiceVersion(2, [{ package: REDIS, inUse: true }], [REDIS_014]);
    const now = "2026-12-15T10:01:00.000Z";
    await store.saveProviderSet({
      baseVersion: 1,
      document,
      digest,
      author: "bob",
      action: "choose",
      subject: "x",
      now,
    });
    const res = await apply(...applyRequest(id));
    expect([res.status, await res.json()]).toEqual([
      409,
      { reason: "base-moved", error: "The desired set changed since the plan was made; make the plan again." },
    ]);
    expect(store.versions.map(({ digest: each }) => each).at(-1)).toBe(digest);
  });

  test("a plan over a choice is applied with the choice in it, and its removal through DELETE too", async () => {
    store.versions.push(choiceVersion(1, [{ package: REDIS, inUse: true }]));
    const id = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    expect((await apply(...applyRequest(id))).status).toBe(200);
    const choiceOf = () => JSON.parse(store.versions.at(-1)?.document ?? "").choice;
    expect(choiceOf()).toEqual([
      { package: ACME, inUse: true },
      { package: REDIS, inUse: true },
    ]);
    const removal = await planOf({ action: "remove", name: ACME });
    expect((await remove(...removeRequest("acme", removal))).status).toBe(200);
    expect([store.versions.length, choiceOf()]).toEqual([3, [{ package: REDIS, inUse: true }]]);
  });

  test("a plan whose trial refused is 409 trial-refused, audited", async () => {
    fake.script.trial = (setFile) => ({
      report: trialReport(setFile, { rule: "install-integrity", subject: `${ACME}@2.0.0`, sentence: "differs" }),
    });
    const id = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    const { value: res, lines } = await audited(() => apply(...applyRequest(id)));
    expect([res.status, (await res.json()).reason]).toEqual([409, "trial-refused"]);
    expect(lines).toContainEqual(expect.objectContaining({ action: "apply", reason: "provider_trial_refused" }));
  });

  test("a plan whose document is not its digest's is 409 set-digest, never applied", async () => {
    const id = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    const stored = store.plans.get(id);
    if (stored === undefined) throw new Error("no plan");
    store.plans.set(id, { ...stored, document: stored.document.replace("2.0.0", "2.0.1") });
    const res = await apply(...applyRequest(id));
    expect([res.status, (await res.json()).reason]).toEqual([409, "set-digest"]);
    expect(store.versions).toEqual([]);
  });

  test("a stored report Studio cannot read is raised as a 500, never read as a trial that passed", async () => {
    const id = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    const stored = store.plans.get(id);
    if (stored === undefined) throw new Error("no plan");
    store.plans.set(id, { ...stored, report: JSON.stringify({ install: { outcome: "would-write" } }) });
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await apply(...applyRequest(id))).status).toBe(500);
    } finally {
      error.mockRestore();
    }
    expect(store.versions).toEqual([]);
  });

  test("a removal plan is 409 plan-mismatch: a removal is applied by DELETE", async () => {
    store.versions.push(setVersion(1, [REDIS_014]));
    const id = await planOf({ action: "remove", name: REDIS });
    const { value: res, lines } = await audited(() => apply(...applyRequest(id)));
    expect([res.status, (await res.json()).reason]).toEqual([409, "plan-mismatch"]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        action: "apply",
        outcome: "failure",
        reason: "provider_set_conflict",
        route: `${REDIS}@0.1.4`,
      }),
    );
  });

  test("off mode is 409, audited; a user is 403", async () => {
    forgetProviderInstallConfig();
    const { value: res, lines } = await audited(() => apply(...applyRequest("0".repeat(32))));
    expect([res.status, (await res.json()).reason]).toEqual([409, "install-local-storage"]);
    expect(lines).toContainEqual(expect.objectContaining({ action: "apply", reason: "provider_install_unavailable" }));
    harness.session = { role: "user", username: "bob" };
    expect((await apply(...applyRequest("0".repeat(32)))).status).toBe(403);
  });
});

describe("DELETE /api/admin/providers/packages/[name]?plan=<id>", () => {
  test("applies the removal plan of that package as the next version, audited", async () => {
    store.versions.push(setVersion(1, [REDIS_014]));
    const id = await planOf({ action: "remove", name: REDIS });
    const { value: res, lines } = await audited(() => remove(...removeRequest("redis", id)));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      version: 2,
      action: "remove",
      subject: `${REDIS}@0.1.4`,
      author: "admin",
    });
    expect(lines).toContainEqual(
      expect.objectContaining({ event: "provider_set", action: "apply", outcome: "success" }),
    );
  });

  test("no plan is 400 plan-required; a plan that removes another package, or installs, is 409 plan-mismatch", async () => {
    store.versions.push(setVersion(1, [REDIS_014]));
    const none = await remove(...removeRequest("redis"));
    expect([none.status, (await none.json()).reason]).toEqual([400, "plan-required"]);
    const install = await planOf({ action: "install", name: ACME, version: "2.0.0" });
    const other = await remove(...removeRequest("redis", install));
    expect([other.status, (await other.json()).reason]).toEqual([409, "plan-mismatch"]);
    const removal = await planOf({ action: "remove", name: REDIS });
    const elsewhere = await remove(...removeRequest("acme", removal));
    expect([elsewhere.status, (await elsewhere.json()).reason]).toEqual([409, "plan-mismatch"]);
  });

  test("a store that cannot be read is 500, never a removal applied", async () => {
    store.readProviderPlan = async () => {
      throw new Error("connection refused");
    };
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await remove(...removeRequest("redis", "0".repeat(32)))).status).toBe(500);
    } finally {
      error.mockRestore();
    }
  });

  test("a name that is no provider package's short name is 400 invalid-name", async () => {
    const res = await remove(...removeRequest("Not A Name", "0".repeat(32)));
    expect([res.status, (await res.json()).reason]).toEqual([400, "invalid-name"]);
  });

  test("off mode is 409 before the name or the plan is read, audited; a user is 403", async () => {
    forgetProviderInstallConfig();
    const { value: res, lines } = await audited(() => remove(...removeRequest("Not A Name")));
    expect([res.status, (await res.json()).reason]).toEqual([409, "install-local-storage"]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        route: "DELETE /api/admin/providers/packages/[name]",
        reason: "provider_install_unavailable",
      }),
    );
    harness.session = { role: "user", username: "bob" };
    expect((await remove(...removeRequest("redis", "0".repeat(32)))).status).toBe(403);
  });
});
