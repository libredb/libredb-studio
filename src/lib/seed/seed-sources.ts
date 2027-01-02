import fs from "node:fs";
import { discoveryPath } from "./discovery-loader";
import { kubernetesDiscoveryPath } from "./kubernetes-discovery-loader";
import { seedConfigPath } from "./sources/file";

/**
 * Whether the operator brings connections of their own: a seed file, named or at its default path, or one of the two
 * discoveries. A file that is named and missing counts, since its connections are meant to come.
 */
export function hasSeedSource(): boolean {
  const { path, explicit } = seedConfigPath();
  return explicit || fs.existsSync(path) || discoveryPath() !== undefined || kubernetesDiscoveryPath() !== undefined;
}
