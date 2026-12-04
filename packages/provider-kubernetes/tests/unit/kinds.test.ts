/**
 * The kind table of the tree, ported from Studio's legacy kinds test with its titles. The declared kinds and row
 * actions the legacy provider answered from `getCapabilities()` are the manifest's `objects.objectKinds` and
 * `objects.rowActions` now, so the titles about them read the manifest, held to the kind table here.
 */
import { describe, expect, test } from "bun:test";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { parseDiscovery } from "../../src/discovery";
import { QueryError } from "../../src/failures";
import {
  type BuiltInKind,
  BUILT_IN_API_GROUPS,
  builtInKind,
  CLUSTER_CONTAINER,
  CUSTOM_RESOURCES_KIND,
  KUBERNETES_KIND_TABLE,
  kindsForContainerName,
  objectNameOf,
  objectSegment,
} from "../../src/kinds";
import { CORE_DISCOVERY, GROUPS_DISCOVERY } from "../helpers/discovery";

const [engine] = manifestJson.engines;
const OBJECT_KINDS = engine.objects.objectKinds;
const ROW_ACTIONS = engine.objects.rowActions;

/** The tree's kind table, by Studio group, under a namespace and under Cluster. */
const NAMESPACED: Record<string, readonly string[]> = {
  workloads: [
    "pods",
    "deployments",
    "replicasets",
    "statefulsets",
    "daemonsets",
    "jobs",
    "cronjobs",
    "replicationcontrollers",
  ],
  config: [
    "configmaps",
    "secrets",
    "resourcequotas",
    "limitranges",
    "horizontalpodautoscalers",
    "poddisruptionbudgets",
    "leases",
  ],
  network: ["services", "endpoints", "endpointslices", "ingresses", "networkpolicies"],
  storage: ["persistentvolumeclaims"],
  "access-control": ["serviceaccounts", "roles", "rolebindings"],
  none: ["events"],
};
const CLUSTER: Record<string, readonly string[]> = {
  config: ["priorityclasses", "runtimeclasses", "mutatingwebhookconfigurations", "validatingwebhookconfigurations"],
  network: ["ingressclasses"],
  storage: ["persistentvolumes", "storageclasses"],
  "access-control": ["clusterroles", "clusterrolebindings"],
  none: ["nodes", "namespaces", "customresourcedefinitions"],
};

function byGroup(scope: "Namespaced" | "Cluster"): Record<string, string[]> {
  const grouped: Record<string, string[]> = {};
  for (const entry of KUBERNETES_KIND_TABLE.filter((candidate) => candidate.scope === scope)) {
    const key = entry.studioGroup?.id ?? "none";
    grouped[key] = [...(grouped[key] ?? []), entry.id];
  }
  return grouped;
}

describe("the kind table", () => {
  test("holds exactly the tree's kinds, in its Studio groups, under each scope", () => {
    expect(byGroup("Namespaced")).toEqual(NAMESPACED as Record<string, string[]>);
    expect(byGroup("Cluster")).toEqual(CLUSTER as Record<string, string[]>);
  });

  test("every built-in kind is served by the group and singular discovery lists for it", () => {
    const index = parseDiscovery(CORE_DISCOVERY, GROUPS_DISCOVERY);
    for (const entry of KUBERNETES_KIND_TABLE) {
      const served = index.resources.find(
        (candidate) => candidate.group === entry.group && candidate.resource === entry.id,
      );
      expect([entry.id, served?.singular, served?.namespaced]).toEqual([
        entry.id,
        entry.singular,
        entry.scope === "Namespaced",
      ]);
      expect(BUILT_IN_API_GROUPS.has(entry.group)).toBe(true);
    }
  });

  test("every kind is config with a YAML source and countIsListing, Custom Resources without a source", () => {
    for (const spec of OBJECT_KINDS.filter((candidate) => candidate.id !== CUSTOM_RESOURCES_KIND)) {
      expect([spec.role, spec.hasSource, spec.sourceLanguage, spec.countIsListing, spec.hasColumns]).toEqual([
        "config",
        true,
        "yaml",
        true,
        false,
      ]);
    }
    expect(OBJECT_KINDS.at(-1)).toEqual({
      id: "customresources",
      role: "config",
      label: "Custom Resource Type",
      labelPlural: "Custom Resources",
      hasSource: false,
      sourceLanguage: null,
      hasColumns: false,
      acceptsSourceEdits: false,
      childKinds: [],
      attachedTo: null,
      acceptsRowWrites: false,
      enumeratedBy: null,
      countIsListing: true,
      machineNames: null,
      group: null,
    });
  });

  test("only Secrets withhold their names from machine surfaces; Namespace names pass", () => {
    expect(OBJECT_KINDS.filter((spec) => spec.machineNames === "withheld").map((spec) => spec.id)).toEqual(["secrets"]);
  });

  test("the Studio groups travel on the declarations; the ungrouped kinds carry none", () => {
    expect(OBJECT_KINDS.find((spec) => spec.id === "pods")?.group).toEqual({
      id: "workloads",
      label: "Workloads",
    });
    expect(OBJECT_KINDS.find((spec) => spec.id === "nodes")?.group).toBeNull();
    expect(builtInKind("deployments")?.labelPlural).toBe("Deployments");
    expect(builtInKind(CUSTOM_RESOURCES_KIND)).toBeUndefined();
  });

  test("the manifest's kinds are the kind table's, in its order, with its labels and Studio groups, then Custom Resources", () => {
    expect(
      OBJECT_KINDS.map((spec) => [
        spec.id,
        spec.label,
        spec.labelPlural,
        spec.group?.id ?? null,
        spec.group?.label ?? null,
      ]),
    ).toEqual([
      ...KUBERNETES_KIND_TABLE.map((entry) => [
        entry.id,
        entry.label,
        entry.labelPlural,
        entry.studioGroup?.id ?? null,
        entry.studioGroup?.label ?? null,
      ]),
      [CUSTOM_RESOURCES_KIND, "Custom Resource Type", "Custom Resources", null, null],
    ]);
  });
});

