/**
 * The Kubernetes discovery export: the document docker/discover-kubernetes.mjs writes into its export Secret, under
 * the key `export.json`, and the parser Studio reads the projected file with (docs/SEED_CONNECTIONS.md, "Platform
 * discovery (Kubernetes)").
 *
 * The file is untrusted input. It is checked for size before it is parsed, refused whole when it does not match the
 * schema, and a refusal names a field path and an issue code, never the file's text: the Secret values are database
 * passwords. The schema keeps only the declared keys (zod strips the rest), so nothing in the file can set a
 * connection's roles, managed flag, MCP opt-in or TLS mode; those are forced in code
 * (kubernetes-discovery-contract.ts).
 *
 * Each database entry carries the fields of its resource its kind keeps, pruned by the exporter, and either its kind's
 * kept keys of its credential Secret or the reason none could be kept. Each kind is one a bundled provider package
 * declares (src/lib/seed/resource-discovery-kinds.ts), and its schema is built from that declaration by one rule
 * (`kindSchema`), so a row keeps only its own kind's fields and keys. The names are checked as Kubernetes names here,
 * because the connection's host is built from them, and the user names by their kind's class, because they enter the
 * connection's id key. A database whose kind no served bundled package declares keeps its kind, its names and its
 * Secret's name alone, so no Secret value of a kind Studio cannot map stays in memory; its mapping refuses it. Version 2
 * is the only one read: a version 1 export was written by an exporter that checked no Service and no Secret type, owner
 * or key set.
 */
import type { ResourceField } from "@libredb/provider-sdk/manifest";
import { z } from "zod";
import {
  type PrunedResource,
  type ServedResourceField,
  type ServedResourceKind,
  type ServedResourceKinds,
  servedResourceKinds,
} from "./resource-discovery-kinds";

/** Studio's cap on the file: the Secret it is projected from holds at most 1 MiB. */
export const KUBERNETES_DISCOVERY_FILE_MAX_BYTES = 1024 * 1024;

/** The export format this Studio reads, and the only one: the exporter writes the same number. */
export const KUBERNETES_DISCOVERY_EXPORT_VERSION = 2;

/** Why the exporter kept no value of a row's credential Secret; each is explained in kubernetes-discovery-contract.ts. */
export const KUBERNETES_DISCOVERY_PROBLEMS = [
  "not_found",
  "forbidden",
  "not_owned",
  "invalid_value",
  "reserved_name",
  "wrong_type",
  "unexpected_key",
  "missing_key",
  "no_database",
  "other_namespace",
  "unsupported_name",
  "service_not_found",
  "service_forbidden",
  "service_external_name",
  "service_not_controlled",
  "service_invalid_name",
] as const;

export type KubernetesSecretProblem = (typeof KUBERNETES_DISCOVERY_PROBLEMS)[number];

const ISO_TIME = z.iso.datetime();
const MESSAGE = z.string().max(512);
/** A namespace name: an RFC 1123 label. */
const NAMESPACE_NAME = z.string().regex(/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/);
/** An object name: an RFC 1123 subdomain of at most 253 characters. */
const OBJECT_NAME = z
  .string()
  .max(253)
  .regex(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/);
/** A value the exporter kept: at most 1024 bytes, so at most 1024 UTF-16 units. */
const SECRET_VALUE = z.string().max(1024);
/** A database user name of the `userName` class: no slash, so no two (namespace, name, user) triples share an id key. */
const USER_NAME = z.string().regex(/^[A-Za-z0-9_.@+-]{1,63}$/);
/** A value of the `word63` class, such as a database name. */
const WORD63 = z.string().regex(/^[A-Za-z0-9_-]{1,63}$/);
/** A value of the `text63` class. */
const TEXT63 = z.string().min(1).max(63);
/** A Service name: an RFC 1035 label. */
const SERVICE_NAME = z.string().regex(/^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$/);
/** The items of a list field the exporter keeps, the first ones of the resource's or the user's list. */
const LIST_ITEMS_MAX = 64;
const METADATA = z.object({ namespace: NAMESPACE_NAME, name: OBJECT_NAME });
/**
 * A kind's slug, as the SDK's manifest schema states one (`resourceKind.slug`). A database whose kind is no slug is
 * refused with the file; one whose slug no served kind holds is read by `UNSERVED_DATABASE`.
 */
