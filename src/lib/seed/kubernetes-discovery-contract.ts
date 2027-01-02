/**
 * The Kubernetes discovery contract (docs/SEED_CONNECTIONS.md, "Platform discovery (Kubernetes)"): the connection id
 * rule, and the seed connection each exported database becomes through the resource kind its engine's package declares.
 *
 * Studio names no engine and no operator here. A database is mapped through the served kind its entry names
 * (`servedResourceKinds` in ./resource-discovery-kinds.ts): the kind's reading of the pruned resource gives the row's
 * user, its Secret's and its Service's names and its TLS mode, and the function of the engine that declares the kind
 * gives the connection's fields. The same declarations are read by the exporter (docker/discover-kubernetes.mjs) and
 * by the Rancher extension, which builds the link that opens a connection from the resource alone. The golden fixture
 * (tests/fixtures/kubernetes-discovery-golden.json) pins the mapping, the exporter and the extension together, and the
 * extension copies it from a released tag.
 *
 * Every connection is built here with its access fields forced in code, written after the function's fields so no
 * answer can set one: its id and name, the engine's type, the host under the Service the exporter checked, the port,
 * the namespace as its group, its kind's TLS mode, managed, the admin role; and no MCP opt-in, no read-only mode, no
 * connection string. Each is parsed as the same entry written in a seed file read in literal mode is
 * (`LiteralSeedEntrySchema` in ./types.ts). A database whose kind no served bundled package declares is refused, naming
 * the kind, and one whose kind two engines declare is refused, naming both. A connection's id is `k8s-<slug>-` and the
 * first 32 hex characters of SHA-256 over its key, `<namespace>/<name>`, or `<namespace>/<name>/<user>` for a kind
 * that gives one row per database user. Every host is a fully qualified name with a trailing dot in the cluster domain
 * SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN names, `cluster.local` by default, so the pod's DNS search path never
 * applies; while that variable is not a DNS name, no database is listed.
 * The roles a session sees, the literal marker and the Secret marker the Kubernetes access review reads are set after
 * filterByRoles, in src/lib/seed/index.ts, because filterByRoles copies a fixed field list.
 *
 * A refusal names a field, a key or a Secret, never a value: the values are database passwords.
 */
import { createHash } from "node:crypto";
import { notInUseTypeSentence } from "@/lib/db/type-id-sentences";
import type {
  KubernetesDiscoveredDatabase,
  KubernetesDiscoveredResource,
  KubernetesSecretProblem,
} from "./kubernetes-discovery-export";
import {
  type ResourceReading,
  readPrunedResource,
  readResourceConnection,
  type ServedResourceKind,
  servedResourceKinds,
} from "./resource-discovery-kinds";
import { isSeedConnection, LiteralSeedEntrySchema, type SeedFileConnection } from "./types";

/** The Kubernetes Secret a connection's credentials come from, which the access review asks about. */
export interface KubernetesSecretRef {
  readonly namespace: string;
  readonly name: string;
}

/** The seed schema's bound on a connection's name. */
const NAME_MAX_CHARS = 128;
/** The cluster domain while SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN is unset or blank, Kubernetes' default. */
const DEFAULT_CLUSTER_DOMAIN = "cluster.local";
/** The longest DNS name, without its trailing dot. */
const DNS_NAME_MAX_CHARS = 253;
/** A DNS label as Kubernetes writes one: 1 to 63 lowercase letters, digits and inner hyphens. */
const DNS_LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const INVALID_CLUSTER_DOMAIN =
  "SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN is not a DNS name: name the cluster's domain, such as cluster.local, in lowercase letters, digits and hyphens, with dots between its labels and none at either end";
/** The label every Service's name carries before the cluster domain, `<service>.<namespace>.svc.<domain>`. */
const SERVICES_LABEL = "svc";
const SVC_CLUSTER_DOMAIN =
  "SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN starts with the Services' subdomain, which every discovered host already carries: name the cluster domain itself, such as cluster.local";

/**
 * The cluster's DNS domain, which every discovered host ends in: SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN, trimmed, or
 * `cluster.local` while it is unset or blank. It is read on every mapping, never cached with the export. A value that
 * is not a DNS name, or whose first label is `svc`, is refused, naming the variable and not the value.
 */
