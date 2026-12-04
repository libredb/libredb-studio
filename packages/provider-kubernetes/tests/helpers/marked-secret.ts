/**
 * A Secret as the API server answers one, every value of it (data, stringData, the last-applied annotation and the
 * managed fields) carrying one marker, so a test can assert the marker reaches no surface.
 *
 * The marker is generated once per test process, base64 as a Secret's data holds it, so no commit carries a value
 * shaped like a Secret's: the legacy console helper wrote it as a literal.
 */
import { randomUUID } from "node:crypto";

/** The value every field of `markerSecret` carries. */
export const secretMarker = Buffer.from(`marker-${randomUUID()}`, "utf8").toString("base64");

/** A Secret named `name` in the namespace shop, its every value `secretMarker`. */
export function markerSecret(name = "db"): Record<string, unknown> {
  const value = secretMarker;
  return {
    kind: "Secret",
    apiVersion: "v1",
    metadata: {
      name,
      namespace: "shop",
      uid: "uid-secret",
      labels: { app: "web" },
      annotations: {
        "kubectl.kubernetes.io/last-applied-configuration": `{"data":{"password":"${secretMarker}"}}`,
        team: "payments",
      },
      managedFields: [{ manager: "kubectl", fieldsV1: { f: secretMarker } }],
    },
    type: "Opaque",
    data: { password: value },
    stringData: { token: value },
  };
}
