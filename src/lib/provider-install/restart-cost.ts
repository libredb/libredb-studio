/**
 * What applying a plan costs at the restart that installs it (docs/PROVIDER_HOST.md, "Installing from the admin
 * screen"). Studio never restarts itself; the admin restarts the deployment, and each case below names what that
 * restart does here, from facts the process holds, never guessed:
 *
 * - `auth-secrets-generated`: the JWT secret or the admin password came from the auth bootstrap file, not the
 *   environment (`authSecretOrigins`), and the data directory that holds the file is not declared persistent
 *   (`LIBREDB_DATA_PERSISTENCE`, ./install-mode.ts; `undeclared` is shown as such): a new container signs every user
 *   out, and a new admin password is generated.
 * - `openshift-single-replica`: OpenShift sign-in keeps its tokens in server memory and allows one replica, so the
 *   restart is an outage and everyone signs in again.
 * - `single-replica`: at most one replica reported in the last ten minutes, so the restart is an outage of one boot and
 *   the install, shown as the trial's measured install time.
 * - `unshared-store`: the replicas cannot share the store (`storageSharedByReplicas`), so the deployment has one
 *   replica.
 * - `agent-local-ledger`: the agent runs on its local ledger, which forbids a second replica.
 * - `rolling-possible`: several recent replicas, the JWT secret from the environment, a shared store, no local
 *   agent ledger and a sign-in other than OpenShift's, which allows one replica, so a rolling restart keeps the
 *   deployment serving.
 *
 * And the memory a restart adds: the boot heap of each package added, measured at about 0.8 MB each (#3543); the boot
 * installer child's peak for a set of that size, measured as 152 MiB for 2 packages, 188 MiB for 10 and 248 MiB for 38
 * (scripts/build-install-module.mjs), null above 38, which no measurement covers; against the container's memory limit,
 * read from cgroup v2's `memory.max`, "unknown" where that file cannot be read.
 */
import * as fs from "node:fs";
import type { AuthSecretOrigins } from "@/lib/auth-bootstrap";
import type { AuthProvider } from "@/lib/config/auth-provider";
import type { DataPersistence } from "./install-mode";

/** The boot heap one installed package adds, in MB (#3543). */
export const BOOT_HEAP_MB_PER_PACKAGE = 0.8;

/** The installer child's measured peak RSS, in MiB, for a set of at most `upTo` packages. */
const INSTALLER_PEAKS: readonly { readonly upTo: number; readonly mib: number }[] = [
  { upTo: 2, mib: 152 },
  { upTo: 10, mib: 188 },
  { upTo: 38, mib: 248 },
];

/** How recently a replica must have reported to count as running, in milliseconds. */
export const RECENT_REPLICA_MS = 10 * 60 * 1000;

/** The cgroup v2 file holding the container's memory limit. */
const CGROUP_MEMORY_MAX = "/sys/fs/cgroup/memory.max";

/** The container's memory limit: bytes, none, or unknown where the cgroup file cannot be read. */
export type MemoryLimit =
  { readonly kind: "bytes"; readonly bytes: number } | { readonly kind: "unlimited" } | { readonly kind: "unknown" };

/** The facts a restart cost is computed from. */
export interface RestartFacts {
  readonly authSecrets: AuthSecretOrigins;
  readonly dataPersistence: DataPersistence;
  readonly authProvider: AuthProvider;
  /** Whether every replica shares the server store (`storageSharedByReplicas`, src/lib/storage/provider-type.ts). */
  readonly sharedStore: boolean;
  readonly agentLocalLedger: boolean;
  /** Replicas that reported within `RECENT_REPLICA_MS` and have not stopped. */
  readonly recentReplicas: number;
  /** The trial's measured run time, in milliseconds. */
  readonly installMs: number;
  /** Packages the planned set installs: every one but those Studio ships. */
  readonly packageCount: number;
  /** Packages of those that the desired set does not hold. */
  readonly packagesAdded: number;
  readonly memoryLimit: MemoryLimit;
}

export type RestartCase =
  | {
      readonly case: "auth-secrets-generated";
      readonly secrets: readonly ("jwtSecret" | "adminPassword")[];
      readonly dataPersistence: DataPersistence;
    }
  | { readonly case: "openshift-single-replica" }
  | { readonly case: "single-replica"; readonly recentReplicas: number; readonly installMs: number }
  | { readonly case: "unshared-store" }
  | { readonly case: "agent-local-ledger" }
  | { readonly case: "rolling-possible"; readonly recentReplicas: number };

export interface RestartCost {
  readonly cases: readonly RestartCase[];
  readonly memory: {
    readonly packagesAdded: number;
    readonly bootHeapMb: number;
    /** Null for a set larger than any measured. */
    readonly installerPeakMib: number | null;
    readonly containerLimit: MemoryLimit;
  };
}

/** The restart cost of `facts`; see the module's docblock. */
export function restartCost(facts: RestartFacts): RestartCost {
  const cases: RestartCase[] = [];
  const generated = (["jwtSecret", "adminPassword"] as const).filter(
    (secret) => facts.authSecrets[secret] === "bootstrap-file",
  );
  if (generated.length > 0 && facts.dataPersistence !== "persistent") {
    cases.push({ case: "auth-secrets-generated", secrets: generated, dataPersistence: facts.dataPersistence });
  }
  if (facts.authProvider === "openshift") cases.push({ case: "openshift-single-replica" });
  if (facts.recentReplicas <= 1) {
    cases.push({ case: "single-replica", recentReplicas: facts.recentReplicas, installMs: facts.installMs });
  }
  if (!facts.sharedStore) cases.push({ case: "unshared-store" });
  if (facts.agentLocalLedger) cases.push({ case: "agent-local-ledger" });
  if (
    facts.recentReplicas > 1 &&
    facts.authProvider !== "openshift" &&
    facts.authSecrets.jwtSecret === "environment" &&
    facts.sharedStore &&
    !facts.agentLocalLedger
  ) {
    cases.push({ case: "rolling-possible", recentReplicas: facts.recentReplicas });
  }
  const peak = INSTALLER_PEAKS.find(({ upTo }) => facts.packageCount <= upTo);
  return {
    cases,
    memory: {
      packagesAdded: facts.packagesAdded,
      bootHeapMb: facts.packagesAdded * BOOT_HEAP_MB_PER_PACKAGE,
      installerPeakMib: peak === undefined ? null : peak.mib,
      containerLimit: facts.memoryLimit,
    },
  };
}

/** The codes of a cgroup file this process cannot read: the limit is then unknown. */
const UNREADABLE = new Set(["ENOENT", "EACCES", "EPERM"]);

/**
 * The memory limit `file` states: a byte count, or `max` for none; `unknown` where it cannot be read. Any other content,
 * and any other error, is raised.
 */
export function readMemoryLimit(file: string = CGROUP_MEMORY_MAX): MemoryLimit {
  let text: string;
  try {
    // turbopackIgnore: the cgroup file, not a project file; storageLocation (src/lib/data-dir.ts) says why.
    text = fs.readFileSync(/* turbopackIgnore: true */ file, "utf8").trim();
  } catch (error) {
    if (UNREADABLE.has((error as NodeJS.ErrnoException).code ?? "")) return { kind: "unknown" };
    throw error;
  }
  if (text === "max") return { kind: "unlimited" };
  if (/^[0-9]+$/.test(text)) return { kind: "bytes", bytes: Number(text) };
  throw new Error(`${file} holds neither a byte count nor max`);
}
