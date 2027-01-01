/**
 * The resource kinds Studio's server serves for platform discovery, and how it reads a resource the discovery export
 * lists under one of them (docs/SEED_CONNECTIONS.md, "Platform discovery (Kubernetes)").
 *
 * Studio names no engine and no operator here. Each provider package states, in its manifest's resource discovery
 * (`resourceDiscovery` on an engine), the resource kinds its engine's databases are found as: the API resource listed,
 * the Service a row dials, the credential Secret it is read from, the resource's and its users' fields the export
 * keeps, and the function of its own that builds a row's connection fields. The exporter (docker/discover-kubernetes.mjs)
 * builds its rows from the same declarations of the packages Studio's image bundles, and
 * tests/unit/seed/resource-discovery-two-readers.test.ts holds the two readers to one reading.
 *
 * `servedResourceKinds` composes the kinds of every served engine whose package Studio's own distribution ships
 * (`ServingPackage.bundled`), each member a manifest may leave out at its absent reading (`absentReading`), once per
 * installed catalog. A package of the operator's providers directory serves no kind: the exporter never reads it, so
 * a kind it declares could neither be listed nor take over a bundled kind's Secrets. A slug, or a group and plural
 * pair, two engines declare is served by neither, and is reported with both engines, as an image two engines claim is
 * (src/lib/seed/discovery-fingerprint.ts).
 *
 * `readPrunedResource` reads an exported resource by its kind's declaration, by the rules the exporter wrote it by: the
 * row's user, the kept values, whether the Secret is the one the resource's author supplied, the Secret's and the
 * Service's names and the TLS mode. It does not check a value's class again: the export's parser holds each kept value
 * to its field's class before any reading. `readResourceConnection` hands the row to the engine's function
 * (`readPackageResourceConnection`) and answers the fields it built, the port and the pod it dials, or the reason the
 * row is skipped, which names a Secret, a key, a user or a Service, never a value: the values are database passwords.
 * The host is built by the caller under the Service the exporter checked.
 */
import { absentReading } from "@libredb/provider-sdk/absent-readings";
import type { ResourceField, ResourceKind, ResourceRefusal } from "@libredb/provider-sdk/manifest";
import { admitted } from "@/lib/db/admitted";
import { composeFormEntry } from "@/lib/db/connection-compose";
import { type EngineRecord, notInUseEngines, servedEngines, type UnusedEngine } from "@/lib/db/server-catalog";
import { readPackageResourceConnection } from "@/lib/provider-host/package-functions";

/** A field of a served kind, every member the manifest may leave out at its absent reading. */
export interface ServedResourceField {
  readonly id: string;
  readonly at: string;
  readonly as: ResourceField["as"];
  /** The pointer in each item of a list field to the member its class holds for; null for a field of one value. */
  readonly each: string | null;
  /** The text a name template and the function read where a user states none; null where nothing is read instead. */
  readonly absent: string | null;
}

/** How a served kind that gives one row per database user reads its users. */
export interface ServedResourceUsers {
  readonly at: string;
  readonly name: "label" | "userName";
  /** Whether a resource whose user list is absent, null or empty has one user named after the resource. */
  readonly defaultUser: boolean;
  readonly fields: readonly ServedResourceField[];
  /** The user field that names the Secret instead of the template, or null. */
  readonly secretNameField: ServedResourceField | null;
  readonly secretNamespaceAt: string | null;
  readonly databasesAt: string | null;
}

/** The credential Secret of a served kind. */
export interface ServedResourceSecret {
  readonly type: string;
  readonly name: string;
  readonly kept: readonly string[];
  readonly others: readonly string[];
  readonly ownerLabel: string | null;
  readonly nameNormalized: boolean;
  /** The Secret the resource's author may name: the field naming it and the only keys it must hold; or null. */
  readonly supplied: { readonly field: ServedResourceField; readonly required: readonly string[] } | null;
}

