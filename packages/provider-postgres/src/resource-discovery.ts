/**
 * PostgreSQL's resource discovery function, for the function table's slot `/resourceDiscovery/connection`: Studio calls
 * it on its server for one row of a resource a cluster's discovery export listed under one of the kinds the manifest's
 * `resourceDiscovery` declares, handing it the kept Secret keys that hold a value, and connects the fields it answers
 * on the Service the exporter checked, on the port it answers or port 5432, the manifest's default.
 *
 * It ports Studio's mapping of the three kinds (`fields` of the CloudNativePG family's and the Crunchy PGO rows in
 * src/lib/seed/kubernetes-discovery-contract.ts at f075f567f), check for check and in that order; the host is Studio's
 * to build, so the Secret's host is compared and never answered.
 */
import type { DiscoveredResource, ResourceConnection } from "@libredb/provider-sdk/calls";

/** The database CloudNativePG's initdb creates when the resource names none. */
const CNPG_DEFAULT_DATABASE = "app";
/** A port value of an operator-written Secret: 1 to 65535, written in at most five digits. */
const PORT_PATTERN = /^\d{1,5}$/;
const PORT_MAX = 65_535;

/** A port of an operator-written Secret, or undefined where it is none. */
function validPort(value: string | undefined): number | undefined {
  if (value === undefined || !PORT_PATTERN.test(value)) return undefined;
  const port = Number(value);
  return port >= 1 && port <= PORT_MAX ? port : undefined;
}

/** The text of the kept field `id`, or undefined where the resource states none; any other value is a host defect. */
function textValue(resource: DiscoveredResource, id: string): string | undefined {
  const value = resource.values[id];
  if (value === undefined || typeof value === "string") return value;
  throw new TypeError(`Studio handed the field ${id} as something other than a text`);
}

/**
 * A row of the CloudNativePG family (`cnpg`, `edbpg`): from the operator's `<name>-app` Secret every field but the
 * host, its port included; from a Secret the resource's author supplied only the user and password, the database being
 * initdb's, `app` by default, on the default port.
 */
function cnpgFamily(resource: DiscoveredResource): ResourceConnection {
  const { secret } = resource;
  const user = secret.username;
  if (user === undefined) return { kind: "missing", key: "username" };
  const password = secret.password;
  if (password === undefined) return { kind: "missing", key: "password" };
  if (resource.supplied) {
    const database = textValue(resource, "database") ?? CNPG_DEFAULT_DATABASE;
    return { kind: "connection", fields: { user, password, database } };
  }
  const database = secret.dbname;
  if (database === undefined) return { kind: "missing", key: "dbname" };
  const port = validPort(secret.port);
  if (port === undefined) return { kind: "refused", id: "port" };
  return { kind: "connection", fields: { user, password, database }, port };
}

/**
 * A Crunchy PGO row, one per database user: every field from the user's Secret, whose `user` must be the row's user and
 * whose `host` must name the primary Service, short or in the cluster domain.
 */
function pgo(resource: DiscoveredResource): ResourceConnection {
  const { secret } = resource;
  const user = secret.user;
  if (user === undefined) return { kind: "missing", key: "user" };
  if (user !== resource.user) return { kind: "refused", id: "user" };
  const password = secret.password;
  if (password === undefined) return { kind: "missing", key: "password" };
  const host = secret.host;
  if (host === undefined) return { kind: "missing", key: "host" };
  if (host !== resource.service && host !== `${resource.service}.${resource.clusterDomain}`) {
    return { kind: "refused", id: "host" };
  }
  const port = validPort(secret.port);
  if (port === undefined) return { kind: "refused", id: "port" };
  const database = secret.dbname;
  if (database === undefined) return { kind: "missing", key: "dbname" };
  return { kind: "connection", fields: { user, password, database }, port };
}

/** The connection of a discovered PostgreSQL resource row, the key its Secret lacks, or the declared refusal. */
export function resourceConnection(resource: DiscoveredResource): ResourceConnection {
  switch (resource.kind) {
    case "cnpg":
    case "edbpg":
      return cnpgFamily(resource);
    case "pgo":
      return pgo(resource);
    default:
      throw new TypeError(`Studio handed a resource of the kind ${resource.kind}, which the manifest does not declare`);
  }
}
