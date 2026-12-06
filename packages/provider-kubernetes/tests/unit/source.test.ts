/**
 * The YAML view of a built-in object, ported from Studio's legacy source test with its titles, and the redaction rules
 * of the view held through it: a Secret's data and stringData never reach it, and an annotation that carries a copy of
 * the applied Secret is redacted as the last-applied one is. Every Secret value is generated at run time, where the
 * legacy test wrote a base64 literal.
 */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { parse } from "yaml";
import { REMOVED_ANNOTATION_VALUE } from "../../src/redaction";
import { readKubernetesSource } from "../../src/source";
import { fakeCluster, testSurface } from "../helpers/cluster";
import { discoveryList } from "../helpers/discovery";

const DEPLOYMENT = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web", namespace: "shop", labels: { app: "web" }, managedFields: [{ manager: "kubectl" }] },
  spec: { replicas: 2 },
};
/** A Secret's data value as the server answers it, base64, generated. */
const value = Buffer.from(`marker-${randomUUID()}`, "utf8").toString("base64");
const SECRET = {
  apiVersion: "v1",
  kind: "Secret",
  metadata: {
    name: "db",
    namespace: "shop",
    annotations: { "kubectl.kubernetes.io/last-applied-configuration": `{"data":{"password":"${value}"}}` },
  },
  type: "Opaque",
  data: { password: value },
};

describe("readKubernetesSource", () => {
  test("one GET as JSON, written as YAML without managedFields", async () => {
    const { surface, transport } = testSurface(
      fakeCluster({ objects: { "/apis/apps/v1/namespaces/shop/deployments/web": DEPLOYMENT } }),
    );
    const document = await readKubernetesSource(surface, ["shop", "deployment/web"], "deployments");
    expect(document.path).toEqual(["shop", "deployment/web"]);
    const [part] = document.parts;
    expect(part).toMatchObject({ id: "yaml", label: "YAML", language: "yaml", form: "complete", origin: "rendered" });
    const text = (part as { readonly text: string }).text;
    expect(parse(text)).toEqual({
      ...DEPLOYMENT,
      metadata: { name: "web", namespace: "shop", labels: { app: "web" } },
    });
    expect(transport.calls.at(-1)?.method).toBe("GET /apis/apps/v1/namespaces/shop/deployments/web");
    expect(transport.requests.at(-1)?.headers).toEqual({ accept: "application/json" });
  });

  test("a Secret's view has no value and no last-applied annotation, and is marked partial", async () => {
    const { surface } = testSurface(fakeCluster({ objects: { "/api/v1/namespaces/shop/secrets/db": SECRET } }));
    const document = await readKubernetesSource(surface, ["shop", "secret/db"], "secrets");
    const part = document.parts[0] as { readonly text: string; readonly form: string };
    expect(part.form).toBe("partial");
    expect(part.text).not.toContain(value);
    expect(part.text).not.toContain("last-applied-configuration");
    expect(parse(part.text)).toEqual({
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "db", namespace: "shop", annotations: {} },
      type: "Opaque",
    });
  });

  test("a cluster-scoped object is read with no namespace, and a caller's bound marks the cut", async () => {
    const { surface, transport } = testSurface(
      fakeCluster({
        objects: {
          "/apis/rbac.authorization.k8s.io/v1/clusterroles/system:aggregate-to-view": {
            kind: "ClusterRole",
            rules: [],
          },
        },
      }),
    );
    const document = await readKubernetesSource(
      surface,
      ["Cluster", "clusterrole/system:aggregate-to-view"],
      "clusterroles",
      5,
    );
    expect(transport.calls.at(-1)?.method).toBe(
      "GET /apis/rbac.authorization.k8s.io/v1/clusterroles/system:aggregate-to-view",
    );
    expect(document.parts[0]).toMatchObject({ text: "kind:", truncated: { limit: 5 } });
  });

  test("a kind the server does not serve, a missing object and a wrong prefix answer their sentences", async () => {
    const unserved = testSurface(fakeCluster({ groups: discoveryList([]) }));
    await expect(readKubernetesSource(unserved.surface, ["shop", "deployment/web"], "deployments")).rejects.toThrow(
      "This server does not serve Deployments",
    );
    const missing = testSurface(fakeCluster());
    await expect(readKubernetesSource(missing.surface, ["shop", "pod/gone"], "pods")).rejects.toThrow(
      "pod/gone was not found in the namespace shop (404 Not Found).",
    );
    const clusterMissing = testSurface(fakeCluster());
    await expect(readKubernetesSource(clusterMissing.surface, ["Cluster", "node/gone"], "nodes")).rejects.toThrow(
      "node/gone was not found in the cluster (404 Not Found).",
    );
    const refused = testSurface(fakeCluster({ forbidden: ["/api/v1/namespaces/shop/secrets/db"] }));
    await expect(readKubernetesSource(refused.surface, ["shop", "secret/db"], "secrets")).rejects.toThrow(
      "(403 Forbidden)",
    );
    await expect(readKubernetesSource(missing.surface, ["shop", "pod/web"], "deployments")).rejects.toThrow(
      "addressed as deployment/<name>",
    );
  });
});

describe("the YAML view's redaction", () => {
  /** The YAML view of the Secret `body`, served at the namespace shop's db. */
  async function secretView(body: unknown): Promise<string> {
    const { surface } = testSurface(fakeCluster({ objects: { "/api/v1/namespaces/shop/secrets/db": body } }));
    const document = await readKubernetesSource(surface, ["shop", "secret/db"], "secrets");
    return (document.parts[0] as { readonly text: string }).text;
  }

  test("a Secret's data and stringData reach the YAML view neither as keys nor as values", async () => {
    const plain = `marker-${randomUUID()}`;
    const text = await secretView({ ...SECRET, stringData: { password: plain } });
    expect(text).not.toContain(value);
    expect(text).not.toContain(plain);
    const view = parse(text) as Record<string, unknown>;
    expect("data" in view).toBe(false);
    expect("stringData" in view).toBe(false);
  });

  test("an annotation that carries a copy of the applied Secret is redacted in the YAML view as the last-applied one is", async () => {
    const copy = JSON.stringify({ data: { password: value } });
    const text = await secretView({
      ...SECRET,
      metadata: {
        ...SECRET.metadata,
        annotations: { ...SECRET.metadata.annotations, "kapp.k14s.io/original": copy, team: "shop" },
      },
    });
    expect(text).not.toContain(value);
    expect((parse(text) as { metadata: { annotations: unknown } }).metadata.annotations).toEqual({
      "kapp.k14s.io/original": REMOVED_ANNOTATION_VALUE,
      team: "shop",
    });
  });
});
