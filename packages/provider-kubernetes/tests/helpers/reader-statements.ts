/**
 * The reader persona's console statements of the v1.35.5 capture set and what each grid must show, as Studio's live
 * evidence plan (tests/live/kubernetes-evidence-plan.ts at 6ca9c0593) held them, byte for byte: the integration test
 * runs each through the record over the capture. That plan was deleted with its capture script and the legacy
 * provider they drove, so this copy is where the statements live; Studio's end-to-end spec keeps the same text.
 */

/**
 * A fact of the sample data a grid must show: a cell whose text is exactly `cell`, or one whose text holds `within`.
 */
export type GridFact = { readonly cell: string } | { readonly within: string };

/**
 * One statement of every v1 command, each as the reader persona runs it in the namespace shop, and the two statements
 * the tree's Describe and Logs row actions write for the pod `crasher`, whose name the sample data fixes.
 */
export const READER_STATEMENTS: readonly string[] = Object.freeze([
  "kubectl get pods -n shop",
  "kubectl get pods -n shop -o wide",
  "kubectl get deployments -A",
  "kubectl get secrets -n shop --show-labels",
  "kubectl get secret k8s-marker-secret-name -n shop -o yaml",
  "kubectl get configmap shop-config -n shop -o json",
  "kubectl get pods -n shop -o name",
  "kubectl get widgets -n shop",
  "kubectl get pods -n shop -w --request-timeout=2s",
  "kubectl describe deployment/web -n shop",
  "kubectl describe secret k8s-marker-secret-name -n shop",
  "kubectl describe clusterrole system:aggregate-to-view",
  "kubectl describe pod/crasher -n shop",
  "kubectl logs pod/crasher -n shop --tail=50",
  "kubectl logs deploy/logger -n shop -c sidecar --tail=20",
  "kubectl logs job/migrate -n shop",
  "kubectl logs pod/crasher -n shop -p --tail=5",
  "kubectl top pod -n shop",
  "kubectl top node",
  "kubectl events -n shop --types=Warning",
  "kubectl api-resources",
  "kubectl api-versions",
  "kubectl explain deployment.spec.replicas",
  "kubectl auth can-i list secrets -n shop",
  "kubectl auth can-i --list -n shop",
  "kubectl auth whoami",
  "kubectl version",
]);

/**
 * What each reader statement's grid must show, a fact of the kit's sample data (tests/fixtures/docker/kubernetes/) or of
 * the cluster the set names, never a value read back from a capture. A `cell` fact is a whole cell (an object's name in
 * the NAME column); a `within` fact is a part of one. Each sits in the first rows a grid draws, so the browser sees it without scrolling.
 */
export const READER_STATEMENT_FACTS: Readonly<Record<string, GridFact>> = Object.freeze({
  "kubectl get pods -n shop": { cell: "crasher" },
  "kubectl get pods -n shop -o wide": { cell: "crasher" },
  "kubectl get deployments -A": { cell: "logger" },
  "kubectl get secrets -n shop --show-labels": { cell: "k8s-marker-secret-name" },
  "kubectl get secret k8s-marker-secret-name -n shop -o yaml": { within: "Opaque" },
  "kubectl get configmap shop-config -n shop -o json": { within: "FEATURE_FLAGS" },
  "kubectl get pods -n shop -o name": { cell: "pod/crasher" },
  "kubectl get widgets -n shop": { cell: "widget-a" },
  "kubectl get pods -n shop -w --request-timeout=2s": { cell: "crasher" },
  "kubectl describe deployment/web -n shop": { within: "Up-to-date" },
  "kubectl describe secret k8s-marker-secret-name -n shop": { within: "Opaque" },
  "kubectl describe clusterrole system:aggregate-to-view": { within: "kubernetes.io/bootstrapping" },
  "kubectl describe pod/crasher -n shop": { within: "Summary" },
  "kubectl logs pod/crasher -n shop --tail=50": { within: "starting crasher" },
  "kubectl logs deploy/logger -n shop -c sidecar --tail=20": { within: "sidecar tick" },
  "kubectl logs job/migrate -n shop": { within: "migrated 42 tables" },
  "kubectl logs pod/crasher -n shop -p --tail=5": { within: "starting crasher" },
  "kubectl top pod -n shop": { within: "logger" },
  "kubectl top node": { cell: "k3d-k8s-probe-server-0" },
  "kubectl events -n shop --types=Warning": { within: "BackOff" },
  "kubectl api-resources": { cell: "bindings" },
  "kubectl api-versions": { cell: "apps/v1" },
  "kubectl explain deployment.spec.replicas": { within: "integer" },
  "kubectl auth can-i list secrets -n shop": { cell: "yes" },
  "kubectl auth can-i --list -n shop": { within: "selfsubjectaccessreviews" },
  "kubectl auth whoami": { cell: "system:serviceaccount:probe-auth:reader" },
  "kubectl version": { within: "v1.35.5" },
});

/** Whether one row of a grid holds the fact, each cell read as text (an object cell as its JSON). */
export function gridShows(rows: readonly Record<string, unknown>[], fact: GridFact): boolean {
  return rows.some((row) =>
    Object.values(row).some((value) => {
      const text =
        typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
      return "cell" in fact ? text === fact.cell : text.includes(fact.within);
    }),
  );
}