function kubernetesClusterDomain(): { ok: true; domain: string } | { ok: false; reason: string } {
  const domain = process.env.SEED_KUBERNETES_DISCOVERY_CLUSTER_DOMAIN?.trim() || DEFAULT_CLUSTER_DOMAIN;
  const isDnsName = domain.length <= DNS_NAME_MAX_CHARS && domain.split(".").every((label) => DNS_LABEL.test(label));
  if (!isDnsName) return { ok: false, reason: INVALID_CLUSTER_DOMAIN };
  if (domain.split(".")[0] === SERVICES_LABEL) return { ok: false, reason: SVC_CLUSTER_DOMAIN };
  return { ok: true, domain };
}

/** The longest DNS label. */
const DNS_LABEL_MAX_CHARS = 63;

/**
 * A Service's fully qualified name with the trailing dot, `<service>.<namespace>.svc.<clusterDomain>.`: discovered
 * hosts are fully qualified names with a trailing dot, so the pod's DNS search path never applies. The resource name
 * the Service is named after must be a single label, and the host a DNS name: at most 253 characters without its
 * trailing dot, each label 1 to 63. A refusal names the field, never the value.
 */
function serviceHost(
  resourceName: string,
  service: string,
  namespace: string,
  clusterDomain: string,
): { ok: true; host: string } | { ok: false; reason: string } {
  if (resourceName.includes(".")) {
    return {
      ok: false,
      reason: "the resource's metadata.name is not a single DNS label, which the host's Service name needs",
    };
  }
  const name = `${service}.${namespace}.${SERVICES_LABEL}.${clusterDomain}`;
  if (name.length > DNS_NAME_MAX_CHARS) {
    return { ok: false, reason: "the host is not a DNS name: it is over 253 characters" };
  }
  if (!name.split(".").every((label) => label.length >= 1 && label.length <= DNS_LABEL_MAX_CHARS)) {
    return { ok: false, reason: "the host is not a DNS name: one of its labels is not 1 to 63 characters" };
  }
  return { ok: true, host: `${name}.` };
}

