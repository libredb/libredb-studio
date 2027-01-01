/**
 * The resource kinds Studio's server serves for platform discovery, and its reading of an exported resource by its
 * kind's declaration (src/lib/seed/resource-discovery-kinds.ts).
 *
 * Every package is planted in memory (tests/helpers/package-catalog.ts) with an `acme...` engine
 * id and kinds of neutral names; no file is read, so the directories named here are never opened, and every Secret
 * value is generated at run time.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { forgetServerCatalog, installServerCatalog, serverEngine } from "@/lib/db/server-catalog";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { logger } from "@/lib/logger";
import {
  type PrunedResource,
  readPrunedResource,
  readResourceConnection,
  type ServedResourceKind,
  servedResourceKinds,
} from "@/lib/seed/resource-discovery-kinds";
import {
  admittedFor,
  admittedManifest,
  leavingOut,
  withCatalog,
  withResourceDiscovery,
} from "../../helpers/package-catalog";

const ARTIFACTS = path.join(path.parse(process.cwd()).root, "never-read", "providers");
const CONNECT = "acmeResourceConnection";

/**
 * A kind stating every member the manifest validator admits together, with neutral names: every one but
 * `users.defaultUser`, which it refuses beside a field of the resource and `dialKind` states.
 */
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

/** A kind whose resource without users has one user named after it, so it reads no field of the resource. */
function dialKind(): Record<string, unknown> {
  return gadgetKind({
    slug: "dial",
    label: "Acme Dial Operator",
    group: "dials.acme.example",
    kind: "Dial",
    plural: "dials",
    service: { name: "{name}-svc" },
    secret: { type: "example.test/dial-auth", name: "{name}-{scope}-{user}", kept: ["username"] },
    users: {
      at: "/spec/users",
      name: "userName",
      defaultUser: true,
      fields: [{ id: "scope", at: "/scope", as: "word63", absent: "main" }],
    },
  });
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
      // Each kind carries the served record of the engine that declares it, by identity.
      const widgets = serverEngine("acmereswidget");
      if (widgets.kind !== "served") throw new Error("the catalog serves no acmereswidget");
      const widgetRecord = widgets.engine;
      expect(served.kinds.get("widget")?.record).toBe(widgetRecord);
      expect(served.kinds.get("gadget")?.record).toBe(widgetRecord);
      expect(served.kinds.get("widget")).toEqual({
        engine: "acmereswidget",
        record: widgetRecord,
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
          defaultUser: false,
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
        record: widgetRecord,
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

describe("the resource kinds of engines that are not in use", () => {
  test("are known by their slug and never served, and a slug a served engine has is not among them", async () => {
    const catalog = composeServerCatalog(
      [
        plantedPackage("acme-idle", "acmeresidle", [widgetKind(), gadgetKind()]),
        plantedPackage("acme-used", "acmeresused", null),
        plantedPackage("acme-gizmos", "acmeresgizmo", null),
      ],
      [],
      STUDIO_GRANT_REGISTER,
    );
    const idle = catalog.engines.get("acmeresidle")?.displayName;
    const served = await withCatalog(leavingOut(catalog, "acmeresidle"), () => servedResourceKinds());
    expect([...served.kinds]).toEqual([]);
    expect([...served.unused]).toEqual([
      ["widget", { kind: "Widget", label: "Acme Widget Operator", engine: idle as string }],
      ["gadget", { kind: "Gadget", label: "Acme Gadget Operator", engine: idle as string }],
    ]);

    const both = await withCatalog(
      leavingOut(
        composeServerCatalog(
          [
            plantedPackage("acme-idle", "acmeresidle", [widgetKind(), gadgetKind()]),
            plantedPackage("acme-used", "acmeresused", [{ ...widgetKind(), group: "rivals.acme.example" }]),
          ],
          [],
          STUDIO_GRANT_REGISTER,
        ),
        "acmeresidle",
      ),
      () => servedResourceKinds(),
    );
    expect([...both.kinds.keys()]).toEqual(["widget"]);
    expect([...both.unused.keys()]).toEqual(["gadget"]);
    expect([...both.contested]).toEqual([]);
  });

  test("are not known for an operator's package, whose kinds are never served", async () => {
    const planted = plantedPackage("acme-operator", "acmeresoperator", [widgetKind()], { bundled: false });
    const catalog = leavingOut(composeServerCatalog([planted], [], STUDIO_GRANT_REGISTER), "acmeresoperator");
    expect([...(await withCatalog(catalog, () => servedResourceKinds())).unused]).toEqual([]);
  });
});

describe("reading an exported resource", () => {
  const metadata = { namespace: "team-a", name: "orders" };

  test("a kind's user, values, Secret name, Service name and TLS mode are read from a pruned resource by its declaration", async () => {
    const packages = [plantedPackage("acme-widgets", "acmereswidget", [widgetKind(), gadgetKind(), dialKind()])];
    const readings = await withCatalog(composeServerCatalog(packages, [], STUDIO_GRANT_REGISTER), () => {
      const widget = servedKind("widget");
      const gadget = servedKind("gadget");
      const dial = servedKind("dial");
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
        defaultUser: read(dial, { metadata }),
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
      ssl: { mode: "require" },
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
