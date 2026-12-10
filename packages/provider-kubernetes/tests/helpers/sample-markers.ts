/**
 * The fake values the test cluster kit's sample data plants (tests/fixtures/docker/kubernetes/sample.yaml), as literal
 * text, so the kit's test (tests/unit/live-environment.test.ts) can hold the sample to every marker the captures and
 * Studio's end-to-end spec look for. The Secret markers sit in the namespaces shop and restricted, which the capture
 * scrub keeps as captured (`KUBERNETES_PLANTED_NAMESPACES`).
 *
 * Studio's legacy marker helper, moved with the kit; its end-to-end spec keeps the same table
 * (e2e/helpers/kubernetes-markers.ts). The package's own tests plant generated values instead (markers.ts).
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

/** The namespaces whose Secrets hold planted markers; every other Secret is emptied by the fixture scrub. */
export const KUBERNETES_PLANTED_NAMESPACES: readonly string[] = Object.freeze(["shop", "restricted"]);
