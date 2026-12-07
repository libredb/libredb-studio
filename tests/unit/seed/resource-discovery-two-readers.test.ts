/**
 * The two readers of a declared resource kind read every resource alike: the exporter (docker/discover-kubernetes.mjs,
 * `declaredKinds`), which expands a listed resource into rows and writes each row's pruned resource into the export,
 * and Studio's server (src/lib/seed/resource-discovery-kinds.ts), which reads the pruned resource back by the same
 * declaration. Each is written in its own language from the same rules, so this holds them together, permanently.
 *
 * The resources are the odd-value corpus (tests/helpers/kubernetes-discovery/odd-resources.ts), generated from each
 * kind the bundled packages declare, so a kind that reads a new path is planted there without a change here, and from
 * planted kinds of neutral names that hold the shapes the bundled kinds may lack: one stating every member the manifest
 * validator admits together, one leaving every optional member out, and one whose resource without users has one user
 * named after it. For
 * every row the exporter writes, Studio reads the same user, the same Secret name and the same Service name, and the
 * export's parser admits the pruned resource as the exporter wrote it. The names are planted lower-case words and no
 * Secret value is read.
 */
import { describe, expect, test } from "bun:test";
import path from "node:path";
import type { ResourceKind } from "@libredb/provider-sdk/manifest";
import { STUDIO_GRANT_REGISTER } from "@/lib/db/claim-grants";
import { composeServerCatalog } from "@/lib/db/server-catalog-compose";
import { parseKubernetesDiscoveryExport } from "@/lib/seed/kubernetes-discovery-export";
import {
  type PrunedResource,
  readPrunedResource,
  type ServedResourceKind,
  servedResourceKinds,
} from "@/lib/seed/resource-discovery-kinds";
import type { BundledPackage } from "../../helpers/bundled-providers-fixture";
import { kubernetesExport } from "../../helpers/kubernetes-discovery-fixture";
import { declaredExporterRows } from "../../helpers/kubernetes-discovery/declared-rows";
import { oddResources } from "../../helpers/kubernetes-discovery/odd-resources";
import { admittedFor, admittedManifest, withCatalog, withResourceDiscovery } from "../../helpers/package-catalog";
import { publishedPackageEngineDeclarations } from "../../helpers/published-engines";
import { publishedPackagesAdmitted } from "../../helpers/planted-client-catalog";

/** An exporter row built from a declared kind, as this file reads one. */
interface ExporterRow {
  readonly slug: string;
  serviceName(resource: unknown): string;
  expand(item: unknown): {
    candidates: { resource: PrunedResource; secretName?: string; precheck?: string }[];
    leftOut: number;
  };
}

/** One row the exporter writes: its kind, its pruned resource, its Secret's name or the precheck that left it out. */
interface WrittenRow {
  readonly slug: string;
  readonly resource: PrunedResource;
  readonly secretName?: string;
  readonly precheck?: string;
}

/** The databases an export holds at most, so the rows are parsed in exports of this many. */
const EXPORT_DATABASES_MAX = 500;

/** Every kind the bundled packages declare, as declared. */
function declaredKinds(): ResourceKind[] {
  return publishedPackageEngineDeclarations().flatMap(
    (engine) => (engine.resourceDiscovery as { kinds: readonly ResourceKind[] } | undefined)?.kinds ?? [],
  );
}

