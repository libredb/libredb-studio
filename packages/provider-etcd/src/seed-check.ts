/**
 * etcd's seed check, for the function table's slot `/connection/connectionString/seedCheck`, which the package's table
 * exports under the name the manifest states there (`seedCheck`): Studio calls it on its server once per etcd entry of
 * a seed file at each load, handed the entry as the SDK's `SeedCheckEntry`, and refuses the entry at each field it
 * answers, prefixing the sentence with the connection and the field.
 *
 * The rule is the legacy provider's load check of an etcd seed: an entry opted into MCP whose effective MCP principal is
 * root is refused, at the field that names it. That principal is the entry's agent user where it writes one that is not
 * empty, since MCP then signs in as it, and the entry's own user otherwise, so an entry whose user is root loads beside
 * an agent user of its own. A principal Studio has not resolved at the load (`unjudged`, a credential reference) is the
 * server's to answer, as is every other condition of the read-only proof (authentication on, no root role, READ-only
 * roles on no Kubernetes storage prefix and not on every key), so they are checked when the connection opens, never
 * read from the file. Case-sensitive, as etcd user names are. The sentence quotes no value of the entry.
 */
import type { SeedCheckEntry, SeedRefusal } from "@libredb/provider-sdk/calls";

/** The user etcd's auth store permits every key without a grant. */
const ROOT_USER = "root";

/**
 * Why a seed opted into MCP may not sign in as root: an MCP client reads etcd only through the agent read-only
 * profile, whose proof refuses root by name when the connection opens, so the file is refused instead of loading a
 * connection every MCP call would be refused on.
 */
export const ETCD_MCP_ROOT_REFUSAL =
  "an etcd seed with mcp: true is read by MCP clients under the agent read-only profile, which refuses etcd's root user, since root may read and write every key. Give the seed an etcd user of its own whose roles grant READ only on the prefixes it should read, outside every Kubernetes storage prefix, or remove mcp from this connection.";

/** The seed load's check of an etcd entry: the MCP principal judged where Studio hands it. */
export function etcdSeedCheck(entry: SeedCheckEntry): readonly SeedRefusal[] {
  const { fields, unjudged } = entry;
  const agentUser = fields.agentUser;
  const field =
    (typeof agentUser === "string" && agentUser !== "") || unjudged.includes("agentUser") ? "agentUser" : "user";
  if (fields.mcp !== true || unjudged.includes(field) || fields[field] !== ROOT_USER) return [];
  return [{ field, sentence: ETCD_MCP_ROOT_REFUSAL }];
}