/** A resource kind Studio serves: its declaration composed, with the engine that declares it and that engine's facts. */
export interface ServedResourceKind {
  /** The id of the engine whose package declares the kind. */
  readonly engine: string;
  /** The served record of that engine, whose package's function reads the kind's connections. */
  readonly record: EngineRecord;
  readonly slug: string;
  readonly label: string;
  readonly group: string;
  readonly version: string;
  readonly kind: string;
  readonly plural: string;
  readonly service: { readonly name: string; readonly nameField: ServedResourceField | null };
  readonly secret: ServedResourceSecret;
  readonly fields: readonly ServedResourceField[];
  readonly users: ServedResourceUsers | null;
  /** The boolean field whose true value alone requires TLS, or null where TLS is always required. */
  readonly tlsField: ServedResourceField | null;
  readonly reserves: readonly string[];
  readonly reservedSuffixes: readonly string[];
  readonly reservedNames: readonly string[];
  /** The refusals the engine's function may answer, its `resourceDiscovery.refusals`. */
  readonly refusals: readonly ResourceRefusal[];
  /** The engine's default port, `connection.defaults.port`, where the function answers none. */
  readonly defaultPort: number;
}

/** A kind of an engine that is on this server and not in use: what a skipped row is told by, and nothing it is read by. */
export interface UnusedResourceKind {
  readonly kind: string;
  readonly label: string;
  /** The engine's display name. */
  readonly engine: string;
}

/**
 * The kinds Studio serves, by slug in code-unit order; each slug it serves none under because two engines declare
 * it, or declare its group and plural pair, with those engines' ids in catalog order; and the kinds of the engines not
 * in use, by slug in catalog order, without a slug of either.
 */
export interface ServedResourceKinds {
  readonly kinds: ReadonlyMap<string, ServedResourceKind>;
  readonly contested: ReadonlyMap<string, readonly string[]>;
  readonly unused: ReadonlyMap<string, UnusedResourceKind>;
}

/** The label every Service's name carries after its namespace, `<service>.<namespace>.svc`. */
const SERVICES_LABEL = "svc";

/** The served field of `fields` named `id`, read by `member` of kind `slug`. */
function fieldNamed(fields: readonly ServedResourceField[], id: string, engine: string, slug: string, member: string) {
  return admitted(
    fields.find((candidate) => candidate.id === id),
    "resource-field-reference-unknown",
    `The ${engine} engine's kind ${slug}'s reference to the field ${id} in ${member}`,
  );
}

/** The fields of `fields` composed at their absent readings. */
function composeFields(fields: readonly ResourceField[], member: "fields" | "users.fields"): ServedResourceField[] {
  return fields.map((field) =>
    Object.freeze({
      id: field.id,
      at: field.at,
      as: field.as,
      each: field.each ?? absentReading(`engines[].resourceDiscovery.kinds[].${member}[].each`),
      absent: field.absent ?? absentReading(`engines[].resourceDiscovery.kinds[].${member}[].absent`),
    }),
  );
}

/**
 * The kind `kind` the engine of the served record `record` declares, every member the manifest may leave out at its
 * absent reading.
 *
 * @throws {Error} A host defect admission refuses: a field reference names no field (`resource-field-reference-unknown`),
 * or the engine states no default port (`resource-discovery-without-default-port`).
 */
