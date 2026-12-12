/**
 * The fake values the Kubernetes provider package's test cluster plants
 * (libredb-studio-plugins/providers/kubernetes/tests/fixtures/docker/kubernetes/sample.yaml), and so the package's captures hold, so
 * the end-to-end spec can assert where each one must never appear: a Secret value on no surface at all. The package
 * holds the same table for its kit's test (libredb-studio-plugins/providers/kubernetes/tests/helpers/sample-markers.ts); e2e reaches
 * no package by path, so this copy stays beside the spec.
 */
export const KUBERNETES_SAMPLE_MARKERS = Object.freeze({
  secretValue: "k8s-marker-secret-value-3d9a",
  secretName: "k8s-marker-secret-name",
  configMapValue: "k8s-marker-configmap-value-71c4",
  envValue: "k8s-marker-env-value-0b52",
  labelValue: "k8s-marker-label-value",
  annotationValue: "k8s-marker-annotation-value-c8e1",
  /** Keys are secrets too: no ConfigMap or Secret key, and no label or annotation on one, reaches a machine surface. */
  configMapKey: "k8s-marker-cm-entry-9a4f",
  secretKey: "k8s-marker-secret-entry-5e21",
  labelKey: "libredb.dev/k8s-marker-label-name-2c6d",
  annotationKey: "libredb.dev/k8s-marker-annotation-name-8e0b",
  /** A credential passed on a container's command line, which machine output must never carry. */
  argsValue: "k8s-marker-args-value-4f1d",
  /** A probe's HTTP header value, an Authorization header in the sample, which machine output must never carry. */
  headerValue: "k8s-marker-header-value-9b3e",
});
