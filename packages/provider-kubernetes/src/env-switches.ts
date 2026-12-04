/**
 * The two operator switches the package reads, each off unless the operator sets it to an on spelling.
 *
 * `KUBERNETES_ALLOW_INSECURE_TLS` lets a connection whose SSL mode is require, or whose certificate check is off, send
 * its token; `KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT` lets a connection send plain HTTP to this machine, for kubectl
 * proxy, and is the one the npx and desktop launchers set when Studio listens on this machine only (Studio's
 * bin/lib/launcher-utils.mjs, `LOOPBACK_PLAINTEXT_FLAG`). Both are declared in the manifest's `runtime.env` and read
 * only through the open's declared environment (`ctx.env`), so the package never reads the process's environment
 * itself, and a name the manifest does not declare is refused by the SDK's reader.
 *
 * A switch is read at every read, as the legacy provider read its variable on every connect, so an operator's change
 * takes effect at the next open, and nothing is kept between opens.
 */
import type { EnvReader } from "@libredb/provider-sdk/calls";
import { DatabaseConfigError } from "./failures";

/** Lets a connection whose SSL mode is require, or whose certificate check is off, send its token. */
export const KUBERNETES_ALLOW_INSECURE_TLS = "KUBERNETES_ALLOW_INSECURE_TLS";
/** Lets a connection send plain HTTP to this machine, for kubectl proxy. */
export const KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT = "KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT";

/** The name of one of the two switches. */
export type KubernetesSwitch = typeof KUBERNETES_ALLOW_INSECURE_TLS | typeof KUBERNETES_ALLOW_LOOPBACK_PLAINTEXT;

/**
 * Whether a switch is on, read with the spellings Studio's DB_HTTP_BLOCK_PRIVATE_HOSTS accepts, trimmed and in any
 * case: off when unset, empty, `false`, `off` or `0`, on for `true`, `on` or `1`. Only the spellings are shared: Studio
 * reads its own variable once per process and refuses to boot on a value it cannot read, while this reads its switch
 * at every read and refuses only the open that reads it.
 *
 * @throws {DatabaseConfigError} For any other value, naming the switch and never repeating the value.
 */
export function operatorSwitchOn(env: EnvReader, name: KubernetesSwitch): boolean {
  const value = env.get(name)?.trim().toLowerCase();
  if (value === undefined || value === "" || value === "false" || value === "off" || value === "0") return false;
  if (value === "true" || value === "on" || value === "1") return true;
  throw new DatabaseConfigError(`Invalid ${name}: expected true or false.`);
}