function composeKind(
  record: EngineRecord,
  kind: ResourceKind,
  refusals: readonly ResourceRefusal[],
  defaultPort: number | null,
): ServedResourceKind {
  const engine = record.id;
  const port = admitted(
    defaultPort,
    "resource-discovery-without-default-port",
    `The ${engine} engine's resource discovery`,
  );
  const named = (fields: readonly ServedResourceField[], id: string, member: string) =>
    fieldNamed(fields, id, engine, kind.slug, member);
  const fields = composeFields(kind.fields ?? absentReading("engines[].resourceDiscovery.kinds[].fields"), "fields");
  const declaredUsers = kind.users ?? absentReading("engines[].resourceDiscovery.kinds[].users");
  let users: ServedResourceUsers | null = null;
  if (declaredUsers !== null) {
    const userFields = composeFields(
      declaredUsers.fields ?? absentReading("engines[].resourceDiscovery.kinds[].users.fields"),
      "users.fields",
    );
    const secretNameField =
      declaredUsers.secretNameField ?? absentReading("engines[].resourceDiscovery.kinds[].users.secretNameField");
    users = Object.freeze({
      at: declaredUsers.at,
      name: declaredUsers.name,
      defaultUser: declaredUsers.defaultUser ?? absentReading("engines[].resourceDiscovery.kinds[].users.defaultUser"),
      fields: Object.freeze(userFields),
      secretNameField: secretNameField === null ? null : named(userFields, secretNameField, "users.secretNameField"),
      secretNamespaceAt:
        declaredUsers.secretNamespaceAt ?? absentReading("engines[].resourceDiscovery.kinds[].users.secretNamespaceAt"),
      databasesAt: declaredUsers.databasesAt ?? absentReading("engines[].resourceDiscovery.kinds[].users.databasesAt"),
    });
  }
  const nameField = kind.service.nameField ?? absentReading("engines[].resourceDiscovery.kinds[].service.nameField");
  const tlsField = kind.tlsField ?? absentReading("engines[].resourceDiscovery.kinds[].tlsField");
  const supplied = kind.secret.supplied ?? absentReading("engines[].resourceDiscovery.kinds[].secret.supplied");
  return Object.freeze({
    engine,
    record,
    slug: kind.slug,
    label: kind.label,
    group: kind.group,
    version: kind.version,
    kind: kind.kind,
    plural: kind.plural,
    service: Object.freeze({
      name: kind.service.name,
      nameField: nameField === null ? null : named(fields, nameField, "service.nameField"),
    }),
    secret: Object.freeze({
      type: kind.secret.type,
      name: kind.secret.name,
      kept: Object.freeze([...kind.secret.kept]),
      others: Object.freeze([
        ...(kind.secret.others ?? absentReading("engines[].resourceDiscovery.kinds[].secret.others")),
      ]),
      ownerLabel: kind.secret.ownerLabel ?? absentReading("engines[].resourceDiscovery.kinds[].secret.ownerLabel"),
      nameNormalized:
        kind.secret.nameNormalized ?? absentReading("engines[].resourceDiscovery.kinds[].secret.nameNormalized"),
      supplied:
        supplied === null
          ? null
          : Object.freeze({
              field: named(fields, supplied.field, "secret.supplied.field"),
              required: Object.freeze([...supplied.required]),
            }),
    }),
    fields: Object.freeze(fields),
    users,
    tlsField: tlsField === null ? null : named(fields, tlsField, "tlsField"),
    reserves: Object.freeze([...(kind.reserves ?? absentReading("engines[].resourceDiscovery.kinds[].reserves"))]),
    reservedSuffixes: Object.freeze([
      ...(kind.reservedSuffixes ?? absentReading("engines[].resourceDiscovery.kinds[].reservedSuffixes")),
    ]),
    reservedNames: Object.freeze([
      ...(kind.reservedNames ?? absentReading("engines[].resourceDiscovery.kinds[].reservedNames")),
    ]),
    refusals,
    defaultPort: port,
  });
}

/** Each installed catalog's served kinds, composed on the first read of that catalog. */
const COMPOSED = new WeakMap<ReadonlyMap<string, EngineRecord>, ServedResourceKinds>();

/** The served kinds of `engines` and the kinds of `notInUse`, each in catalog order: see `servedResourceKinds`. */
function composeServedKinds(
  engines: ReadonlyMap<string, EngineRecord>,
  notInUse: ReadonlyMap<string, UnusedEngine>,
): ServedResourceKinds {
  const declared: ServedResourceKind[] = [];
  for (const record of engines.values()) {
    if (!record.source.package.bundled) continue;
    const declaration = record.declaration;
    const discovery = declaration?.resourceDiscovery;
    if (declaration === undefined || discovery === undefined) continue;
    const refusals = Object.freeze([...(discovery.refusals ?? absentReading("engines[].resourceDiscovery.refusals"))]);
    for (const kind of discovery.kinds) {
      declared.push(composeKind(record, kind, refusals, composeFormEntry(record.client.connection.form).defaults.port));
    }
  }
  const contested = new Map<string, string[]>();
  const contest = (slug: string, engines: readonly string[]) => {
    const named = contested.get(slug) ?? [];
    for (const engine of engines) if (!named.includes(engine)) named.push(engine);
    contested.set(slug, named);
  };
  for (const [index, kind] of declared.entries()) {
    for (const other of declared.slice(index + 1)) {
      const sameResource = kind.group === other.group && kind.plural === other.plural;
      if (kind.slug !== other.slug && !sameResource) continue;
      contest(kind.slug, [kind.engine, other.engine]);
      contest(other.slug, [kind.engine, other.engine]);
    }
  }
  const kinds = declared
    .filter((kind) => !contested.has(kind.slug))
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const unused = [...notInUse.values()]
    .flatMap((engine) =>
      (engine.resourceDiscovery?.kinds ?? []).map(
        ({ slug, kind, label }) => [slug, Object.freeze({ kind, label, engine: engine.name })] as const,
      ),
    )
    .filter(([slug]) => !contested.has(slug) && !kinds.some((kind) => kind.slug === slug));
  return Object.freeze({
    unused: new Map(unused),
    kinds: new Map(kinds.map((kind) => [kind.slug, kind])),
    contested: new Map([...contested].map(([slug, named]) => [slug, Object.freeze(named)])),
  });
}

