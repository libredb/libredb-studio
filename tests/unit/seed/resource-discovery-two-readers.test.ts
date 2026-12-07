/**
 * The two readers of a declared resource kind read every resource alike: the exporter (docker/discover-kubernetes.mjs,
 * `declaredKinds`), which expands a listed resource into rows and writes each row's pruned resource into the export,
 * and Studio's server (src/lib/seed/resource-discovery-kinds.ts), which reads the pruned resource back by the same
 * declaration. Each is written in its own language from the same rules, so this holds them together, permanently.
 *
 * The resources are the odd-value corpus (tests/helpers/kubernetes-discovery/odd-resources.ts), generated from each
 * kind the bundled packages declare, so a kind that reads a new path is planted there without a change here. For
 * every row the exporter writes, Studio reads the same user, the same Secret name and the same Service name, and the
 * export's parser admits the pruned resource as the exporter wrote it. The names are planted lower-case words and no
 * Secret value is read.
 */
import { describe, expect, test } from "bun:test";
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
import { kubernetesExport } from "../../helpers/kubernetes-discovery-fixture";
import { declaredExporterRows } from "../../helpers/kubernetes-discovery/declared-rows";
import { oddResources } from "../../helpers/kubernetes-discovery/odd-resources";
import { withCatalog } from "../../helpers/package-catalog";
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
    const exporterRows = declaredExporterRows<ExporterRow>();
    const written: WrittenRow[] = [];
    await withCatalog(catalog, () => {
      const served = servedResourceKinds();
      const declared = declaredKinds();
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
  });
});