describe("containers and kinds", () => {
  test("Cluster holds the cluster-scoped kinds, a namespace the namespaced ones, both Custom Resources", () => {
    const cluster = kindsForContainerName(CLUSTER_CONTAINER);
    const namespace = kindsForContainerName("shop");
    expect(cluster).toContain("nodes");
    expect(cluster).not.toContain("pods");
    expect(namespace).toContain("pods");
    expect(namespace).not.toContain("nodes");
    expect(cluster.at(-1)).toBe(CUSTOM_RESOURCES_KIND);
    expect(namespace.at(-1)).toBe(CUSTOM_RESOURCES_KIND);
    expect(cluster.length + namespace.length).toBe(KUBERNETES_KIND_TABLE.length + 2);
  });

  test("storageclasses is the one built-in kind whose Table printer decorates the Name cell", () => {
    // Measured on k3s v1.35.5: a Table GET with includeObject=Metadata of every listable built-in kind, the Name cell
    // against metadata.name; only a StorageClass's differs ("local-path (default)").
    expect(KUBERNETES_KIND_TABLE.filter((entry) => entry.decoratedName === true).map((entry) => entry.id)).toEqual([
      "storageclasses",
    ]);
  });

  test("a namespace named cluster is a namespace", () => {
    expect(kindsForContainerName("cluster")).toContain("pods");
  });
});

describe("row actions", () => {
  test("Describe on every built-in kind, Logs on pods, List on custom resource types", () => {
    expect(ROW_ACTIONS.map((action) => [action.id, action.label])).toEqual([
      ["describe", "Describe"],
      ["logs", "Logs"],
      ["list", "List"],
    ]);
    expect(ROW_ACTIONS[0].kinds).toEqual(KUBERNETES_KIND_TABLE.map((entry) => entry.id));
    expect(ROW_ACTIONS[1].kinds).toEqual(["pods"]);
    expect(ROW_ACTIONS[2].kinds).toEqual(["customresources"]);
  });

  test("exactly one action activates a row, Logs, and only on pods", () => {
    const activating = ROW_ACTIONS.filter((action) => action.activates === true);
    expect(activating.map((action) => [action.id, action.kinds])).toEqual([["logs", ["pods"]]]);
    // The action a click on a row runs is the activating action that names the row's kind.
    const activationFor = (kind: string) => activating.find((action) => action.kinds.includes(kind));
    expect(activationFor("pods")?.id).toBe("logs");
    for (const kind of ["deployments", "nodes", CUSTOM_RESOURCES_KIND]) expect(activationFor(kind)).toBeUndefined();
  });
});

describe("object segments", () => {
  const deployments = builtInKind("deployments") as BuiltInKind;
  test("carry the singular kind, and give the name back", () => {
    expect(objectSegment(deployments, "web")).toBe("deployment/web");
    expect(objectNameOf(deployments, "deployment/web")).toBe("web");
  });
  test("a prefix of another kind, a bare name and an empty name are refused before any URL", () => {
    for (const segment of ["pod/web", "web", "deployment/"]) {
      expect(() => objectNameOf(deployments, segment)).toThrow(QueryError);
    }
    expect(() => objectNameOf(deployments, "pod/web")).toThrow(
      "A Deployment object is addressed as deployment/<name>; this path names another kind, so nothing was sent.",
    );
  });
});
