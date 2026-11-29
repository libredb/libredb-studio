import { unconnectedWithoutUser } from "../unconnected-connection";
import type { EngineCensus } from "./index";

/** kubernetes's census expectations; tests/helpers/engine-census/index.ts states what each key holds. */
export const census = {
  // UNCONNECTED without a user, which core refuses: the constructor validates nothing and opens nothing; the fields are
  // read at connect, which no census reaches.
  connection: unconnectedWithoutUser("kubernetes"),
  // Every Kubernetes kind is config with a YAML source and no columns: a click opens the YAML.
  columnKinds: [],
  // Every built-in Kubernetes kind has a YAML source; the Custom Resources kind, whose rows are types, has none.
  sourceDeclarations: [
    "pods/yaml",
    "deployments/yaml",
    "replicasets/yaml",
    "statefulsets/yaml",
    "daemonsets/yaml",
    "jobs/yaml",
    "cronjobs/yaml",
    "replicationcontrollers/yaml",
    "configmaps/yaml",
    "secrets/yaml",
    "resourcequotas/yaml",
    "limitranges/yaml",
    "horizontalpodautoscalers/yaml",
    "poddisruptionbudgets/yaml",
    "leases/yaml",
    "services/yaml",
    "endpoints/yaml",
    "endpointslices/yaml",
    "ingresses/yaml",
    "networkpolicies/yaml",
    "persistentvolumeclaims/yaml",
    "serviceaccounts/yaml",
    "roles/yaml",
    "rolebindings/yaml",
    "events/yaml",
    "priorityclasses/yaml",
    "runtimeclasses/yaml",
    "mutatingwebhookconfigurations/yaml",
    "validatingwebhookconfigurations/yaml",
    "ingressclasses/yaml",
    "persistentvolumes/yaml",
    "storageclasses/yaml",
    "clusterroles/yaml",
    "clusterrolebindings/yaml",
    "nodes/yaml",
    "namespaces/yaml",
    "customresourcedefinitions/yaml",
  ],
  implementsReadObjectSource: true,
  declaredKindCount: 38,
  keyBrowserKind: null,
  containerPathShapes: "exact",
  maintenanceSurface: { tabs: "", tree: "", outsideMaintenanceType: "" },
  // The list form of a single-type get, through the provider's own paging line (console/paging.ts).
  resultPagination: true,
  testDataOffered: false,
  readOnlyEnforcedBefore: true,
  agentCredentialRefusal: null,
  sendsStatementsToModel: false,
} satisfies EngineCensus;