const KIND_SLUG = z.string().regex(/^[a-z][a-z0-9]{1,15}$/);

const ExportStatusSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    code: z.enum(["api_unreachable", "credentials_unavailable", "unauthorized", "api_error", "limit_exceeded"]),
    httpStatus: z.number().int().optional(),
    message: MESSAGE,
  }),
]);

const NamespaceStatusSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    code: z.enum(["forbidden", "crd_missing", "limit_exceeded"]),
    httpStatus: z.number().int().optional(),
    message: MESSAGE,
  }),
]);

/** The schema of a value of each field class a kind declares. */
const FIELD_CLASS: Readonly<Record<ResourceField["as"], z.ZodType>> = {
  reference: OBJECT_NAME,
  objectName: OBJECT_NAME,
  serviceName: SERVICE_NAME,
  text63: TEXT63,
  word63: WORD63,
  boolean: z.boolean(),
};

/** The schema of a user's name of each user name class: `label` an RFC 1123 label, `userName` USER_NAME. */
const USER_NAME_CLASS: Readonly<Record<"label" | "userName", z.ZodType>> = {
  label: NAMESPACE_NAME,
  userName: USER_NAME,
};

/**
 * One object of a kind's schema while it is built: its members by name, each a value's schema or an object of its own,
 * and whether it must be present in its parent.
 */
interface SchemaNode {
  readonly members: Map<string, SchemaNode | z.ZodType>;
  required: boolean;
}

/**
 * The node at the pointer `pointer` (`/a/b`, or the empty pointer for `root` itself) under `root`, every object on the
 * way made optional where it is new; the node itself is made required where `required`.
 *
 * @throws {TypeError} Where a value another path of the kind reads stands on the way.
 */
function nodeAt(root: SchemaNode, pointer: string, required: boolean, slug: string): SchemaNode {
  let node = root;
  for (const segment of pointer.split("/").slice(1)) {
    let next = node.members.get(segment);
    if (next === undefined) {
      next = { members: new Map(), required: false };
      node.members.set(segment, next);
    }
    if (next instanceof z.ZodType) {
      throw new TypeError(`the resource kind ${slug} reads ${pointer} under a value one of its fields reads`);
    }
    node = next;
  }
  if (required) node.required = true;
  return node;
}

/**
 * Places the value schema `value` at the pointer `pointer` under `root`, the last segment a member of its parent node.
 *
 * @throws {TypeError} Where two of the kind's paths read one member, or a member and an object under it: admission
 * refuses no such pair, so the kind's declaration names the paths at fault.
 */
function placeValue(root: SchemaNode, pointer: string, value: z.ZodType, slug: string): void {
  const segments = pointer.split("/").slice(1);
  const last = segments.pop() as string;
  const parent = nodeAt(root, segments.length === 0 ? "" : `/${segments.join("/")}`, false, slug);
  if (parent.members.has(last)) {
    throw new TypeError(`the resource kind ${slug} reads ${pointer} twice, or as a value and as an object`);
  }
  parent.members.set(last, value);
}

/** The zod object of `node`: each member as its node's object or its value schema, optional unless it is required. */
function objectOf(node: SchemaNode): z.ZodObject {
  const shape: Record<string, z.ZodType> = {};
  for (const [name, member] of node.members) {
    if (member instanceof z.ZodType) shape[name] = member;
    else shape[name] = member.required ? objectOf(member) : objectOf(member).optional();
  }
  return z.object(shape);
}

/**
 * The schema of the value of `field`, a field of one value or a list field: a list of at most LIST_ITEMS_MAX objects
 * that each hold the value of the field's class at its `each` pointer.
 */
function fieldValue(field: ServedResourceField, slug: string): z.ZodType {
  const value = FIELD_CLASS[field.as];
  if (field.each === null) return value;
  const item: SchemaNode = { members: new Map(), required: true };
  placeValue(item, field.each, value, slug);
  return z.array(requiredObjectOf(item)).max(LIST_ITEMS_MAX);
}

