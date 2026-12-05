/**
 * The planted values a test asserts a machine surface never carries, one per value rule of the agent's masking: a
 * Secret's value (marked-secret.ts's marker), a Secret's name and key, a ConfigMap's value and key, an env value, and
 * a label's and an annotation's key and value.
 *
 * The provider half of Studio's legacy marker helper, whose values tests/fixtures/docker/kubernetes/sample.yaml plants
 * in the live cluster: here each is generated once per test process, so no commit carries a value shaped like a
 * credential.
 */
import { randomUUID } from "node:crypto";
import { secretMarker } from "./marked-secret";

/** A marker of `role`, unique to this test process. */
function planted(role: string): string {
  return `k8s-marker-${role}-${randomUUID()}`;
}

export const KUBERNETES_SAMPLE_MARKERS = Object.freeze({
  secretValue: secretMarker,
  secretName: planted("secret-name"),
  configMapValue: planted("configmap-value"),
  envValue: planted("env-value"),
  labelValue: planted("label-value"),
  annotationValue: planted("annotation-value"),
  /** Keys are planted too: a ConfigMap or Secret key, a label key and an annotation key. */
  configMapKey: planted("cm-entry"),
  secretKey: planted("secret-entry"),
  labelKey: `libredb.dev/${planted("label-name")}`,
  annotationKey: `libredb.dev/${planted("annotation-name")}`,
});
