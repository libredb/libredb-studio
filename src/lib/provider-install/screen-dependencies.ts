/**
 * The server's dependencies of the provider install screen (./screen.ts): the server store (store mode has one, the
 * preflight refused it without), the boot install's installer child runner and the check that it can run, the clock, the host name as the replica id,
 * the package states boot recorded, the operator's seeded connections and the restart facts this process holds. The
 * route tests replace this module; tests/integration/provider-install-routes.test.ts runs it.
 */
import { randomBytes } from "node:crypto";
import os from "node:os";
import { resolveAgentDurableBackend, isAgentRuntimeEnabled } from "@/lib/agent/config";
import { authSecretOrigins } from "@/lib/auth-bootstrap";
import { authProvider } from "@/lib/config/auth-provider";
import { providerPackageStates } from "@/lib/provider-host/package-states";
import { loadOperatorSources } from "@/lib/seed/operator-loader";
import { getStorageProvider } from "@/lib/storage/factory";
import { storageSharedByReplicas } from "@/lib/storage/provider-type";
import type { ProviderSetStore } from "@/lib/storage/types";
import { runInstallerChild } from "./installer-child";
import { installerProblem } from "./installer-files";
import { dataPersistenceSetting } from "./install-mode";
import { readMemoryLimit } from "./restart-cost";
import type { ScreenDependencies } from "./screen";

export const SCREEN_DEPENDENCIES: ScreenDependencies = {
  // Store mode has a server store: the preflight refused it with STORAGE_PROVIDER local.
  store: async () => (await getStorageProvider()) as ProviderSetStore,
  runInstaller: runInstallerChild,
  installerProblem,
  now: () => new Date(),
  // The id the replica's row in the store and its install directory have (./replica-report.ts, ./boot-install.ts).
  replica: () => os.hostname(),
  randomId: () => randomBytes(16).toString("hex"),
  packageStates: providerPackageStates,
  seeded: async () => {
    const load = await loadOperatorSources();
    return [
      ...load.entries.map(({ connection: { id, name, type } }) => ({ id, name, type })),
      ...load.unavailable.map(({ entry: { id, name, type } }) => ({ id, name, type })),
    ];
  },
  restartFacts: () => {
    const authSecrets = authSecretOrigins();
    if (authSecrets === null) throw new Error("The restart cost was asked for before the auth bootstrap ran");
    const persistence = dataPersistenceSetting();
    // The store-mode preflight refused the boot under an invalid value.
    if ("invalid" in persistence) throw new Error("LIBREDB_DATA_PERSISTENCE is invalid");
    return {
      authSecrets,
      dataPersistence: persistence.value,
      authProvider: authProvider(),
      sharedStore: storageSharedByReplicas(),
      agentLocalLedger: isAgentRuntimeEnabled() && resolveAgentDurableBackend() === "local",
      memoryLimit: readMemoryLimit(),
    };
  },
};
