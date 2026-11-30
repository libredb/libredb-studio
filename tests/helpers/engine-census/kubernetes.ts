import { importKubeconfig } from "@/lib/kubernetes/kubeconfig-import";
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
  // One kubectl statement: the dialect's record withholds the action, and a Kubernetes kind has no row count.
  tableCount: null,
  migrationColumnGrammar: null,
  foreignKeyGrammar: "engine-has-no-foreign-key",
  modifiedColumn: { reason: "and Studio writes none, so there is no column definition to change" },
  transactionWrapper: false, // one kubectl statement, not SQL text (`readsSqlText: false`), and no table DDL to wrap (the module's `tableDdl: "refused"`)
  // One kubectl statement, not SQL: no SQL grammar is established for it, and none is read.
  grammarCoverage: "default",
  // A kubectl statement is words split by POSIX shell rules, not SQL text.
  sqlTextCoverage: false,
  // No kind declares `acceptsRowWrites` or `acceptsSourceEdits`: this version reads a cluster and never writes to it,
  // which docs/providers/kubernetes.md names.
  editableKinds: [],
  cancelsStatements: true,
  egressGuarded: true,
  resultPaginationCase: { pagedStatement: "kubectl get pods -n app" },
  containerPathCaller: "src/lib/db/providers/platform/kubernetes/objects.ts",
  budgetSentenceFiles: [
    "src/lib/db/providers/platform/kubernetes/machine-read.ts",
    "src/lib/db/providers/platform/kubernetes/console/describe.ts",
    "src/lib/db/providers/platform/kubernetes/console/events.ts",
    "src/lib/db/providers/platform/kubernetes/console/get-documents.ts",
    "src/lib/db/providers/platform/kubernetes/console/logs.ts",
  ],
  createTable: null,
  scriptReadingClass: null,
  keyScan: false,
  objectModelVariants: { "server level": "same", "agent profile": "same" },
  agentDialect: null,
  inlineEditTypeNames: "shared words",
  exportStandsAlone: "none",
  namedFunctions: { importer: importKubeconfig },
  connectionStringToggle: false,
  agentBoundaryFiles: ["src/lib/db/providers/platform/kubernetes/agent-readings.ts"],
} satisfies EngineCensus;
