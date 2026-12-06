/**
 * Test Connection's warnings, in two parts, each answered where the legacy connect computed it.
 *
 * The open names two cautions by the ids the manifest declares, from what it reads anyway: `namespaces-capped` where
 * the namespace list held more than 1,000 namespaces, and `discovery-dropped` with the count of discovery entries left
 * out (`kubernetesOpenCautions`). A declared caution carries counts only.
 *
 * Test Connection's check answers the rest in the legacy warnings' own words (`kubernetesCheckCautions`), which a
 * declared caution cannot carry, since they name the Default namespace and quote a request's failure: the credential
 * warning, from six SelfSubjectAccessReviews of rights a read-only browser never needs, sent by the check alone and
 * never on an open, and the namespace notice, from the namespace list the open read. Each text is the package's own
 * sentence: a review that failed is quoted only as the package's own sentence for its failure, the server's refusal
 * (errors.ts), which names at most the status's reason, a word of letters, and never the server's message, or a
 * request that failed on the way, a timeout or a reset, in the sentence the package's transport failures carry
 * (transport-failures.ts); the Default namespace is a DNS-1123 label the connection's rules admitted. Legacy's connect
 * failed whole on a review that failed on the way; the check answers it as the could-not-check warning instead, since
 * the open has succeeded. A check whose call was stopped (its budget ran out or its session closed) raises the stop,
 * which is no review that failed, and so does an error that is no failure of the package's, whose words are not the
 * package's.
 *
 * Each review names its right by `resourceAttributes`, never by a `pods/exec` string as the resource or a name, which
 * the server would read as a resource of that name. The Secret list is asked twice, in the session namespace and at
 * cluster scope, because a namespaced grant and a cluster grant are different rights.
 */
import type { CheckCaution, OpenCaution } from "@libredb/provider-sdk/calls";
import type { ResourceIndex } from "./discovery";
import { KubernetesFailure } from "./failures";
import type { KubernetesSurface, NamespaceList } from "./objects";

/** One right the credential warning asks about, and how a sentence names it when it is held. */
interface CheckedRight {
  readonly attributes: (namespace: string) => Readonly<Record<string, string>>;
  readonly words: (namespace: string) => string;
}

export const CHECKED_RIGHTS: readonly CheckedRight[] = Object.freeze([
  {
    attributes: (namespace: string) => ({ verb: "create", resource: "pods", subresource: "exec", namespace }),
    words: (namespace: string) => `run commands in pods (create pods/exec in the namespace ${namespace})`,
  },
  {
    attributes: (namespace: string) => ({ verb: "get", resource: "pods", subresource: "exec", namespace }),
    words: (namespace: string) =>
      `open exec sessions on clusters before 1.35 (get pods/exec in the namespace ${namespace})`,
  },
  {
    attributes: () => ({ verb: "get", resource: "nodes", subresource: "proxy" }),
    words: () => "reach every node's kubelet API (get nodes/proxy)",
  },
  {
    attributes: () => ({ verb: "*", group: "*", resource: "*" }),
    words: () => "do anything to every resource (* on *)",
  },
  {
    attributes: (namespace: string) => ({ verb: "list", resource: "secrets", namespace }),
    words: (namespace: string) => `read every Secret value in the namespace ${namespace} (list secrets)`,
  },
  {
    attributes: () => ({ verb: "list", resource: "secrets" }),
    words: () => "read every Secret value in the cluster (list secrets)",
  },
]);

/** The request body of one review. */
export function accessReviewBody(attributes: Readonly<Record<string, string>>): Readonly<Record<string, unknown>> {
  return {
    apiVersion: "authorization.k8s.io/v1",
    kind: "SelfSubjectAccessReview",
    spec: { resourceAttributes: attributes },
  };
}

function allowed(body: unknown): boolean {
  if (typeof body !== "object" || body === null) return false;
  const status = (body as { readonly status?: unknown }).status;
  return typeof status === "object" && status !== null && (status as { readonly allowed?: unknown }).allowed === true;
}

/**
 * The credential warning, or none when the identity holds none of the six rights; the could-not-check warning where a
 * review failed, refused by the server or on the way, with that failure's sentence. A call that was stopped, and any
 * error that is no failure of the package's, is raised.
 */
async function credentialCaution(surface: KubernetesSurface): Promise<CheckCaution[]> {
  const namespace = surface.endpoint.defaultNamespace;
  let answers: unknown[];
  try {
    answers = await Promise.all(
      CHECKED_RIGHTS.map((right) =>
        surface.client.json(
          { op: "review", review: "selfsubjectaccessreviews", body: accessReviewBody(right.attributes(namespace)) },
          surface.call(),
        ),
      ),
    );
  } catch (error) {
    // A stopped call, its budget run out or its session closed, is no review that failed: it raises as itself.
    if (surface.call().signal.aborted) throw error;
    if (!(error instanceof KubernetesFailure)) throw error;
    return [
      { id: "rights-unchecked", text: `Studio could not check which rights this identity holds: ${error.message}` },
    ];
  }
  const held = CHECKED_RIGHTS.filter((_right, index) => allowed(answers[index])).map((right) => right.words(namespace));
  if (held.length === 0) return [];
  return [
    {
      id: "held-rights",
      text: `This connection's identity may ${held.join("; ")}. Studio stays read-only and never uses these rights, but a token bound to view or studio-reader is safer.`,
    },
  ];
}

/** The cautions an open names, in this order: the capped namespace list, then the dropped discovery entries. */
export function kubernetesOpenCautions(namespaces: NamespaceList, index: ResourceIndex): OpenCaution[] {
  const cautions: OpenCaution[] = [];
  if (namespaces.capped === true) cautions.push({ id: "namespaces-capped" });
  if (index.dropped > 0) cautions.push({ id: "discovery-dropped", values: { dropped: index.dropped } });
  return cautions;
}

/**
 * What Test Connection's check answers, in legacy's words and order: the credential warning, then the namespace notice
 * where the open's namespace list was refused.
 */
export async function kubernetesCheckCautions(
  surface: KubernetesSurface,
  namespaces: Pick<NamespaceList, "forbidden">,
): Promise<CheckCaution[]> {
  const cautions = await credentialCaution(surface);
  if (namespaces.forbidden)
    cautions.push({
      id: "namespaces-unlisted",
      text: `This identity may not list namespaces, so the tree shows the Default namespace (${surface.endpoint.defaultNamespace}) alone; list the others in the connection's Namespaces field.`,
    });
  return cautions;
}
