/**
 * The rows the Kubernetes discovery exporter (docker/discover-kubernetes.mjs) builds from the resource kinds bundled
 * provider packages declare, read the way the exporter reads them in the image: the packages written out as a bundled
 * providers directory (tests/helpers/bundled-providers-fixture.ts), read back with `readBundledManifests` and built
 * with `declaredKinds`. The committed bundled packages by default.
 *
 * The exporter is JavaScript, so the caller names the row type its assertions read.
 */
import { rmSync } from "node:fs";
import { declaredKinds, readBundledManifests } from "../../../docker/discover-kubernetes.mjs";
import { type BundledPackage, writeBundledProviders } from "../bundled-providers-fixture";

export function declaredExporterRows<Row>(packages?: readonly BundledPackage[]): Row[] {
  const directory = writeBundledProviders(packages);
  try {
    return declaredKinds(readBundledManifests({ LIBREDB_BUNDLED_PROVIDERS_DIR: directory })) as unknown as Row[];
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
