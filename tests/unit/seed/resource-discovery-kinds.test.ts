/**
 * The resource kinds Studio's server serves for platform discovery, and its reading of an exported resource by its
 * kind's declaration (src/lib/seed/resource-discovery-kinds.ts).
 *
 * Every package of the first blocks is planted in memory (tests/helpers/package-catalog.ts) with an `acme...` engine
 * id and kinds of neutral names; no file is read, so the directories named here are never opened, and every Secret
 * value is generated at run time.
 *
 * While Studio's contract table (`KUBERNETES_CONTRACT`, src/lib/seed/kubernetes-discovery-contract.ts) still holds its
 * own rows, the last block holds Studio's reading and the bundled packages' functions to those rows over every
 * resource the exporter writes from a generated odd-value corpus (tests/helpers/kubernetes-discovery/odd-resources.ts),
 * crossed with Secret values derived from the golden fixture's: they agree on the user, the Secret's and the
 * Service's names, the TLS mode and the connection's fields or the reason it is skipped, but where a row has both a
 * host problem and a Secret problem, where the reason now names the Secret problem; it goes when Studio's rows go.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import type { ResourceKind } from "@libredb/provider-sdk/manifest";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import { KUBERNETES_CONTRACT, serviceHost } from "@/lib/seed/kubernetes-discovery-contract";
import {
  type PrunedResource,
  readPrunedResource,
  readResourceConnection,
  type ServedResourceKind,
  servedResourceKinds,
} from "@/lib/seed/resource-discovery-kinds";
import golden from "../../fixtures/kubernetes-discovery-golden.json";
import { declaredExporterRows } from "../../helpers/kubernetes-discovery/declared-rows";
import { oddResources } from "../../helpers/kubernetes-discovery/odd-resources";
import { admittedFor, admittedManifest, withCatalog, withResourceDiscovery } from "../../helpers/package-catalog";
import { publishedPackageEngineDeclarations } from "../../helpers/published-engines";
import { publishedFunctionTables, publishedPackagesAdmitted } from "../../helpers/planted-client-catalog";

const ARTIFACTS = path.join(path.parse(process.cwd()).root, "never-read", "providers");
const CONNECT = "acmeResourceConnection";

/** A kind stating every member a kind may state, with neutral names. */
function widgetKind(): Record<string, unknown> {
  return {
    slug: "widget",
    label: "Acme Widget Operator",
    group: "widgets.acme.example",
    version: "v1",
    kind: "Widget",
    plural: "widgets",
    service: { name: "{name}-svc", nameField: "service" },
    secret: {
      type: "example.test/widget-auth",
      name: "{name}-{scope}-{user}",
      kept: ["username", "password", "dbname"],
      others: ["uri"],
      ownerLabel: "widgets.acme.example/owner",
      nameNormalized: true,
      supplied: { field: "supplied", required: ["username", "password"] },
    },
    fields: [
      { id: "service", at: "/spec/serviceName", as: "serviceName" },
      { id: "supplied", at: "/spec/secretName", as: "reference" },
      { id: "tls", at: "/spec/tls", as: "boolean" },
    ],
    tlsField: "tls",
    users: {
      at: "/spec/users",
      name: "userName",
      defaultUser: true,
      fields: [
        { id: "scope", at: "/scope", as: "word63", absent: "main" },
        { id: "own", at: "/secretName", as: "objectName" },
        { id: "tags", at: "/tags", each: "/name", as: "word63" },
      ],
      secretNameField: "own",
      secretNamespaceAt: "/secretNamespace",
      databasesAt: "/databases",
    },
    reserves: ["/spec/tlsSecret", "/spec/roles/*/secret"],
    reservedSuffixes: ["-widget-ca"],
    reservedNames: ["widget-root"],
  };
}

/** A kind stating only the members a kind must state, with neutral names. */
function gadgetKind(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slug: "gadget",
    label: "Acme Gadget Operator",
    group: "gadgets.acme.example",
    version: "v1beta1",
    kind: "Gadget",
    plural: "gadgets",
    service: { name: "{name}-gadget" },
    secret: { type: "example.test/gadget-auth", name: "{name}-auth", kept: ["username"] },
    ...overrides,
  };
}

