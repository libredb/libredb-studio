/**
 * The server's dependencies of Admin, Engines (./engines-screen.ts): the server store, what the start of this process
 * recorded, the engines of the installed catalog, the operator's connections with the discovered ones and the listed
 * samples. The route tests replace this module; tests/integration/engines-page-route.test.ts runs it.
 */
import { authSecretOrigins } from "@/lib/auth-bootstrap";
import { notInUseEngines, servedEngines } from "@/lib/db/server-catalog";
import { engineChoice } from "@/lib/provider-host/engine-choice";
import { seededSamples } from "@/lib/seed/samples";
import { seedEngines } from "@/lib/seed/seed-engines";
import { getStorageProvider } from "@/lib/storage/factory";
import type { EnginesDependencies } from "./engines-screen";
import { providerInstallOutcome } from "./install-outcome";
import { dataPersistenceSetting } from "./install-mode";
import { generatedSecrets } from "./restart-sentences";
import { SCREEN_DEPENDENCIES } from "./screen-dependencies";

/** What the start recorded under `what`, which a booted server always has. */
function recorded<Value>(value: Value | null, what: string): Value {
  if (value === null) throw new Error(`The engines were asked for before the start recorded ${what}`);
  return value;
}

export const ENGINES_DEPENDENCIES: EnginesDependencies = {
  store: getStorageProvider,
  choice: () => recorded(engineChoice(), "which are in use"),
  packageStates: SCREEN_DEPENDENCIES.packageStates,
  installFailed: () => (providerInstallOutcome()?.failure ?? null) !== null,
  served: () =>
    new Map(
      [...servedEngines()].map(([id, { client, relatives }]) => [
        id,
        { name: client.displayName, products: relatives.map(({ product }) => product) },
      ]),
    ),
  unused: notInUseEngines,
  seeded: seedEngines,
  sampled: () => seededSamples().map(({ type }) => type),
  generatedSecrets: () => {
    const persistence = dataPersistenceSetting();
    return generatedSecrets(
      recorded(authSecretOrigins(), "where the sign-in secrets came from"),
      "invalid" in persistence ? "invalid" : persistence.value,
    );
  },
  now: SCREEN_DEPENDENCIES.now,
  replica: SCREEN_DEPENDENCIES.replica,
};
