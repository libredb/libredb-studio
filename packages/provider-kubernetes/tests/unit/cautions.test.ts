/**
 * Test Connection's warnings: the six SelfSubjectAccessReviews of rights a read-only browser never needs and the
 * namespace notice, which Test Connection's check answers in legacy's words, and the capped namespace list and the
 * count of discovery entries left out, which the open names by the ids the manifest declares.
 *
 * The legacy connect-warnings test's titles, each read as Test Connection shows them: the open's declared cautions
 * with their counts, then the check's texts. Their words are legacy's byte for byte; the order differs only where
 * one test holds a declared caution and a checked one together, an answer change of the port.
 */
import { describe, expect, test } from "bun:test";
import { cautionText, checkOpenCautions } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { accessReviewBody, CHECKED_RIGHTS, kubernetesCheckCautions, kubernetesOpenCautions } from "../../src/cautions";
import type { ResourceIndex } from "../../src/discovery";
import { QueryError } from "../../src/failures";
import { type KubernetesSurface, listNamespaces } from "../../src/objects";
import { KUBERNETES_FAILURES } from "../../src/transport-failures";
import { fakeCluster, manyRows, testSurface } from "../helpers/cluster";
import { statusAnswer } from "../helpers/transport";

const INDEX = { resources: [], groupVersions: [], dropped: 0 };
const REVIEW = "POST /apis/authorization.k8s.io/v1/selfsubjectaccessreviews";
const [engine] = (manifestJson as unknown as ProviderManifest).engines;

/** Test Connection's warnings of one open and its check, in the order Studio shows them, each as its message. */
async function kubernetesConnectWarnings(
  surface: KubernetesSurface,
  index: ResourceIndex,
): Promise<{ readonly message: string }[]> {
  const namespaces = await listNamespaces(surface);
  const read = checkOpenCautions(engine?.cautions, kubernetesOpenCautions(namespaces, index));
  if (read.kind !== "named") throw new Error(`the cautions were refused: ${JSON.stringify(read.refusals)}`);
  const checked = await kubernetesCheckCautions(surface, namespaces);
  return [
    ...read.named.map((named) => ({ message: cautionText(named) })),
    ...checked.map((caution) => ({ message: caution.text })),
  ];
}

describe("the six access reviews", () => {
  test("are sent byte for byte as these bodies, in this order", async () => {
    const { surface, transport } = testSurface(fakeCluster({ lists: { "/api/v1/namespaces": [] } }), {
      database: "shop",
    });
    await kubernetesConnectWarnings(surface, INDEX);
    const bodies = transport.calls.filter((entry) => entry.method === REVIEW).map((entry) => entry.args?.[0]);
    expect(bodies).toEqual([
      '{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","spec":{"resourceAttributes":{"verb":"create","resource":"pods","subresource":"exec","namespace":"shop"}}}',
      '{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","spec":{"resourceAttributes":{"verb":"get","resource":"pods","subresource":"exec","namespace":"shop"}}}',
      '{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","spec":{"resourceAttributes":{"verb":"get","resource":"nodes","subresource":"proxy"}}}',
      '{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","spec":{"resourceAttributes":{"verb":"*","group":"*","resource":"*"}}}',
      '{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","spec":{"resourceAttributes":{"verb":"list","resource":"secrets","namespace":"shop"}}}',
      '{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","spec":{"resourceAttributes":{"verb":"list","resource":"secrets"}}}',
    ]);
    expect(CHECKED_RIGHTS).toHaveLength(6);
    expect(accessReviewBody({ verb: "get" })).toEqual({
      apiVersion: "authorization.k8s.io/v1",
      kind: "SelfSubjectAccessReview",
      spec: { resourceAttributes: { verb: "get" } },
    });
  });
});

