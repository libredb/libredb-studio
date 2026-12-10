/**
 * The odd-value corpus of Kubernetes discovery: planted resources of a declared resource kind, built from the kind's
 * declaration, so every path the declaration reads is planted with every odd value, and Secret shapes for the ownership
 * rule. It is a generator, never a held list: a kind that reads a new path is planted there without a change here.
 *
 * `oddResources(kind)` answers, for each resource metadata form, the resource with no spec, with an empty spec and with
 * a valid spec (`validSpec`), and then the valid spec with one path changed: each path the kind reads at the resource
 * level (each field's `at`, each reserve path, the list before a reserve path's `/*` and the member after it) set to
 * each of ODD_VALUES or left out, each list field's list in each of LIST_FORMS, and, for a kind with users, the user
 * list in each of LIST_FORMS and each path the kind reads in a user (its name, each user field's `at` and list member,
 * `secretNamespaceAt`, `databasesAt`) changed the same way in one user, once in a user that names its own Secret and
 * once in a user that names only itself. `oddSecrets` answers the Secret shapes the ownership rule reads.
 *
 * The values are lower-case words, a few planted forms that break one rule each, and texts of 63, 64 and 254 characters,
 * around the bounds of a label and an object name; no Secret value is planted.
 */
import type { ResourceField, ResourceKind } from "@libredb/provider-sdk/manifest";

/** Every odd value a planted path takes; `undefined` stands for the path left out. */
const ODD_VALUES: readonly unknown[] = Object.freeze([
  undefined,
  null,
  "",
  "orders",
  "Orders_x",
  "orders.example",
  42,
  true,
  false,
  {},
  [],
  "a".repeat(63),
  "a".repeat(64),
  "a".repeat(254),
]);

/** The forms a list takes besides its valid ones: left out, null, empty, a text, an object, a number. */
const NOT_A_LIST: readonly unknown[] = [undefined, null, [], "orders", {}, 42];

/** The resource metadata forms, each crossed with every planted spec. */
const METADATA_FORMS: readonly unknown[] = [
  { namespace: "team-a", name: "orders", uid: "uid-orders" },
  { namespace: "team-a", name: "Orders_x", uid: "uid-orders" },
  { name: "orders", uid: "uid-orders" },
  { namespace: "team-a", name: "orders.example", uid: "uid-orders" },
  undefined,
  { namespace: "team-a", name: "orders", uid: 42 },
  { namespace: "team-a", name: "a".repeat(250), uid: "uid-orders" },
];

/** The roles of a long list: more than the 64 items a list field keeps. */
const LONG_LIST_ITEMS = 70;

/** A copy of `value` whose member at the pointer `pointer` is `planted`, or left out where `planted` is undefined. */
function planted<T>(value: T, pointer: string, plantedValue: unknown): T {
  const copy = structuredClone(value) as Record<string, unknown>;
  const segments = pointer.split("/").slice(1);
  let current: Record<string, unknown> = copy;
  for (const segment of segments.slice(0, -1)) {
    const next = current[segment];
    if (next === null || typeof next !== "object" || Array.isArray(next)) current[segment] = {};
    current = current[segment] as Record<string, unknown>;
  }
  const last = segments[segments.length - 1] as string;
  if (plantedValue === undefined) delete current[last];
  else current[last] = structuredClone(plantedValue);
  return copy as T;
}

/** A valid value of a field's class, with a distinct word per field so planted names never collide by chance. */
function validValue(field: ResourceField): unknown {
  switch (field.as) {
    case "boolean":
      return true;
    case "serviceName":
      return `${field.id.toLowerCase()}-svc`;
    default:
      return `${field.id.toLowerCase()}-orders`;
  }
}

/** A valid value of a field: a list of one valid member for a list field. */
function validFieldValue(field: ResourceField): unknown {
  if (field.each === undefined) return validValue(field);
  return [planted({}, field.each, validValue(field))];
}

/** Every list form a list field takes: not a list, odd items, a long list and one odd member per item. */
function listForms(field: ResourceField): unknown[] {
  const each = field.each as string;
  const item = planted({}, each, validValue(field));
  return [
    ...NOT_A_LIST,
    [null],
    ["orders"],
    [null, item],
    Array.from({ length: LONG_LIST_ITEMS }, () => item),
    ...ODD_VALUES.map((value) => [planted({}, each, value), item]),
    [item, ...Array.from({ length: LONG_LIST_ITEMS }, () => planted({}, each, "Orders_x"))],
  ];
}

/** Every value a path reads in a planted resource: each odd value, and each list form for a list field. */
function valuesOf(field: ResourceField): unknown[] {
  return field.each === undefined ? [...ODD_VALUES] : listForms(field);
}