/** The zod object of `node` with every object on the way to each of its values required, as a list item's member is. */
function requiredObjectOf(node: SchemaNode): z.ZodObject {
  const shape: Record<string, z.ZodType> = {};
  for (const [name, member] of node.members)
    shape[name] = member instanceof z.ZodType ? member : requiredObjectOf(member);
  return z.object(shape);
}

/**
 * A row's credential Secret: its kept keys, or the problem that stopped the exporter keeping them, never both. The name
 * is absent exactly when the exporter could not compute it (unsupported_name). `reservedBy`, the listed resource of the
 * row's namespace whose spec reserves the name, comes with reserved_name alone. A missing key is one a served kind keeps,
 * and the reserving resource is of a served kind or of one whose engine is not in use, since the exporter reads the
 * declarations of every bundled package whatever this server uses; the row carries that kind's names, so its reason is
 * read with no second lookup.
 */
function secretSchema(kept: readonly string[], served: ServedResourceKinds) {
  const keys = [...new Set([...served.kinds.values()].flatMap((kind) => kind.secret.kept))];
  const named: (readonly [string, Pick<ServedResourceKind, "kind" | "label">])[] = [...served.kinds, ...served.unused];
  return z
    .object({
      name: OBJECT_NAME.optional(),
      data: z.object(Object.fromEntries(kept.map((key) => [key, SECRET_VALUE.optional()]))).optional(),
      problem: z.enum(KUBERNETES_DISCOVERY_PROBLEMS).optional(),
      key: z.enum(keys as [string, ...string[]]).optional(),
      reservedBy: z
        .object({
          kind: z
            .enum(named.map(([slug]) => slug) as [string, ...string[]])
            .pipe(z.union(named.map(([slug, kind]) => z.literal(slug).transform(() => kind)))),
          name: OBJECT_NAME,
        })
        .optional(),
    })
    .refine((secret) => (secret.data === undefined) !== (secret.problem === undefined))
    .refine((secret) => (secret.name === undefined) === (secret.problem === "unsupported_name"))
    .refine((secret) => secret.reservedBy === undefined || secret.problem === "reserved_name");
}

/**
 * The schema of a database of the served kind `kind`, built from its declaration by one rule: `metadata` the resource's
 * names; `spec` required for a kind that gives one row per user and has no default user, else optional, since a kind
 * with a default user reads no field of the resource (the manifest validator's `resource-default-user-beside-fields`),
 * so its row named after a resource without users keeps no spec; each field at
 * its own path, of its class, optional with every object on the way to it; for a kind with users, the list at
 * `users.at` of exactly one user, required with every object on the way to it within `spec`, the user holding its
 * name of the kind's user name class and its fields at their own paths, a list field required and any other optional;
 * and the Secret by `secretSchema` over the kind's kept keys. zod keeps only the members the schema names, so the
 * resource keeps only its kind's fields.
 */
function kindSchema(kind: ServedResourceKind, served: ServedResourceKinds) {
  const resource: SchemaNode = { members: new Map([["metadata", METADATA]]), required: true };
  if (kind.users !== null) {
    const user: SchemaNode = { members: new Map([["name", USER_NAME_CLASS[kind.users.name]]]), required: true };
    for (const field of kind.users.fields) {
      const value = fieldValue(field, kind.slug);
      placeValue(user, field.at, field.each === null ? value.optional() : value, kind.slug);
    }
    placeValue(resource, kind.users.at, z.array(objectOf(user)).length(1), kind.slug);
    const listParent = kind.users.at.split("/").slice(1, -1);
    // Every object from spec down to the user list is required in its parent; spec itself only without a default user.
    for (let depth = 2; depth <= listParent.length; depth += 1) {
      nodeAt(resource, `/${listParent.slice(0, depth).join("/")}`, true, kind.slug);
    }
    if (!kind.users.defaultUser) nodeAt(resource, "/spec", true, kind.slug);
  }
  for (const field of kind.fields) placeValue(resource, field.at, fieldValue(field, kind.slug).optional(), kind.slug);
  return z.object({
    kind: z.literal(kind.slug),
    resource: objectOf(resource),
    secret: secretSchema(kind.secret.kept, served),
  });
}

/** A database whose kind no served bundled package declares: its kind, its resource's names and its Secret's name. */
const UNSERVED_DATABASE = z.object({
  kind: KIND_SLUG,
  resource: z.object({ metadata: METADATA }),
  secret: z.object({ name: OBJECT_NAME.optional() }),
});