describe("kubernetesConnectWarnings", () => {
  test("a view token holds none of the rights and gets no warning", async () => {
    const { surface } = testSurface(fakeCluster({ lists: { "/api/v1/namespaces": [] } }));
    expect(await kubernetesConnectWarnings(surface, INDEX)).toEqual([]);
  });

  test("a cluster-admin token is told every right it holds, in one warning", async () => {
    const { surface } = testSurface(fakeCluster({ lists: { "/api/v1/namespaces": [] }, allows: () => true }));
    expect(await kubernetesConnectWarnings(surface, INDEX)).toEqual([
      {
        message:
          "This connection's identity may run commands in pods (create pods/exec in the namespace default); open exec sessions on clusters before 1.35 (get pods/exec in the namespace default); reach every node's kubelet API (get nodes/proxy); do anything to every resource (* on *); read every Secret value in the namespace default (list secrets); read every Secret value in the cluster (list secrets). Studio stays read-only and never uses these rights, but a token bound to view or studio-reader is safer.",
      },
    ]);
  });

  test("a namespace edit token is told the namespace rights only", async () => {
    const { surface } = testSurface(
      fakeCluster({ lists: { "/api/v1/namespaces": [] }, allows: (attributes) => attributes.namespace === "shop" }),
      { database: "shop" },
    );
    const [warning] = await kubernetesConnectWarnings(surface, INDEX);
    expect(warning?.message).toContain("create pods/exec in the namespace shop");
    expect(warning?.message).not.toContain("nodes/proxy");
    expect(warning?.message).not.toContain("in the cluster (list secrets)");
  });

  test("a namespace-bound identity gets the namespace notice; with the Namespaces field it does not", async () => {
    const bound = testSurface(fakeCluster({ forbidden: ["/api/v1/namespaces"] }), { database: "shop" });
    expect(await kubernetesConnectWarnings(bound.surface, INDEX)).toEqual([
      {
        message:
          "This identity may not list namespaces, so the tree shows the Default namespace (shop) alone; list the others in the connection's Namespaces field.",
      },
    ]);
    const listed = testSurface(fakeCluster({ forbidden: ["/api/v1/namespaces"] }), {
      database: "shop",
      namespaces: "shop",
    });
    expect(await kubernetesConnectWarnings(listed.surface, INDEX)).toEqual([]);
  });

  test("a cluster with more than 1,000 namespaces gets the notice that points to the Namespaces field", async () => {
    const { surface } = testSurface(fakeCluster({ lists: { "/api/v1/namespaces": manyRows("ns", 1_001) } }));
    expect(await kubernetesConnectWarnings(surface, INDEX)).toEqual([
      {
        message:
          "This cluster lists more than 1,000 namespaces, so the tree shows the first 1,000; list the ones to show in the connection's Namespaces field.",
      },
    ]);
  });

  test("dropped discovery entries are counted in a warning", async () => {
    const { surface } = testSurface(fakeCluster({ lists: { "/api/v1/namespaces": [] } }));
    expect(await kubernetesConnectWarnings(surface, { ...INDEX, dropped: 1 })).toEqual([
      {
        message:
          "Discovery listed 1 entry Studio could not read as a resource type; it is left out of the console and the Custom Resources folder.",
      },
    ]);
    expect((await kubernetesConnectWarnings(surface, { ...INDEX, dropped: 3 }))[0]?.message).toContain("3 entries");
  });

  test("a review the server refuses becomes a warning; a body without status is no right; other errors raise", async () => {
    const refused = testSurface((request, line) =>
      line === REVIEW
        ? statusAnswer(403, "Forbidden")
        : fakeCluster({ lists: { "/api/v1/namespaces": [] } })(request, line),
    );
    expect(await kubernetesConnectWarnings(refused.surface, INDEX)).toEqual([
      {
        message:
          "Studio could not check which rights this identity holds: This connection's identity may not create selfsubjectaccessreviews.authorization.k8s.io in the cluster (403 Forbidden).",
      },
    ]);
    const bare = testSurface((request, line) =>
      line === REVIEW
        ? { status: 201, contentType: "application/json", retryAfter: null, text: "null" }
        : fakeCluster({ lists: { "/api/v1/namespaces": [] } })(request, line),
    );
    expect(await kubernetesConnectWarnings(bare.surface, INDEX)).toEqual([]);
    // A review that fails on the way is the package's failure, answered in its own sentence, where legacy's connect
    // raised it; an error that is no failure of the package's carries no words of the package's and is raised.
    const onTheWay = testSurface((request, line) => {
      if (line === REVIEW) throw new QueryError("reset");
      return fakeCluster({ lists: { "/api/v1/namespaces": [] } })(request, line);
    });
    expect(await kubernetesConnectWarnings(onTheWay.surface, INDEX)).toEqual([
      { message: "Studio could not check which rights this identity holds: reset" },
    ]);
    const broken = testSurface((request, line) => {
      if (line === REVIEW) throw new Error("reset");
      return fakeCluster({ lists: { "/api/v1/namespaces": [] } })(request, line);
    });
    await expect(kubernetesConnectWarnings(broken.surface, INDEX)).rejects.toThrow("reset");
  });

  test("a check whose call is stopped raises the stop, never the could-not-check warning", async () => {
    // The check's call stops when its budget runs out or its session closes; the SDK's transport then fails each
    // request it holds as aborted. That is no review that failed: the check raises the stop as itself.
    const stop = new AbortController();
    const stopped = KUBERNETES_FAILURES.failure("aborted", "The request was cancelled");
    const { surface } = testSurface((request, line) => {
      if (line !== REVIEW) return fakeCluster({ lists: { "/api/v1/namespaces": [] } })(request, line);
      stop.abort();
      throw stopped;
    });
    const checked: KubernetesSurface = { ...surface, call: () => ({ ...surface.call(), signal: stop.signal }) };
    let raised: unknown;
    try {
      await kubernetesCheckCautions(checked, { forbidden: false });
    } catch (error) {
      raised = error;
    }
    expect(raised).toBe(stopped);
  });

  test.each([
    ["a status without allowed", { status: {} }],
    ["allowed as text", { status: { allowed: "true" } }],
    ["allowed as a number", { status: { allowed: 1 } }],
  ])("a review answers a right only where its status says allowed is true, not with %s", async (_label, body) => {
    const { surface } = testSurface((request, line) =>
      line === REVIEW
        ? { status: 201, contentType: "application/json", retryAfter: null, text: JSON.stringify(body) }
        : fakeCluster({ lists: { "/api/v1/namespaces": [] } })(request, line),
    );
    expect(await kubernetesConnectWarnings(surface, INDEX)).toEqual([]);
  });

  test("the open names the capped list, then the dropped entries; the check the rights, then the namespace notice", async () => {
    const forbidden = testSurface(
      fakeCluster({ forbidden: ["/api/v1/namespaces"], allows: (attributes) => attributes.resource === "secrets" }),
      { database: "shop" },
    );
    const namespaces = await listNamespaces(forbidden.surface);
    expect(kubernetesOpenCautions(namespaces, { ...INDEX, dropped: 2 })).toEqual([
      { id: "discovery-dropped", values: { dropped: 2 } },
    ]);
    expect((await kubernetesCheckCautions(forbidden.surface, namespaces)).map((caution) => caution.id)).toEqual([
      "held-rights",
      "namespaces-unlisted",
    ]);
    const capped = testSurface(fakeCluster({ lists: { "/api/v1/namespaces": manyRows("ns", 1_001) } }));
    expect(kubernetesOpenCautions(await listNamespaces(capped.surface), { ...INDEX, dropped: 1 })).toEqual([
      { id: "namespaces-capped" },
      { id: "discovery-dropped", values: { dropped: 1 } },
    ]);
  });

  test("every caution the open can name is one the manifest declares, and each declared caution is named", () => {
    expect(engine?.cautions?.map((caution) => caution.id)).toEqual(["namespaces-capped", "discovery-dropped"]);
  });
});
