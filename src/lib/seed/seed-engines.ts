/**
 * The connections of the operator's sources and of the two discoveries by id, name and engine alone, whatever role they
 * are for: what Admin, Engines and the install screen name where an engine goes. None of them is opened, and no other
 * field leaves this module.
 */
import { logger } from "@/lib/logger";
import { getDiscoveredConnections, getDiscoveryStatus } from "./discovery-loader";
import type { DiscoveryState } from "./discovery-source";
import { getKubernetesDiscoveredConnections, getKubernetesDiscoveryStatus } from "./kubernetes-discovery-loader";
import { loadOperatorSources } from "./operator-loader";

/** A source of connections that are not a person's own. */
export type SeedSource = "seeds" | "caprover-discovery" | "kubernetes-discovery";

/** One connection of a source. */
export interface SeedEngine {
  readonly id: string;
  readonly name: string;
  readonly type: string;
}

/** The connections of the operator's sources, available or not. */
export async function operatorSeedEngines(): Promise<SeedEngine[]> {
  const { entries, unavailable } = await loadOperatorSources();
  return [...entries.map(({ connection }) => connection), ...unavailable.map(({ entry }) => entry)].map(
    ({ id, name, type }) => ({ id, name, type }),
  );
}

/** What the operator's sources list and declare, or null where one cannot be read. */
async function operatorSeeds() {
  try {
    return { engines: await operatorSeedEngines(), declaredIds: (await loadOperatorSources()).declaredIds };
  } catch (error) {
    logger.error("The operator's connections could not be read", error, { route: "seed/engines" });
    return null;
  }
}

/** Whether what a discovery lists may be out of date or missing, as it is before the first export. */
const isBehind = (status: { readonly state: DiscoveryState } | null) => status !== null && status.state !== "ok";

/** The connections of every source, and the sources that could not be read. */
export async function seedEngines(): Promise<{
  readonly engines: readonly SeedEngine[];
  readonly unreadable: readonly SeedSource[];
}> {
  const operator = await operatorSeeds();
  const found = [
    ...(await getDiscoveredConnections()),
    ...(await getKubernetesDiscoveredConnections()).map(({ connection }) => connection),
  ];
  const isMissing: Readonly<Record<SeedSource, boolean>> = {
    seeds: operator === null,
    "caprover-discovery": isBehind(await getDiscoveryStatus()),
    "kubernetes-discovery": isBehind(await getKubernetesDiscoveryStatus()),
  };
  // A discovered connection whose id the operator declares is not listed (./index.ts).
  const discovered = found.filter(({ id }) => !operator?.declaredIds.has(id));
  return {
    engines: [...(operator?.engines ?? []), ...discovered.map(({ id, name, type }) => ({ id, name, type }))],
    unreadable: (Object.keys(isMissing) as SeedSource[]).filter((source) => isMissing[source]),
  };
}
