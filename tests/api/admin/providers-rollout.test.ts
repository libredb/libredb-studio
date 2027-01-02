/**
 * GET /api/admin/providers/rollout: the desired set version, every replica's report with whether it was seen in the
 * last ten minutes, whether a restart is still required, and the set's history for revert (#3539).
 */
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import { clearRateLimitState } from "@/lib/api/rate-limit";
import { logger } from "@/lib/logger";
import {
  forgetProviderInstallConfig,
  providerInstallConfig,
  recordProviderInstallConfig,
} from "@/lib/provider-install/install-outcome";
import type { StoredReplica } from "@/lib/storage/types";
import {
  choiceVersion,
  FakeProviderSetStore,
  integrity,
  mockScreenRoute,
  REDIS,
  screenDependencies,
  setVersion,
} from "../../helpers/provider-install-screen";
import { removeScratch, scratchDirectory } from "../../helpers/provider-artifacts";

const harness = mockScreenRoute();
const { GET } = await import("@/app/api/admin/providers/rollout/route");

const scratch = scratchDirectory("libredb-providers-rollout-route-");
let store: FakeProviderSetStore;

beforeEach(() => {
  clearRateLimitState();
  harness.session = { role: "admin", username: "admin" };
  store = new FakeProviderSetStore();
  harness.deps = screenDependencies(store).deps;
  const directory = fs.mkdtempSync(path.join(scratch, "install-"));
  recordProviderInstallConfig({ directory, grantsFile: null, installer: "/opt/i.mjs", bundledDirectory: "/app/p" });
});

afterEach(() => {
  forgetProviderInstallConfig();
});

afterAll(() => {
  removeScratch(scratch);
});

function replica(name: string, digest: string | null, seenAt: string): StoredReplica {
  return {
    replica: name,
    runningVersion: digest === null ? null : 1,
    runningDigest: digest,
    state: "serving",
    detail: null,
    bootedAt: "2026-12-15T09:00:00.000Z",
    seenAt,
  };
}

const request = () => new Request("http://localhost:3000/api/admin/providers/rollout");