/**
 * The resource kinds Studio serves: every kind a served engine declares whose package Studio's own distribution ships,
 * composed once per installed catalog. A kind of an operator's package is not served. A slug, or a group and plural
 * pair, declared by two engines is served by neither; `contested` names it with the engines that declare it, so a
 * database listed under it is refused naming them. `unused` names the kinds of the engines that are not in use, so a
 * database listed under one is refused saying so and the rows beside it are read.
 */
export function servedResourceKinds(): ServedResourceKinds {
  const engines = servedEngines();
  let served = COMPOSED.get(engines);
  if (served === undefined) {
    served = composeServedKinds(engines, notInUseEngines());
    COMPOSED.set(engines, served);
  }
  return served;
}

/** An exported resource as the export's parser admitted it: its names, and the kept fields at their own pointers. */
export interface PrunedResource {
  readonly metadata: { readonly namespace: string; readonly name: string };
  readonly [member: string]: unknown;
}

/** A value of a kept field: a boolean field's boolean, a list field's members' texts, any other field's text. */
export type ResourceValue = string | boolean | readonly string[];

/** What a served kind reads of a pruned resource. */
export interface ResourceReading {
  /** The row's user: the pruned user's name, the resource's name for a kind with a default user, else null. */
  readonly user: string | null;
  /** The kept fields by id; a user field that states an absent text always holds a value. */
  readonly values: Readonly<Record<string, ResourceValue>>;
  /** Whether the Secret is the one the resource's author named rather than the operator's. */
  readonly supplied: boolean;
  readonly secretName: string;
  readonly serviceName: string;
  /** `<service name>.<namespace>.svc`, the Service the exporter checked, which the function reads names against. */
  readonly service: string;
  readonly ssl: { readonly mode: "require" | "disable" };
}

