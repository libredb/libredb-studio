/**
 * The restart cost a plan shows (src/lib/provider-install/restart-cost.ts): each case it names from the facts the
 * process holds, one test per case, the memory a restart adds against the container limit read from cgroup, and
 * "unknown" where that limit cannot be read, never a default.
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import path from "node:path";
import {
  BOOT_HEAP_MB_PER_PACKAGE,
  readMemoryLimit,
  type RestartFacts,
  restartCost,
} from "@/lib/provider-install/restart-cost";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

const scratch = scratchDirectory("libredb-restart-cost-");

afterAll(() => {
  removeScratch(scratch);
});

/** Facts of a deployment that can roll: two replicas, secrets from the environment, a shared store, no local agent ledger. */
function rolling(): RestartFacts {
  return {
    authSecrets: { jwtSecret: "environment", adminPassword: "environment" },
    dataPersistence: "persistent",
    authProvider: "local",
    sharedStore: true,
    agentLocalLedger: false,
    recentReplicas: 2,
    installMs: 4200,
    packageCount: 3,
    packagesAdded: 1,
    memoryLimit: { kind: "bytes", bytes: 1024 * 1024 * 1024 },
  };
}

function caseIds(facts: RestartFacts): string[] {
  return restartCost(facts).cases.map((entry) => entry.case);
}

describe("the cases", () => {
  test("rolling-possible: several recent replicas, the JWT secret from the environment, a shared store and no local ledger", () => {
    expect(caseIds(rolling())).toEqual(["rolling-possible"]);
  });

  test("auth-secrets-generated: a secret from the bootstrap file where the data is not declared persistent, naming each secret and the persistence", () => {
    const facts = {
      ...rolling(),
      authSecrets: { jwtSecret: "bootstrap-file", adminPassword: "bootstrap-file" },
    } as const;
    expect(restartCost({ ...facts, dataPersistence: "undeclared" }).cases).toContainEqual({
      case: "auth-secrets-generated",
      secrets: ["jwtSecret", "adminPassword"],
      dataPersistence: "undeclared",
    });
    expect(caseIds({ ...facts, dataPersistence: "ephemeral" })).toContain("auth-secrets-generated");
    expect(caseIds({ ...facts, dataPersistence: "persistent" })).not.toContain("auth-secrets-generated");
    const password = { ...rolling(), dataPersistence: "ephemeral" as const };
    password.authSecrets = { jwtSecret: "environment", adminPassword: "bootstrap-file" };
    expect(restartCost(password).cases).toContainEqual({
      case: "auth-secrets-generated",
      secrets: ["adminPassword"],
      dataPersistence: "ephemeral",
    });
  });

  test("openshift-single-replica: OpenShift sign-in keeps tokens in memory, so everyone signs in again", () => {
    expect(caseIds({ ...rolling(), authProvider: "openshift", recentReplicas: 1 })).toContain(
      "openshift-single-replica",
    );
  });

  test("OpenShift with several recent replicas is openshift-single-replica, never rolling-possible, since its sign-in allows one", () => {
    expect(caseIds({ ...rolling(), authProvider: "openshift", recentReplicas: 3 })).toEqual([
      "openshift-single-replica",
    ]);
  });

  test("single-replica: one recent replica or none, the outage the trial's measured install time", () => {
    expect(restartCost({ ...rolling(), recentReplicas: 1 }).cases).toContainEqual({
      case: "single-replica",
      recentReplicas: 1,
      installMs: 4200,
    });
    expect(caseIds({ ...rolling(), recentReplicas: 0 })).toContain("single-replica");
  });

  test("unshared-store: a store the replicas cannot share holds the deployment to one replica", () => {
    expect(caseIds({ ...rolling(), sharedStore: false })).toEqual(["unshared-store"]);
  });

  test("agent-local-ledger: the agent's local ledger forbids a second replica", () => {
    expect(caseIds({ ...rolling(), agentLocalLedger: true })).toEqual(["agent-local-ledger"]);
  });

  test("a JWT secret from the bootstrap file keeps several replicas from rolling", () => {
    const facts = { ...rolling(), authSecrets: { jwtSecret: "bootstrap-file", adminPassword: "environment" } } as const;
    expect(caseIds(facts)).toEqual([]);
  });
});

describe("the memory", () => {
  test("names the boot heap of the packages added, the installer's measured peak for the set's size and the container limit", () => {
    expect(restartCost({ ...rolling(), packagesAdded: 5, packageCount: 10 }).memory).toEqual({
      packagesAdded: 5,
      bootHeapMb: 5 * BOOT_HEAP_MB_PER_PACKAGE,
      installerPeakMib: 188,
      containerLimit: { kind: "bytes", bytes: 1024 * 1024 * 1024 },
    });
    expect(restartCost({ ...rolling(), packageCount: 2 }).memory.installerPeakMib).toBe(152);
    expect(restartCost({ ...rolling(), packageCount: 38 }).memory.installerPeakMib).toBe(248);
  });

  test("a set larger than any measured has no measured installer peak, answered as null, never extrapolated", () => {
    expect(restartCost({ ...rolling(), packageCount: 39 }).memory.installerPeakMib).toBeNull();
  });
});

describe("readMemoryLimit", () => {
  test("reads a cgroup v2 memory.max in bytes, and max as no limit", () => {
    const file = path.join(scratch, "memory.max");
    fs.writeFileSync(file, "536870912\n");
    expect(readMemoryLimit(file)).toEqual({ kind: "bytes", bytes: 536870912 });
    fs.writeFileSync(file, "max\n");
    expect(readMemoryLimit(file)).toEqual({ kind: "unlimited" });
  });

  test("a file that is not there is unknown, said so explicitly", () => {
    expect(readMemoryLimit(path.join(scratch, "absent"))).toEqual({ kind: "unknown" });
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "a file this process may not read is unknown too",
    () => {
      const file = path.join(scratch, "locked.max");
      fs.writeFileSync(file, "1\n");
      fs.chmodSync(file, 0o000);
      try {
        expect(readMemoryLimit(file)).toEqual({ kind: "unknown" });
      } finally {
        fs.chmodSync(file, 0o644);
      }
    },
  );

  test("a file holding anything else is raised, never read as a default", () => {
    const file = path.join(scratch, "garbled");
    fs.writeFileSync(file, "lots\n");
    expect(() => readMemoryLimit(file)).toThrow(`${file} holds neither a byte count nor max`);
  });

  test("an error reading it other than absence or permission is raised, never read as unknown", () => {
    expect(() => readMemoryLimit(scratch)).toThrow("EISDIR");
  });
});