/** SHA-256 over `key`, in hex: the id's digest. */
function sha256Hex(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/**
 * The key a discovered database's id is computed from: `<namespace>/<name>`, or `<namespace>/<name>/<user>` for a row
 * per database user. No part can hold a `/` (the export's schema refuses one), so two rows share a key only when they
 * name one user of one resource: a key leaves out whatever else a user is declared with, such as a database it
 * authenticates against, so two users of one name in two databases share it, and the loader leaves both out.
 */
export function kubernetesIdKey(namespace: string, name: string, user?: string): string {
  return user === undefined ? `${namespace}/${name}` : `${namespace}/${name}/${user}`;
}

/**
 * The id Studio lists a discovered database under: `k8s-<slug>-<first 32 hex characters of sha256(key)>`, which fits
 * the seed id rule whatever the names' length. The cluster is not part of it, because one Studio serves one cluster.
 * `digest` is a seam for the test that makes two keys share an id.
 */
export function kubernetesConnectionId(slug: string, key: string, digest: (key: string) => string = sha256Hex): string {
  return `k8s-${slug}-${digest(key).slice(0, 32)}`;
}

/**
 * `<key> (<label>)`, the key being `<namespace>/<name>` or `<namespace>/<name>/<user>`, with the start of the key cut to
 * an ellipsis when the whole would be over the seed schema's 128 characters, so a resource with long names is listed,
 * not skipped: the end names the resource and its user, and the connection's group shows the namespace whole.
 * Kubernetes names and user names are ASCII, so no character is split.
 */
function connectionName(path: string, label: string): string {
  const suffix = ` (${label})`;
  const room = NAME_MAX_CHARS - suffix.length;
  return path.length <= room ? `${path}${suffix}` : `…${path.slice(path.length - room + 1)}${suffix}`;
}

/** What a problem's reason is built from: names only, never a value of the Secret. */
interface ProblemContext {
  readonly kind: ServedResourceKind;
  readonly resource: KubernetesDiscoveredResource;
  readonly reading: ResourceReading;
  readonly secret: string;
  readonly key: string | undefined;
  /** The listed resource of the row's namespace whose spec reserves the Secret's name, with its served kind's record. */
  readonly reservedBy: KubernetesDiscoveredDatabase["secret"]["reservedBy"];
}

/** The user a per-user problem names: the row's user, or the resource for a row per resource. */
function problemUser({ reading, resource }: ProblemContext): string {
  return reading.user ?? resource.metadata.name;
}

/**
 * Why the exporter left the Secret out as not belonging to the resource, by the tie the kind requires: the
 * ownerReference or the owner label for a kind that states one, any other resource's tie for a Secret the resource's
 * author supplied, else the ownerReference alone.
 */
function notOwned({ kind, resource, reading, secret }: ProblemContext): string {
  if (reading.supplied) {
    return `the credential Secret ${secret} is owned by or labelled for another resource, so the exporter did not export it`;
  }
  if (kind.secret.ownerLabel !== null) {
    return `the credential Secret ${secret} is neither owned by the ${kind.kind} nor labelled ${kind.secret.ownerLabel}=${resource.metadata.name}, so the exporter did not export it`;
  }
  return `the credential Secret ${secret} is not owned by the ${kind.kind} ${resource.metadata.name}, so the exporter did not export it`;
}

/**
 * Why the exporter computed no Secret name: the operator normalizes a computed name, which discovery does not compute,
 * so the sentence names the user field that names the Secret instead, by the last segment of its pointer, where the
 * kind states one.
 */
function unsupportedName(context: ProblemContext): string {
  const reason = `the connection string Secret name of user ${problemUser(context)} needs the operator's name normalization, which discovery does not compute`;
  const field = context.kind.users?.secretNameField ?? null;
  return field === null ? reason : `${reason}: set ${field.at.split("/").at(-1)} on the user`;
}

/**
 * The reason Studio gives for each problem the exporter records; each names a Secret, a Service, a key or a user. A
 * reserving resource's kind is the served record the export's parser resolved its slug to.
 */
const SECRET_PROBLEMS: Readonly<Record<KubernetesSecretProblem, (context: ProblemContext) => string>> = {
  not_found: ({ secret }) => `the credential Secret ${secret} does not exist`,
  forbidden: ({ secret }) => `the exporter may not read the credential Secret ${secret}`,
  not_owned: notOwned,
  invalid_value: ({ secret, key = "value" }) =>
    `the credential Secret ${secret} holds a ${key} that is over 1024 bytes or not UTF-8 text`,
  reserved_name: ({ resource, secret, reservedBy }) => {
    if (reservedBy === undefined) {
      return `the credential Secret ${secret} has a name reserved for an operator's key material or internal credentials, so the exporter did not request it`;
    }
    const by = reservedBy.kind;
    return `the credential Secret ${secret} is reserved by the ${by.kind} ${resource.metadata.namespace}/${reservedBy.name} (${by.label}), whose spec names it for key material or another credential, so the exporter did not request it`;
  },
  wrong_type: ({ kind, secret }) =>
    `the credential Secret ${secret} is not of type ${kind.secret.type}, so the exporter discarded it`,
  unexpected_key: ({ kind, secret }) =>
    `the credential Secret ${secret} holds a key outside the ${kind.label} contract, so the exporter discarded it whole`,
  missing_key: ({ secret, key = "key the contract requires" }) => `the credential Secret ${secret} has no ${key}`,
  no_database: (context) =>
    `the user ${problemUser(context)} lists no database, so its credential Secret has no dbname and the exporter did not request it`,
  other_namespace: (context) =>
    `the user ${problemUser(context)} keeps its connection string Secret in another namespace, which discovery does not read`,
  unsupported_name: unsupportedName,
  service_not_found: ({ reading }) =>
    `the Service ${reading.serviceName} does not exist, so the exporter did not read the credential Secret`,
  service_forbidden: ({ reading, resource }) =>
    `the exporter may not get the Service ${reading.serviceName}: grant its ServiceAccount get on services in ${resource.metadata.namespace}`,
  service_external_name: ({ reading }) =>
    `the Service ${reading.serviceName} is of type ExternalName, which can send the connection outside the namespace, so the exporter did not read the credential Secret`,
  service_not_controlled: ({ kind, reading, resource }) =>
    `the Service ${reading.serviceName} has no selector and is not controlled by the ${kind.kind} ${resource.metadata.name}, so the exporter did not read the credential Secret`,
  service_invalid_name: ({ reading }) =>
    `${reading.serviceName} cannot be a Service name (a DNS-1035 label of at most 63 characters), so no such Service exists`,
};

export type KubernetesMappingResult =
  | { ok: true; key: string; connection: SeedFileConnection; secret: KubernetesSecretRef }
  | { ok: false; key: string; reason: string };

/**
 * The seed connection an exported database becomes, with its id key and the Secret its credentials came from, or why
 * it is skipped. `digest` is the id's seam (kubernetesConnectionId).
 */
export function mapKubernetesDatabase(
  entry: KubernetesDiscoveredDatabase,
  digest: (key: string) => string = sha256Hex,
): KubernetesMappingResult {
  const { resource } = entry;
  const { namespace, name } = resource.metadata;
  const served = servedResourceKinds();
  const kind = served.kinds.get(entry.kind);
  if (kind === undefined) {
    // The export's parser keeps only the names of an entry of a kind no one serves, so the key has no user.
    const key = kubernetesIdKey(namespace, name);
    const unused = served.unused.get(entry.kind);
    if (unused !== undefined) return { ok: false, key, reason: notInUseTypeSentence(unused.engine) };
    const engines = served.contested.get(entry.kind);
    return {
      ok: false,
      key,
      reason:
        engines === undefined
          ? `no admitted provider package declares the resource kind ${entry.kind}`
          : `the resource kind ${entry.kind} is declared by more than one engine: ${engines.join(", ")}`,
    };
  }
  const reading = readPrunedResource(kind, resource);
  const key = kubernetesIdKey(namespace, name, reading.user ?? undefined);
  const refuse = (reason: string): KubernetesMappingResult => ({ ok: false, key, reason });
  // A cluster domain that is not a DNS name refuses every database, so no host is ever built from it.
  const clusterDomain = kubernetesClusterDomain();
  if (!clusterDomain.ok) return refuse(clusterDomain.reason);
  const secretName = entry.secret.name;
  // The schema leaves the name out exactly when the exporter could not compute it.
  if (secretName === undefined) {
    return refuse(unsupportedName({ kind, resource, reading, secret: "", key: undefined, reservedBy: undefined }));
  }
  // An exporter of another version could read another Secret than the kind names; the review must ask about the one
  // whose values the connection carries, so such an entry is not listed.
  if (secretName !== reading.secretName) {
    return refuse(
      `the export names the credential Secret ${secretName}, where the contract names ${reading.secretName}`,
    );
  }
  if (entry.secret.data === undefined) {
    const problem = entry.secret.problem as KubernetesSecretProblem;
    const { key: secretKey, reservedBy } = entry.secret;
    return refuse(
      SECRET_PROBLEMS[problem]({ kind, resource, reading, secret: secretName, key: secretKey, reservedBy }),
    );
  }
  const data = Object.fromEntries(
    Object.entries(entry.secret.data).filter((pair): pair is [string, string] => pair[1] !== undefined),
  );
  const answer = readResourceConnection(kind, resource, reading, data, clusterDomain.domain);
  if (!answer.ok) return refuse(answer.reason);
  const service = answer.member === null ? reading.serviceName : `${answer.member}.${reading.serviceName}`;
  const host = serviceHost(name, service, namespace, clusterDomain.domain);
  if (!host.ok) return refuse(host.reason);

  const result = LiteralSeedEntrySchema.safeParse({
    ...answer.fields,
    id: kubernetesConnectionId(kind.slug, key, digest),
    name: connectionName(key, kind.label),
    type: kind.engine,
    host: host.host,
    port: answer.port,
    group: namespace,
    ssl: { ...reading.ssl },
    managed: true,
    roles: ["admin"],
  });
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join(".")} (${issue.code})`).join(", ");
    return refuse(`the connection is not valid: ${issues}`);
  }
  if (!isSeedConnection(result.data)) return refuse(`no admitted provider package serves the ${kind.engine} engine`);
  return { ok: true, key, connection: result.data, secret: { namespace, name: secretName } };
}
