/**
 * A stand-in for the call's declared environment (`ctx.env`), which Studio's host passes on every call: the SDK's own
 * reader over the names this package's manifest declares in `runtime.env`, answered from the values a test gives, so a
 * name the manifest does not declare is refused as the host refuses it.
 */
import { type EnvReader, envReader } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };

/** The declared environment, each declared name answered from `values` and unset where `values` holds none. */
export function declaredEnvironment(values: Readonly<Record<string, string | undefined>> = {}): EnvReader {
  return envReader((manifestJson as unknown as ProviderManifest).runtime.env, (name) => values[name]);
}