describe("GET /api/admin/providers/rollout", () => {
  test("names every replica, recent or not, and requires a restart while a recent one runs another digest", async () => {
    const one = setVersion(1, [{ name: REDIS, version: "0.1.1", integrity: integrity("Q") }]);
    const two = setVersion(2, [{ name: REDIS, version: "0.1.4", integrity: integrity("R") }], "upgrade");
    store.versions.push(one, two);
    await store.reportReplica(replica("studio-0", two.digest, "2026-12-15T09:59:00.000Z"));
    await store.reportReplica(replica("studio-1", one.digest, "2026-12-15T09:55:00.000Z"));
    await store.reportReplica(replica("studio-old", null, "2026-12-15T09:00:00.000Z"));
    const res = await GET(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.desired).toEqual({
      version: 2,
      digest: two.digest,
      author: "alice",
      action: "upgrade",
      subject: `${REDIS}@0.1.4`,
      createdAt: "2026-12-15T09:00:00.000Z",
    });
    expect(body.replicas.map((row: Record<string, unknown>) => [row.replica, row.recent])).toEqual([
      ["studio-0", true],
      ["studio-1", true],
      ["studio-old", false],
    ]);
    expect(body.restartRequired).toBe(true);
    expect(body.versions.map((row: Record<string, unknown>) => row.version)).toEqual([2, 1]);
    expect(body.versions[0]).not.toHaveProperty("document");
    await store.reportReplica(replica("studio-1", two.digest, "2026-12-15T09:58:00.000Z"));
    expect((await (await GET(request())).json()).restartRequired).toBe(false);
  });

  test("a replica's failed install is answered read from its row, never as the store's text", async () => {
    const failure = {
      failedDigest: "f".repeat(64),
      refusals: [{ rule: "install-timeout", sentence: "It timed out." }],
    };
    await store.reportReplica({
      ...replica("studio-0", null, "2026-12-15T09:59:00.000Z"),
      state: "install-failed",
      detail: JSON.stringify({ ...failure, serving: "bundled" }),
    });
    await store.reportReplica(replica("studio-1", null, "2026-12-15T09:59:00.000Z"));
    const body = await (await GET(request())).json();
    expect(body.replicas[0].failure).toEqual(failure);
    expect(body.replicas[1].failure).toBeNull();
    expect(body.replicas[0]).not.toHaveProperty("detail");
  });

  test("a replica's refusal sentences are answered with the server's paths named, never spelled", async () => {
    const { directory } = providerInstallConfig() as { directory: string };
    await store.reportReplica({
      ...replica("studio-0", null, "2026-12-15T09:59:00.000Z"),
      state: "install-failed",
      detail: JSON.stringify({
        failedDigest: "f".repeat(64),
        refusals: [
          { rule: "install-directory-refused", sentence: `${directory}/studio-0/set-1: refused by /app/p/lock` },
        ],
        serving: "bundled",
      }),
    });
    const body = await (await GET(request())).json();
    expect(body.replicas[0].failure.refusals).toEqual([
      {
        rule: "install-directory-refused",
        sentence: "<install directory>/studio-0/set-1: refused by <bundled directory>/lock",
      },
    ]);
  });

  test("a replica row whose failure the reader refuses is raised as a 500, never shown as served", async () => {
    await store.reportReplica({
      ...replica("studio-0", null, "2026-12-15T09:59:00.000Z"),
      state: "install-failed",
      detail: JSON.stringify({ failedDigest: null, refusals: [{ rule: "x" }], serving: "bundled" }),
    });
    expect((await GET(request())).status).toBe(500);
  });

  test("a replica that stopped gracefully is still listed and no longer requires a restart; a recent one that did not stop still does", async () => {
    const one = setVersion(1, [{ name: REDIS, version: "0.1.1", integrity: integrity("Q") }]);
    const two = setVersion(2, [{ name: REDIS, version: "0.1.4", integrity: integrity("R") }], "upgrade");
    store.versions.push(one, two);
    // A rollout restart: the old pod shut down on the old digest, the new pod serves the desired one.
    await store.reportReplica({ ...replica("studio-old", one.digest, "2026-12-15T09:58:00.000Z"), state: "stopped" });
    await store.reportReplica(replica("studio-new", two.digest, "2026-12-15T09:59:00.000Z"));
    const body = await (await GET(request())).json();
    expect(body.replicas.map((row: Record<string, unknown>) => [row.replica, row.state, row.recent])).toEqual([
      ["studio-new", "serving", true],
      ["studio-old", "stopped", true],
    ]);
    expect(body.replicas.map((row: Record<string, unknown>) => row.failure)).toEqual([null, null]);
    expect(body.restartRequired).toBe(false);
    // A replica killed without its shutdown hook keeps its serving row, so it counts until the recent window passes.
    await store.reportReplica(replica("studio-killed", one.digest, "2026-12-15T09:57:00.000Z"));
    expect((await (await GET(request())).json()).restartRequired).toBe(true);
  });

  test("a replica that serves a set of packages Studio ships alone asks for no restart", async () => {
    // Its boot installed nothing and records the whole set's digest (src/lib/provider-install/boot-install.ts).
    const row = setVersion(1, [{ name: "@libredb/provider-postgres", version: "1.0.1", integrity: integrity("S") }]);
    store.versions.push(row);
    await store.reportReplica(replica("studio-0", row.digest, "2026-12-15T09:59:00.000Z"));
    expect((await (await GET(request())).json()).restartRequired).toBe(false);
  });

  test("a set of no package and no set at all are served as no installed set", async () => {
    await store.reportReplica(replica("studio-0", null, "2026-12-15T09:59:00.000Z"));
    const none = await (await GET(request())).json();
    expect([none.desired, none.restartRequired, none.versions]).toEqual([null, false, []]);
    store.versions.push(setVersion(1, [], "remove"));
    expect((await (await GET(request())).json()).restartRequired).toBe(false);
  });

  test("whether a restart is required, over every form a version can have and everything a copy can run", async () => {
    const pinned = [{ name: REDIS, version: "0.1.4", integrity: integrity("R") }];
    const chosen = [{ package: REDIS, inUse: true }];
    const forms = {
      "first form, no package": () => setVersion(2, [], "remove"),
      "first form, a package": () => setVersion(2, pinned),
      "a choice, no package": () => choiceVersion(2, chosen),
      "a choice, a package": () => choiceVersion(2, chosen, pinned),
    };
    const other = "e".repeat(64);
    for (const [form, make] of [["no version", null], ...Object.entries(forms)] as const) {
      const desired = make?.() ?? null;
      store.versions.splice(0, store.versions.length, ...(desired === null ? [] : [desired]));
      const copies = {
        "no version": null,
        "an other version": other,
        ...(desired === null ? {} : { "the version": desired.digest }),
      };
      for (const [copy, digest] of Object.entries(copies)) {
        await store.reportReplica(replica("studio-0", digest, "2026-12-15T09:59:00.000Z"));
        const { restartRequired } = await (await GET(request())).json();
        // A version nothing is followed of, none or the first form without a package, is run by a copy on none.
        const isNothing = form === "no version" || form === "first form, no package";
        const isRun = isNothing ? copy === "no version" : copy === "the version";
        expect([form, copy, restartRequired]).toEqual([form, copy, !isRun]);
      }
    }
  });

  test("a desired version the strict reader refuses is 409 with its rule, as the catalog and plans routes answer it", async () => {
    store.versions.push({ ...setVersion(1, []), digest: "0".repeat(64) });
    const res = await GET(request());
    expect([res.status, await res.json()]).toEqual([
      409,
      {
        reason: "set-digest",
        error: "Set version 1 in the server store is refused: set-digest.",
        refusals: [
          {
            rule: "set-digest",
            pointer: "",
            problem: "value-not-allowed",
            sentence: "the document at /: value-not-allowed",
          },
        ],
      },
    ]);
  });

  test("a row this version of Studio does not understand is named, and the rows beside it stay", async () => {
    store.versions.push(setVersion(1, []), setVersion(2, []), setVersion(3, []));
    store.damaged.add(2);
    const older = await GET(request());
    expect(older.status).toBe(200);
    const body = await older.json();
    expect(body.versions.map(({ version }: { version: number }) => version)).toEqual([3, 1]);
    expect(body.versions[0]).not.toHaveProperty("document");
    expect(body.unreadableVersions).toEqual([2]);
    store.damaged.add(3);
    const newest = await GET(request());
    expect(newest.status).toBe(409);
    expect(await newest.json()).toMatchObject({
      reason: "set-row",
      error: "Set version 3 in the server store is refused: set-row.",
      refusals: [{ rule: "set-row", sentence: 'the row holds the unknown action "borrow"' }],
    });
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

  test("off mode is 409; a user is 403", async () => {
    forgetProviderInstallConfig();
    expect((await GET(request())).status).toBe(409);
    harness.session = { role: "user", username: "bob" };
    expect((await GET(request())).status).toBe(403);
  });
});