/** A planted kind of neutral names stating every member the manifest validator admits together. */
const FULL_KIND = {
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
    kept: ["username", "dbname"],
    others: ["uri"],
    ownerLabel: "widgets.acme.example/owner",
    nameNormalized: true,
    supplied: { field: "supplied", required: ["username"] },
  },
  fields: [
    { id: "service", at: "/spec/serviceName", as: "serviceName" },
    { id: "supplied", at: "/spec/secretName", as: "reference" },
    { id: "tls", at: "/spec/tls", as: "boolean" },
    { id: "zones", at: "/spec/zones", each: "/name", as: "word63" },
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

/** A planted kind of neutral names stating only the members a kind must state. */
const PLAIN_KIND = {
  slug: "gadget",
  label: "Acme Gadget Operator",
  group: "gadgets.acme.example",
  version: "v1beta1",
  kind: "Gadget",
  plural: "gadgets",
  service: { name: "{name}-gadget" },
  secret: { type: "example.test/gadget-auth", name: "{name}-auth", kept: ["username"] },
};

/** A planted kind of neutral names whose resource without users has one user named after it. */
const DEFAULT_USER_KIND = {
  ...PLAIN_KIND,
  slug: "dial",
  label: "Acme Dial Operator",
  group: "dials.acme.example",
  kind: "Dial",
  plural: "dials",
  secret: { type: "example.test/dial-auth", name: "{name}-{user}", kept: ["username"] },
  users: { at: "/spec/users", name: "userName", defaultUser: true },
};

/**
 * Reads every planted resource of every kind of `declared` through the exporter's rows `exporterRows` and through
 * Studio's server under `catalog`, and parses every written row as an export under the same catalog.
 */
async function expectReadAlike(
  catalog: ReturnType<typeof composeServerCatalog>,
  exporterRows: readonly ExporterRow[],
  declared: readonly ResourceKind[],
): Promise<void> {
  const written: WrittenRow[] = [];
  await withCatalog(catalog, () => {
    const served = servedResourceKinds();
    expect([...served.kinds.keys()]).toEqual(declared.map((kind) => kind.slug).sort());
    for (const declaration of declared) {
      const kind = served.kinds.get(declaration.slug) as ServedResourceKind;
      const exporter = exporterRows.find((row) => row.slug === declaration.slug) as ExporterRow;
      let kindRows = 0;
      for (const item of oddResources(declaration)) {
        for (const candidate of exporter.expand(item).candidates) {
          kindRows += 1;
          written.push({ slug: declaration.slug, ...candidate });
          const reading = readPrunedResource(kind, candidate.resource);
          expect(reading.user).toBe(exporterUser(kind, candidate.resource));
          expect(reading.serviceName).toBe(exporter.serviceName(candidate.resource));
          // A row whose computed name the operator would normalize is written without a Secret name.
          if (candidate.secretName !== undefined) expect(reading.secretName).toBe(candidate.secretName);
        }
      }
      expect(kindRows).toBeGreaterThan(0);
    }

    // The export's parser reads each kind by the same served declaration, so it parses under the same catalog.
    for (let start = 0; start < written.length; start += EXPORT_DATABASES_MAX) {
      const chunk = written.slice(start, start + EXPORT_DATABASES_MAX);
      const databases = chunk.map((row) => ({
        kind: row.slug,
        resource: row.resource,
        secret:
          row.secretName === undefined
            ? { problem: row.precheck }
            : { name: row.secretName, problem: row.precheck ?? "not_found" },
      }));
      const text = JSON.stringify(kubernetesExport(Date.now(), { namespaces: [], databases: databases as never }));
      const parsed = parseKubernetesDiscoveryExport(text);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.value.databases.map((database) => database.resource)).toEqual(chunk.map((row) => row.resource));
    }
  });
}

/** The user the exporter wrote a row for: its pruned user's name, else the resource's for a kind with a default user. */
function exporterUser(kind: ServedResourceKind, resource: PrunedResource): string | null {
  if (kind.users === null) return null;
  let list: unknown = resource;
  for (const segment of kind.users.at.split("/").slice(1)) {
    list = (list as Record<string, unknown> | undefined)?.[segment];
  }
  const written = Array.isArray(list) ? (list[0] as { name?: unknown } | undefined)?.name : undefined;
  if (typeof written === "string") return written;
  return kind.users.defaultUser ? resource.metadata.name : null;
}

describe("the exporter and Studio read a declared kind alike", () => {
  test("the exporter and Studio read every planted resource of every declared kind alike", async () => {
    const { admitted, rows } = publishedPackagesAdmitted({ bundled: true });
    const catalog = composeServerCatalog(admitted, [], STUDIO_GRANT_REGISTER.withPackageRows(rows));
    await expectReadAlike(catalog, declaredExporterRows<ExporterRow>(), declaredKinds());
  });

  test("the exporter and Studio read every planted resource of a planted kind alike, with every member, none optional, or a default user", async () => {
    const kinds = [FULL_KIND, PLAIN_KIND, DEFAULT_USER_KIND];
    const manifest = admittedManifest(
      "acmetworeaders",
      withResourceDiscovery({ connection: "acmeResourceConnection", kinds }),
    );
    const planted = admittedFor("acme-two-readers", manifest, {
      bundled: true,
      directory: path.join(path.parse(process.cwd()).root, "never-read", "providers", "acme-two-readers"),
    });
    const bundled: BundledPackage = { name: planted.name, version: planted.version, manifest };
    const catalog = composeServerCatalog([planted], [], STUDIO_GRANT_REGISTER);
    const discovery = manifest.engines[0]?.resourceDiscovery;
    if (discovery === undefined) throw new Error("the planted engine states no resource discovery");
    const declared = discovery.kinds as readonly ResourceKind[];
    await expectReadAlike(catalog, declaredExporterRows<ExporterRow>([bundled]), declared);
  });
});
