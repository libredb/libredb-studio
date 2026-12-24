/**
 * What the CapRover discovery exporter (docker/discover.mjs) forwards of a service, built from the container
 * discovery bundled provider packages declare and read the way the exporter reads it in the image: the packages
 * written out as a bundled providers directory (tests/helpers/bundled-providers-fixture.ts), read back with
 * `readBundledManifests` and built with `declaredForwarding`. The committed bundled packages by default.
 */
import { rmSync } from "node:fs";
import { declaredForwarding, readBundledManifests } from "../../docker/discover.mjs";
import { type BundledPackage, writeBundledProviders } from "./bundled-providers-fixture";

/** The exporter's forwarding: the env keys it copies, sorted, the pattern reading a command's password variable, and each declared flag's keys. */
export interface ExporterForwarding {
  readonly envKeys: readonly string[];
  readonly commandPassword: RegExp | null;
  readonly commandPasswordFlags: Readonly<Record<string, readonly string[]>>;
}

export function declaredExporterForwarding(packages?: readonly BundledPackage[]): ExporterForwarding {
  const directory = writeBundledProviders(packages);
  try {
    return declaredForwarding(readBundledManifests({ LIBREDB_BUNDLED_PROVIDERS_DIR: directory }));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