/** The member `key` of `value` when it is an own property of an object, else undefined. */
function ownMember(value: unknown, key: string): unknown {
  return value !== null && typeof value === "object" && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** The value at the pointer `pointer` (`/a/b`) in `value`, walking own properties only. */
function pointerAt(value: unknown, pointer: string): unknown {
  let current = value;
  for (const segment of pointer.split("/").slice(1)) current = ownMember(current, segment);
  return current;
}

/** The kept value of `field` in `source`, or undefined where the export keeps none. */
function keptValue(field: ServedResourceField, source: unknown): ResourceValue | undefined {
  const value = pointerAt(source, field.at);
  if (field.each === null) return value as string | boolean | undefined;
  if (!Array.isArray(value)) return undefined;
  const each = field.each;
  return Object.freeze(value.map((item) => pointerAt(item, each) as string));
}

/** `template` with each `{slot}` replaced by its value in `slots`. */
function filled(template: string, slots: ReadonlyMap<string, string>): string {
  return template.replace(/\{([a-z][A-Za-z0-9]*)\}/g, (_slot, name: string) => {
    const value = slots.get(name);
    if (value === undefined) throw new TypeError(`the name template ${template} holds the unfilled slot {${name}}`);
    return value;
  });
}

const REQUIRE = Object.freeze({ mode: "require" as const });
const DISABLE = Object.freeze({ mode: "disable" as const });

/**
 * What `kind` reads of the pruned resource `resource`: the user is the name of the one user the export kept (the first
 * of the user list), else the resource's name for a kind with a default user; the values are the kept fields by id,
 * each user field that states an absent text holding it where the user states none; the Secret is the user's own
 * Secret field, else the resource's supplied Secret, else the kind's name template filled with the resource's name,
 * the user and the user fields' values; the Service is the Service name field where the resource keeps it, else the
 * kind's template; TLS is required, or, for a kind with a TLS field, only where that field is true.
 */
export function readPrunedResource(kind: ServedResourceKind, resource: PrunedResource): ResourceReading {
  const { namespace, name } = resource.metadata;
  const values: Record<string, ResourceValue> = {};
  for (const field of kind.fields) {
    const value = keptValue(field, resource);
    if (value !== undefined) values[field.id] = value;
  }
  const slots = new Map([["name", name]]);
  let user: string | null = null;
  let ownSecret: string | undefined;
  if (kind.users !== null) {
    const kept = pointerAt(resource, kind.users.at);
    const row = Array.isArray(kept) ? kept[0] : undefined;
    const rowName = ownMember(row, "name");
    user = typeof rowName === "string" ? rowName : kind.users.defaultUser ? name : null;
    if (user !== null) slots.set("user", user);
    for (const field of kind.users.fields) {
      const value = keptValue(field, row) ?? field.absent ?? undefined;
      if (value === undefined) continue;
      values[field.id] = value;
      if (field.absent !== null) slots.set(field.id, value as string);
    }
    if (kind.users.secretNameField !== null) ownSecret = values[kind.users.secretNameField.id] as string | undefined;
  }
  const suppliedName =
    ownSecret === undefined && kind.secret.supplied !== null
      ? (values[kind.secret.supplied.field.id] as string | undefined)
      : undefined;
  const secretName = ownSecret ?? suppliedName ?? filled(kind.secret.name, slots);
  const named = kind.service.nameField === null ? undefined : values[kind.service.nameField.id];
  const serviceName = (named as string | undefined) ?? filled(kind.service.name, new Map([["name", name]]));
  const ssl = kind.tlsField === null || values[kind.tlsField.id] === true ? REQUIRE : DISABLE;
  return Object.freeze({
    user,
    values: Object.freeze(values),
    supplied: suppliedName !== undefined,
    secretName,
    serviceName,
    service: `${serviceName}.${namespace}.${SERVICES_LABEL}`,
    ssl,
  });
}

/** What the engine's function made of a row: the connection's fields, its port and the pod it dials, or a reason. */
export type ResourceConnectionReading =
  | {
      readonly ok: true;
      readonly fields: Readonly<Record<string, string>>;
      readonly port: number;
      /** The pod of the Service the connection dials, or null to dial the Service itself. */
      readonly member: string | null;
    }
  | { readonly ok: false; readonly reason: string };

/** The slots a declared refusal's sentence may hold. */
const REFUSAL_SLOT = /\{(secret|user|service|name|namespace)\}/g;

/**
 * The connection of one row of `resource`, read as `reading` by `kind`, from the credential Secret's kept values
 * `data` in the cluster domain `clusterDomain`, as the function of the engine that declares the kind builds it
 * (`readPackageResourceConnection`): its fields and its pod, and its port or the engine's default port; or the reason
 * the row is skipped: the function failed, naming the engine; a kept key the Secret lacks, naming the Secret and the
 * key; or one of the engine's refusals, its sentence's slots filled from the Secret's, the user's, the Service's, the
 * resource's and the namespace's names, never from a Secret value. The function is the one of the served record the
 * kind was composed from (`ServedResourceKind.record`).
 */
export function readResourceConnection(
  kind: ServedResourceKind,
  resource: PrunedResource,
  reading: ResourceReading,
  data: Readonly<Record<string, string>>,
  clusterDomain: string,
): ResourceConnectionReading {
  const { namespace, name } = resource.metadata;
  const answer = readPackageResourceConnection(kind.record, {
    kind: kind.slug,
    namespace,
    name,
    user: reading.user,
    values: reading.values,
    supplied: reading.supplied,
    secret: data,
    service: reading.service,
    clusterDomain,
  });
  switch (answer.kind) {
    case "failed":
      return { ok: false, reason: `the ${kind.engine} provider package's discovery function failed` };
    case "missing":
      return { ok: false, reason: `the credential Secret ${reading.secretName} has no ${answer.key}` };
    case "refused": {
      const refusal = kind.refusals.find(({ id }) => id === answer.id) as ResourceRefusal;
      const slots: Readonly<Record<string, string>> = {
        secret: reading.secretName,
        user: reading.user ?? name,
        service: reading.service,
        name,
        namespace,
      };
      return { ok: false, reason: refusal.sentence.replace(REFUSAL_SLOT, (_slot, slot: string) => slots[slot]) };
    }
    case "connection":
      return { ok: true, fields: answer.fields, port: answer.port ?? kind.defaultPort, member: answer.member ?? null };
  }
}