/** The refusals a planted engine declares. */
const REFUSALS = [
  { id: "user", sentence: "the credential Secret {secret} holds a user other than {user}" },
  { id: "where", sentence: "{name} in {namespace} reaches outside {service}" },
];

/**
 * A package named `name` whose engine `engine` declares `kinds` and REFUSALS, bundled unless `options` says otherwise,
 * with `connect` as its resource discovery function.
 */
function plantedPackage(
  name: string,
  engine: string,
  kinds: readonly Record<string, unknown>[] | null,
  options: { readonly bundled?: boolean; readonly directory?: string | null; readonly connect?: ProviderFunction } = {},
) {
  const edit =
    kinds === null ? () => undefined : withResourceDiscovery({ connection: CONNECT, kinds, refusals: REFUSALS });
  return admittedFor(name, admittedManifest(engine, edit), {
    bundled: options.bundled ?? true,
    directory: options.directory === undefined ? path.join(ARTIFACTS, name) : options.directory,
    ...(options.connect === undefined ? {} : { functions: { [engine]: { [CONNECT]: options.connect } } }),
  });
}

/** The served kinds of a catalog of `packages`. */
function servedOf(packages: ReturnType<typeof plantedPackage>[]) {
  return withCatalog(composeServerCatalog(packages, [], STUDIO_GRANT_REGISTER), () => servedResourceKinds());
}

/** The served kind `slug` of an installed catalog. */
function servedKind(slug: string): ServedResourceKind {
  const kind = servedResourceKinds().kinds.get(slug);
  if (kind === undefined) throw new Error(`no served kind ${slug}`);
  return kind;
}

describe("the served resource kinds", () => {
  test("the served kinds are those of bundled packages, in slug order, each composed once with every member a manifest may leave out", async () => {
    const packages = [
      plantedPackage("acme-widgets", "acmereswidget", [widgetKind(), gadgetKind()]),
      plantedPackage("acme-bolts", "acmeresbolt", [gadgetKind({ slug: "bolt", group: "bolts.acme.example" })], {
        directory: null,
      }),
      plantedPackage("acme-plain", "acmeresplain", null),
    ];
    const catalog = composeServerCatalog(packages, [], STUDIO_GRANT_REGISTER);
    installServerCatalog(catalog);
    try {
      const served = servedResourceKinds();
      expect(servedResourceKinds()).toBe(served);
      expect(Object.isFrozen(served)).toBe(true);
      expect([...served.kinds.keys()]).toEqual(["bolt", "gadget", "widget"]);
      expect([...served.contested]).toEqual([]);

      const absentField = { each: null, absent: null };
      const service = { id: "service", at: "/spec/serviceName", as: "serviceName" as const, ...absentField };
      const supplied = { id: "supplied", at: "/spec/secretName", as: "reference" as const, ...absentField };
      const tls = { id: "tls", at: "/spec/tls", as: "boolean" as const, ...absentField };
      const own = { id: "own", at: "/secretName", as: "objectName" as const, ...absentField };
      expect(served.kinds.get("widget")).toEqual({
        engine: "acmereswidget",
        slug: "widget",
        label: "Acme Widget Operator",
        group: "widgets.acme.example",
        version: "v1",
        kind: "Widget",
        plural: "widgets",
        service: { name: "{name}-svc", nameField: service },
        secret: {
          type: "example.test/widget-auth",
          name: "{name}-{scope}-{user}",
          kept: ["username", "password", "dbname"],
          others: ["uri"],
          ownerLabel: "widgets.acme.example/owner",
          nameNormalized: true,
          supplied: { field: supplied, required: ["username", "password"] },
        },
        fields: [service, supplied, tls],
        users: {
          at: "/spec/users",
          name: "userName",
          defaultUser: true,
          fields: [
            { id: "scope", at: "/scope", as: "word63", each: null, absent: "main" },
            own,
            { id: "tags", at: "/tags", as: "word63", each: "/name", absent: null },
          ],
          secretNameField: own,
          secretNamespaceAt: "/secretNamespace",
          databasesAt: "/databases",
        },
        tlsField: tls,
        reserves: ["/spec/tlsSecret", "/spec/roles/*/secret"],
        reservedSuffixes: ["-widget-ca"],
        reservedNames: ["widget-root"],
        refusals: REFUSALS,
        defaultPort: 7000,
      });
      const leftOut = {
        service: { name: "{name}-gadget", nameField: null },
        secret: {
          type: "example.test/gadget-auth",
          name: "{name}-auth",
          kept: ["username"],
          others: [],
          ownerLabel: null,
          nameNormalized: false,
          supplied: null,
        },
        fields: [],
        users: null,
        tlsField: null,
        reserves: [],
        reservedSuffixes: [],
        reservedNames: [],
        refusals: REFUSALS,
        defaultPort: 7000,
      };
      expect(served.kinds.get("gadget")).toEqual({
        engine: "acmereswidget",
        slug: "gadget",
        label: "Acme Gadget Operator",
        group: "gadgets.acme.example",
        version: "v1beta1",
        kind: "Gadget",
        plural: "gadgets",
        ...leftOut,
      });
      // A package the published library's build composed, with no directory, is Studio's own distribution's.
      expect(served.kinds.get("bolt")).toMatchObject({ engine: "acmeresbolt", group: "bolts.acme.example" });
      for (const kind of served.kinds.values()) expect(Object.isFrozen(kind)).toBe(true);
    } finally {
      forgetServerCatalog();
    }
    // Another catalog is composed on its own read.
    expect([...(await servedOf([plantedPackage("acme-plain", "acmeresplain", null)])).kinds.keys()]).toEqual([]);
  });

  test("a slug or a resource two engines declare is served by neither", async () => {
    const served = await servedOf([
      plantedPackage("acme-widgets", "acmereswidget", [widgetKind(), gadgetKind()]),
      plantedPackage("acme-rivals", "acmeresrival", [
        { ...widgetKind(), group: "rivals.acme.example" },
        gadgetKind({ slug: "bolt", group: "bolts.acme.example" }),
      ]),
      plantedPackage("acme-shadows", "acmeresshadow", [gadgetKind({ slug: "sprocket" })]),
    ]);
    expect([...served.kinds.keys()]).toEqual(["bolt"]);
    expect(Object.fromEntries(served.contested)).toEqual({
      widget: ["acmereswidget", "acmeresrival"],
      gadget: ["acmereswidget", "acmeresshadow"],
      sprocket: ["acmereswidget", "acmeresshadow"],
    });
  });

  test("an operator's package's kinds are not served", async () => {
    const served = await servedOf([
      plantedPackage("acme-widgets", "acmereswidget", [widgetKind()]),
      plantedPackage(
        "acme-operator",
        "acmeresoperator",
        [{ ...widgetKind(), group: "rivals.acme.example" }, gadgetKind()],
        {
          bundled: false,
        },
      ),
    ]);
    expect([...served.kinds.keys()]).toEqual(["widget"]);
    expect(served.kinds.get("widget")?.engine).toBe("acmereswidget");
    expect([...served.contested]).toEqual([]);
  });
});

