/**
 * MongoDB's resource discovery function, for the function table's slot `/resourceDiscovery/connection`: Studio calls
 * it on its server for one user of a MongoDB Community resource a cluster's discovery export listed under the kind the
 * manifest's `resourceDiscovery` declares, handing it the kept Secret keys that hold a value, and connects the fields
 * it answers on the member pod it answers under the Service the exporter checked.
 *
 * It ports Studio's mapping of the kind (`fields` of the MongoDB Community row in
 * src/lib/seed/kubernetes-discovery-contract.ts at f075f567f), check for check and in that order. The Secret's username
 * must be the row's user, and every host of its standard connection string a pod record of the resource under its
 * Service; the connection is built from fields alone, so neither the string nor any option the operator appends to it
 * reaches the driver, and an SRV string is refused. The string's options and credentials are never read, and no
 * answer quotes it.
 */
import type { DiscoveredResource, ResourceConnection } from "@libredb/provider-sdk/calls";

/** The database MongoDB Community authenticates a user against when the user names none. */
const ADMIN_DATABASE = "admin";
const SCHEME = "mongodb://";
/** A port a connection string's host names: 1 to 65535, written in at most five digits. */
const PORT_MAX = 65_535;

/** `text` with every character a regular expression gives a meaning escaped. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text of the kept field `id`; anything else is a host defect, since the field states an absent text. */
function textValue(resource: DiscoveredResource, id: string): string {
  const value = resource.values[id];
  if (typeof value === "string") return value;
  throw new TypeError(`Studio handed the field ${id} as something other than a text`);
}

/** The list of the kept list field `id`; anything else is a host defect, since a list field is always handed. */
function listValue(resource: DiscoveredResource, id: string): readonly string[] {
  const value = resource.values[id];
  if (Array.isArray(value)) return value as readonly string[];
  throw new TypeError(`Studio handed the field ${id} as something other than a list`);
}

/**
 * The first host of a MongoDB connection string, as the pod and the stated port of the member it names, when every
 * host is a pod record of the row's resource under its Service: `<name>-<ordinal>.<service>`, or that in the cluster
 * domain, where `<service>` is the `<service>.<namespace>.svc` Studio hands. The authority ends at the first `/` or
 * `?`, and its hosts follow its last `@`.
 */
function firstHost(
  uri: string,
  resource: DiscoveredResource,
): { ok: true; pod: string; port: number | undefined } | { ok: false; id: string } {
  if (!uri.startsWith(SCHEME)) return { ok: false, id: "scheme" };
  const rest = uri.slice(SCHEME.length);
  const end = rest.search(/[/?]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const hosts = authority.slice(authority.lastIndexOf("@") + 1);
  if (hosts === "") return { ok: false, id: "no-host" };
  const member = new RegExp(
    `^(${escapeRegExp(resource.name)}-(?:0|[1-9][0-9]*))\\.${escapeRegExp(resource.service)}(?:\\.${escapeRegExp(resource.clusterDomain)})?(?::(\\d{1,5}))?$`,
  );
  const members: { pod: string; port: number | undefined }[] = [];
  for (const entry of hosts.split(",")) {
    const match = member.exec(entry);
    if (match === null) return { ok: false, id: "host" };
    const stated = match[2];
    const port = stated === undefined ? undefined : Number(stated);
    if (port !== undefined && (port < 1 || port > PORT_MAX)) return { ok: false, id: "port" };
    members.push({ pod: match[1] as string, port });
  }
  return { ok: true, ...(members[0] as { pod: string; port: number | undefined }) };
}

/**
 * The connection of one user of a discovered MongoDB Community resource, the key its Secret lacks, or the declared
 * refusal: the first host's pod and its stated port (the default port where it states none), the user's first role
 * database that is not admin, else the user's own database, and the user's database as authSource.
 */
export function resourceConnection(resource: DiscoveredResource): ResourceConnection {
  if (resource.kind !== "mongo") {
    throw new TypeError(`Studio handed a resource of the kind ${resource.kind}, which the manifest does not declare`);
  }
  const { secret } = resource;
  const user = secret.username;
  if (user === undefined) return { kind: "missing", key: "username" };
  if (user !== resource.user) return { kind: "refused", id: "username" };
  const password = secret.password;
  if (password === undefined) return { kind: "missing", key: "password" };
  const uri = secret["connectionString.standard"];
  if (uri === undefined) return { kind: "missing", key: "connectionString.standard" };
  const first = firstHost(uri, resource);
  if (!first.ok) return { kind: "refused", id: first.id };
  const authSource = textValue(resource, "db");
  const database = listValue(resource, "roles").find((db) => db !== ADMIN_DATABASE) ?? authSource;
  return {
    kind: "connection",
    fields: { user, password, database, authSource },
    ...(first.port === undefined ? {} : { port: first.port }),
    member: first.pod,
  };
}