/** A user stating every path the kind reads in a user, with valid values. */
function fullUser(kind: ResourceKind, name: string): Record<string, unknown> {
  const users = kind.users;
  let user: Record<string, unknown> = { name };
  for (const field of users?.fields ?? []) user = planted(user, field.at, validFieldValue(field));
  if (users?.secretNamespaceAt !== undefined) user = planted(user, users.secretNamespaceAt, "team-a");
  if (users?.databasesAt !== undefined) user = planted(user, users.databasesAt, ["orders"]);
  return user;
}

/** A user stating its name and its databases only, so its Secret name comes from the kind's template. */
function bareUser(kind: ResourceKind, name: string): Record<string, unknown> {
  const databasesAt = kind.users?.databasesAt;
  return databasesAt === undefined ? { name } : planted({ name }, databasesAt, ["orders"]);
}

/** The spec of a valid resource: every resource-level field, every reserve path and, with users, two valid users. */
function validSpec(kind: ResourceKind): Record<string, unknown> {
  let resource: Record<string, unknown> = {};
  for (const field of kind.fields ?? []) resource = planted(resource, field.at, validFieldValue(field));
  for (const path of kind.reserves ?? []) {
    const [before, after] = path.split("/*");
    resource =
      after === undefined
        ? planted(resource, path, "reserved-orders")
        : planted(resource, before as string, [planted({}, after, "reserved-role")]);
  }
  if (kind.users !== undefined) {
    resource = planted(resource, kind.users.at, [fullUser(kind, "alice"), bareUser(kind, "bob")]);
  }
  return (resource.spec ?? {}) as Record<string, unknown>;
}

/** Every planted spec of `kind`: the valid one with one path changed at a time. */
function plantedSpecs(kind: ResourceKind): unknown[] {
  const valid = { spec: validSpec(kind) };
  const specs: unknown[] = [undefined, {}, valid.spec];
  const vary = (pointer: string, values: readonly unknown[]) => {
    for (const value of values) specs.push(planted(valid, pointer, value).spec);
  };
  for (const field of kind.fields ?? []) vary(field.at, valuesOf(field));
  for (const path of kind.reserves ?? []) {
    const [before, after] = path.split("/*");
    if (after === undefined) {
      vary(path, ODD_VALUES);
      continue;
    }
    vary(before as string, [...NOT_A_LIST, [null], ["orders"]]);
    vary(
      before as string,
      ODD_VALUES.map((value) => [planted({}, after, value), planted({}, after, "reserved-role")]),
    );
  }
  const users = kind.users;
  if (users === undefined) return specs;
  const valid1 = fullUser(kind, "alice");
  const valid2 = bareUser(kind, "bob");
  vary(users.at, [...NOT_A_LIST, [null, valid1], ["orders", valid1], [valid1, valid1]]);
  const userPaths: [string, unknown[]][] = [["/name", [...ODD_VALUES]]];
  for (const field of users.fields ?? []) userPaths.push([field.at, valuesOf(field)]);
  if (users.secretNamespaceAt !== undefined) userPaths.push([users.secretNamespaceAt, [...ODD_VALUES, "team-b"]]);
  if (users.databasesAt !== undefined) {
    userPaths.push([users.databasesAt, [...NOT_A_LIST, [null], ["orders", "metrics"], ...ODD_VALUES]]);
  }
  for (const [pointer, values] of userPaths) {
    for (const value of values) {
      vary(users.at, [
        [planted(valid1, pointer, value), valid2],
        [valid1, planted(valid2, pointer, value)],
      ]);
    }
  }
  return specs;
}

/** Every planted resource of `kind`: each metadata form crossed with each planted spec. */
export function oddResources(kind: ResourceKind): unknown[] {
  const resources: unknown[] = [];
  for (const metadata of METADATA_FORMS) {
    for (const spec of plantedSpecs(kind)) {
      const resource: Record<string, unknown> = {};
      if (metadata !== undefined) resource.metadata = metadata;
      if (spec !== undefined) resource.spec = spec;
      resources.push(resource);
    }
  }
  return resources;
}

/**
 * The Secret shapes the ownership rule reads, for a resource named `name` whose uid is `uid`: no metadata, empty
 * metadata, an ownerReference to the uid and to another, references that are no list, each of `ownerLabels` with the
 * resource's name, another name and a number, empty references with empty labels, and a label beside another owner.
 */
export function oddSecrets(uid: unknown, name: string, ownerLabels: readonly string[]): unknown[] {
  return [
    {},
    { metadata: {} },
    { metadata: { ownerReferences: [{ uid }] } },
    { metadata: { ownerReferences: [{ uid: "uid-other" }] } },
    { metadata: { ownerReferences: "uid-other" } },
    ...ownerLabels.flatMap((label) => [
      { metadata: { labels: { [label]: name } } },
      { metadata: { labels: { [label]: "other" } } },
      { metadata: { labels: { [label]: 42 } } },
      { metadata: { ownerReferences: [{ uid: "uid-other" }], labels: { [label]: name } } },
    ]),
    { metadata: { ownerReferences: [], labels: {} } },
  ];
}