describe("reading an exported resource", () => {
  const metadata = { namespace: "team-a", name: "orders" };

  test("a kind's user, values, Secret name, Service name and TLS mode are read from a pruned resource by its declaration", async () => {
    const packages = [plantedPackage("acme-widgets", "acmereswidget", [widgetKind(), gadgetKind()])];
    const readings = await withCatalog(composeServerCatalog(packages, [], STUDIO_GRANT_REGISTER), () => {
      const widget = servedKind("widget");
      const gadget = servedKind("gadget");
      const read = (kind: ServedResourceKind, resource: PrunedResource) => readPrunedResource(kind, resource);
      return {
        own: read(widget, {
          metadata,
          spec: {
            users: [{ name: "app", scope: "ledger", secretName: "orders-own", tags: [{ name: "a" }, { name: "b" }] }],
            serviceName: "orders-direct",
            secretName: "orders-supplied",
            tls: true,
          },
        }),
        supplied: read(widget, {
          metadata,
          spec: { users: [{ name: "app", tags: [] }], secretName: "orders-supplied" },
        }),
        template: read(widget, { metadata, spec: { users: [{ name: "app", scope: "ledger", tags: [] }], tls: false } }),
        defaultUser: read(widget, { metadata }),
        plain: read(gadget, { metadata }),
      };
    });
    expect(readings.own).toEqual({
      user: "app",
      values: {
        service: "orders-direct",
        supplied: "orders-supplied",
        tls: true,
        scope: "ledger",
        own: "orders-own",
        tags: ["a", "b"],
      },
      supplied: false,
      secretName: "orders-own",
      serviceName: "orders-direct",
      service: "orders-direct.team-a.svc",
      ssl: { mode: "require" },
    });
    expect(readings.supplied).toEqual({
      user: "app",
      values: { supplied: "orders-supplied", scope: "main", tags: [] },
      supplied: true,
      secretName: "orders-supplied",
      serviceName: "orders-svc",
      service: "orders-svc.team-a.svc",
      ssl: { mode: "disable" },
    });
    expect(readings.template).toMatchObject({
      user: "app",
      values: { tls: false, scope: "ledger", tags: [] },
      supplied: false,
      secretName: "orders-ledger-app",
      ssl: { mode: "disable" },
    });
    expect(readings.defaultUser).toEqual({
      user: "orders",
      values: { scope: "main" },
      supplied: false,
      secretName: "orders-main-orders",
      serviceName: "orders-svc",
      service: "orders-svc.team-a.svc",
      ssl: { mode: "disable" },
    });
    expect(readings.plain).toEqual({
      user: null,
      values: {},
      supplied: false,
      secretName: "orders-auth",
      serviceName: "orders-gadget",
      service: "orders-gadget.team-a.svc",
      ssl: { mode: "require" },
    });
    expect(Object.isFrozen(readings.own)).toBe(true);
    expect(Object.isFrozen(readings.own.values)).toBe(true);
  });

  test("the function's answer gives the fields, its port or the default and its pod, and a missing key, a declared refusal or a failure gives the reason naming names only", async () => {
    const password = randomUUID();
    const answers: unknown[] = [
      { kind: "connection", fields: { user: "app", password }, port: 7001, member: "orders-0" },
      { kind: "connection", fields: { user: "app", password } },
      { kind: "missing", key: "dbname" },
      { kind: "refused", id: "user" },
      { kind: "refused", id: "where" },
      { kind: "connection", fields: { host: password } },
    ];
    const handed: unknown[] = [];
    const connect = ((resource: unknown) => {
      handed.push(resource);
      return answers[handed.length - 1];
    }) as ProviderFunction;
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const packages = [plantedPackage("acme-widgets", "acmereswidget", [widgetKind()], { connect })];
      const results = await withCatalog(composeServerCatalog(packages, [], STUDIO_GRANT_REGISTER), () => {
        const widget = servedKind("widget");
        const resource: PrunedResource = { metadata, spec: { users: [{ name: "app", tags: [] }] } };
        const reading = readPrunedResource(widget, resource);
        const data = { username: "app", password, dbname: "", uri: password };
        return answers.map(() => readResourceConnection(widget, resource, reading, data, "cluster.local"));
      });
      expect(handed[0]).toEqual({
        kind: "widget",
        namespace: "team-a",
        name: "orders",
        user: "app",
        values: { scope: "main", tags: [] },
        supplied: false,
        secret: { username: "app", password },
        service: "orders-svc.team-a.svc",
        clusterDomain: "cluster.local",
      });
      expect(results).toEqual([
        { ok: true, fields: { user: "app", password }, port: 7001, member: "orders-0" },
        { ok: true, fields: { user: "app", password }, port: 7000, member: null },
        { ok: false, reason: "the credential Secret orders-main-app has no dbname" },
        { ok: false, reason: "the credential Secret orders-main-app holds a user other than app" },
        { ok: false, reason: "orders in team-a reaches outside orders-svc.team-a.svc" },
        { ok: false, reason: "the acmereswidget provider package's discovery function failed" },
      ]);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(password);
    } finally {
      logged.mockRestore();
    }
  });
});