/** A database entry of the export: its kind's slug, its pruned resource and its credential Secret's entry. */
export interface KubernetesDiscoveredDatabase {
  kind: string;
  resource: PrunedResource;
  secret: {
    name?: string;
    data?: Record<string, string | undefined>;
    problem?: KubernetesSecretProblem;
    key?: string;
    /** The listed resource that reserves the Secret's name: its kind's names and its own. */
    reservedBy?: { kind: Pick<ServedResourceKind, "kind" | "label">; name: string };
  };
}

export type KubernetesDiscoveredResource = PrunedResource;

/**
 * The schema of the export file under the served kinds `served`: the envelope, then each database by the schema of its
 * kind (`kindSchema`), or by UNSERVED_DATABASE where no served kind holds its slug. An issue of a database's own schema
 * is reported at its path under the database, as one schema's would be.
 */
function exportSchema(served: ServedResourceKinds) {
  const schemas = new Map([...served.kinds].map(([slug, kind]) => [slug, kindSchema(kind, served)]));
  const database = z
    .object({ kind: KIND_SLUG })
    .loose()
    .transform((entry, ctx): KubernetesDiscoveredDatabase => {
      const result = (schemas.get(entry.kind) ?? UNSERVED_DATABASE).safeParse(entry);
      if (result.success) return result.data as KubernetesDiscoveredDatabase;
      for (const issue of result.error.issues) ctx.addIssue(issue as Parameters<typeof ctx.addIssue>[0]);
      return z.NEVER;
    });
  return (
    z
      .object({
        version: z.literal(KUBERNETES_DISCOVERY_EXPORT_VERSION),
        platform: z.literal("kubernetes"),
        generatedAt: ISO_TIME.nullable(),
        checkedAt: ISO_TIME,
        status: ExportStatusSchema,
        // The counts are checked before any element is validated, so an oversized list costs one issue, not one per element.
        namespaces: z
          .array(z.unknown())
          .max(256)
          .pipe(z.array(z.object({ name: NAMESPACE_NAME, status: NamespaceStatusSchema }))),
        databases: z.array(z.unknown()).max(500).pipe(z.array(database)),
      })
      // Before its first successful scan the exporter has no namespaces or databases to report, and no success.
      .superRefine((file, ctx) => {
        if (file.generatedAt !== null) return;
        for (const field of ["namespaces", "databases"] as const) {
          if (file[field].length === 0) continue;
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `${field} must be empty before the first successful scan`,
            path: [field],
          });
        }
        if (file.status.ok) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "status must be an error before the first successful scan",
            path: ["status"],
          });
        }
      })
  );
}

export type KubernetesDiscoveryExport = z.infer<ReturnType<typeof exportSchema>>;

/** The export's schema of each set of served kinds, built on the first parse under it. */
const SCHEMAS = new WeakMap<ServedResourceKinds, ReturnType<typeof exportSchema>>();

/** The schema has no record, so an issue's path holds only its own keys and indices, never text the file chose. */
function describeIssues(issues: z.ZodError["issues"]): string {
  const [first] = issues;
  const path = first.path.length > 0 ? first.path.map(String).join(".") : "the top level";
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : "";
  return `${path} (${first.code})${more}`;
}

export function parseKubernetesDiscoveryExport(
  raw: string,
): { ok: true; value: KubernetesDiscoveryExport } | { ok: false; reason: string } {
  const bytes = Buffer.byteLength(raw, "utf8");
  if (bytes > KUBERNETES_DISCOVERY_FILE_MAX_BYTES) {
    return {
      ok: false,
      reason: `the file is ${bytes} bytes, over the ${KUBERNETES_DISCOVERY_FILE_MAX_BYTES}-byte limit`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: "the file is not valid JSON" };
  }
  const served = servedResourceKinds();
  let schema = SCHEMAS.get(served);
  if (schema === undefined) {
    schema = exportSchema(served);
    SCHEMAS.set(served, schema);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    return { ok: false, reason: `the file does not match the export schema at ${describeIssues(result.error.issues)}` };
  }
  return { ok: true, value: result.data };
}