/** An exporter row built from a declared kind, as this block reads one. */
interface ExporterRow {
  readonly slug: string;
  serviceName(resource: unknown): string;
  expand(item: unknown): {
    candidates: { resource: PrunedResource; secretName?: string; precheck?: string }[];
    leftOut: number;
  };
}

/** One golden case, as far as this block reads it. */
interface GoldenCase {
  readonly resource: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly metadata: PrunedResource["metadata"];
  };
  readonly secretData: Readonly<Record<string, string>>;
}

/** Every port text the corpus writes into a port-like key: absent and empty are written by the key variants. */
const PORT_TEXTS = ["5432", "0", "65536", "letters", "65535", "123456", " 5432"];

/** The three cluster domains: the default, another, and one long enough that every host is over 253 characters. */
const CLUSTER_DOMAINS = [
  "cluster.local",
  "corp.example",
  `${"d".repeat(60)}.${"e".repeat(60)}.${"f".repeat(60)}.${"g".repeat(39)}`,
];

/** The names of a row a Secret value names, the golden case's or the corpus row's, by role. */
interface RowNames {
  readonly name: string;
  readonly namespace: string;
  readonly serviceName: string;
  readonly user: string | null;
  readonly domain: string;
}

/** `value` with each of `from`'s names replaced by `to`'s, in one pass, longest name first. */
function renamed(value: string, from: RowNames, to: RowNames): string {
  const pairs = new Map<string, string>();
  for (const role of ["serviceName", "domain", "namespace", "user", "name"] as const) {
    const before = from[role];
    const after = to[role];
    if (before !== null && after !== null && !pairs.has(before)) pairs.set(before, after);
  }
  const names = [...pairs.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  return value.replace(pattern, (name) => pairs.get(name) as string);
}

/** Each change of one Secret value: generic edits of its text, each breaking one rule a value is read by. */
function valueVariants(value: string, names: RowNames): string[] {
  const service = `${names.serviceName}.${names.namespace}.svc`;
  return [
    value,
    ...PORT_TEXTS,
    service,
    `${service}.${names.domain}`,
    `elsewhere.${names.namespace}.svc`,
    "intruder",
    `x${value}`,
    value.replace(/:\d+/, ":0"),
    value.replace(/:\d+/, ":70000"),
    value.replace(/:\d+/, ""),
    value.replace(/-0\./, "-01."),
    value.replace(/-0\./, "-1."),
    value.replace(/@[^/?]*/, "@"),
    value.replace(/@[^,/?]*/, "@elsewhere.example:27017"),
    value.replace(/@([^/?]*)/, "@$1,$1"),
    value.replace(/:\/\//, "://a@b:"),
    value.replace(/\?.*$/, ""),
  ];
}

describe("the served kinds against Studio's rows, while it holds them", () => {
  test("Studio's reading and the packages' functions map every exported resource of every bundled kind as Studio's rows do, but where two problems meet", async () => {
    const { admitted, rows } = publishedPackagesAdmitted({ bundled: true, functions: await publishedFunctionTables() });
    const catalog = composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows));
    const exporterRows = declaredExporterRows<ExporterRow>();
    const declared = new Map<string, ResourceKind>();
    for (const engine of publishedPackageEngineDeclarations()) {
      const discovery = engine.resourceDiscovery as { kinds: readonly ResourceKind[] } | undefined;
      for (const kind of discovery?.kinds ?? []) declared.set(kind.slug, kind);
    }
    const hostReasons = new Set([
      "the resource's metadata.name is not a single DNS label, which the host's Service name needs",
      "the host is not a DNS name: it is over 253 characters",
      "the host is not a DNS name: one of its labels is not 1 to 63 characters",
    ]);
    const logged = spyOn(logger, "error").mockImplementation(() => undefined);
    const tally: Record<string, { rows: number; cases: number; twoProblems: number }> = {};
    const differences: unknown[] = [];
    try {
      await withCatalog(catalog, () => {
        const served = servedResourceKinds();
        expect([...served.kinds.keys()]).toEqual(KUBERNETES_CONTRACT.map((row) => row.slug).sort());
        for (const studio of KUBERNETES_CONTRACT) {
          const kind = served.kinds.get(studio.slug) as ServedResourceKind;
          const exporter = exporterRows.find((row) => row.slug === studio.slug) as ExporterRow;
          const counts = { rows: 0, cases: 0, twoProblems: 0 };
          tally[studio.slug] = counts;
          expect([kind.label, kind.engine, kind.secret.type]).toEqual([studio.label, studio.type, studio.secretType]);

          const goldenCase = (golden.cases as unknown as GoldenCase[]).find(
            (c) => c.resource.apiVersion === `${kind.group}/${kind.version}` && c.resource.kind === kind.kind,
          ) as GoldenCase;
          const goldenRowOf = exporter.expand({ ...goldenCase.resource, metadata: { ...goldenCase.resource.metadata } })
            .candidates[0] as { resource: PrunedResource };
          const goldenReading = readPrunedResource(kind, goldenRowOf.resource);
          const goldenNames: RowNames = {
            ...goldenCase.resource.metadata,
            serviceName: goldenReading.serviceName,
            user: goldenReading.user,
            domain: "cluster.local",
          };

          const items = oddResources(declared.get(studio.slug) as ResourceKind).flatMap((item) => {
            const named = item as { metadata?: { name?: unknown; namespace?: unknown } };
            if (named.metadata?.name !== "orders" || named.metadata.namespace !== "team-a") return [item];
            return [item, { ...named, metadata: { ...named.metadata, name: "a".repeat(60) } }];
          });
          const seen = new Set<string>();
          for (const item of items) {
            for (const candidate of exporter.expand(item).candidates) {
              if (candidate.secretName === undefined) continue;
              const key = JSON.stringify([candidate.resource, candidate.secretName]);
              if (seen.has(key)) continue;
              seen.add(key);
              counts.rows += 1;
              const { resource, secretName } = candidate;
              const reading = readPrunedResource(kind, resource);
              const mainReading = {
                user: studio.user(resource as never) ?? null,
                secretName: studio.secretName(resource as never),
                serviceName: studio.serviceName(resource as never),
                ssl: studio.ssl(resource as never),
              };
              expect({
                user: reading.user,
                secretName: reading.secretName,
                serviceName: reading.serviceName,
                ssl: reading.ssl,
              }).toEqual(mainReading);
              expect(reading.secretName).toBe(secretName);

              const { namespace, name } = resource.metadata;
              const secretNamed = `the credential Secret ${secretName} `;
              for (const domain of CLUSTER_DOMAINS) {
                const names: RowNames = {
                  name,
                  namespace,
                  serviceName: reading.serviceName,
                  user: reading.user,
                  domain,
                };
                const base: Record<string, string> = {};
                for (const key of kind.secret.kept) {
                  const value = goldenCase.secretData[key];
                  if (value !== undefined) base[key] = renamed(value, goldenNames, names);
                }
                base.password = randomUUID();
                const variants: Record<string, string>[] = [base];
                for (const key of kind.secret.kept) {
                  const without = { ...base };
                  delete without[key];
                  variants.push(without, { ...base, [key]: "" });
                  for (const value of valueVariants(base[key] ?? "", names)) variants.push({ ...base, [key]: value });
                }
                for (const data of variants) {
                  counts.cases += 1;
                  const main = studio.fields(resource as never, secretName, data, domain);
                  const answer = readResourceConnection(kind, resource, reading, data, domain);
                  let mapped: { ok: true; fields: unknown } | { ok: false; reason: string } = answer.ok
                    ? { ok: false, reason: "" }
                    : answer;
                  if (answer.ok) {
                    const serviceName =
                      answer.member === null ? reading.serviceName : `${answer.member}.${reading.serviceName}`;
                    const host = serviceHost(name, serviceName, namespace, domain);
                    mapped = host.ok
                      ? { ok: true, fields: { ...answer.fields, host: host.host, port: answer.port } }
                      : host;
                  }
                  if (main.ok && mapped.ok && Bun.deepEquals(mapped.fields, main.fields)) continue;
                  if (!main.ok && !mapped.ok && mapped.reason === main.reason) continue;
                  if (!main.ok && !mapped.ok && hostReasons.has(main.reason) && mapped.reason.startsWith(secretNamed)) {
                    counts.twoProblems += 1;
                    continue;
                  }
                  if (differences.length < 5) differences.push({ slug: studio.slug, resource, domain, main, mapped });
                }
              }
            }
          }
        }
      });
    } finally {
      logged.mockRestore();
    }
    expect(differences).toEqual([]);
    // The measured tally, in the table's order: the rows the exporter writes, the cases mapped, and the cases where a
    // host problem and a Secret problem meet and the reason now names the Secret problem; a row of the table that read
    // its whole Secret before it built the host has none.
    expect(KUBERNETES_CONTRACT.map((row) => tally[row.slug])).toEqual([
      { rows: 46, cases: 13_938, twoProblems: 112 },
      { rows: 46, cases: 13_938, twoProblems: 112 },
      { rows: 15, cases: 5_670, twoProblems: 780 },
      { rows: 144, cases: 32_832, twoProblems: 0 },
    ]);
  }, 120_000);
});
