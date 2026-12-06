/**
 * The YAML view of a built-in object: one GET of the object as JSON, redacted (a Secret's data and stringData, every
 * annotation of a Secret that could hold its values, the last-applied one included, and `managedFields` of every
 * object, redaction.ts), then written as YAML by the package. The server's own YAML rendering is never asked for, so
 * nothing reaches the view before redaction has run. The view only writes YAML (`stringify`): it parses no YAML text.
 */
import { applySourceBound, type ObjectSourceDocument } from "@libredb/provider-sdk/calls";
import { stringify } from "yaml";
import { findResource, withTypeRefresh } from "./discovery";
import { KubernetesRequestError, notServedSentence } from "./errors";
import { QueryError } from "./failures";
import { CLUSTER_CONTAINER } from "./kinds";
import { type KubernetesSurface, objectAddress } from "./objects";
import { readsSecrets, redactResponse } from "./redaction";

export async function readKubernetesSource(
  surface: KubernetesSurface,
  path: readonly string[],
  kind: string,
  limit?: number,
): Promise<ObjectSourceDocument> {
  const { container, entry, name } = objectAddress(path, kind);
  return withTypeRefresh(surface.discovery, async (index) => {
    const served = findResource(index, entry.group, entry.id);
    if (served === undefined || !served.verbs.includes("get"))
      throw new QueryError(notServedSentence(entry.labelPlural, { resource: entry.id, group: entry.group }));
    const body = await surface.client
      .json(
        { op: "get", target: served, ...(container === CLUSTER_CONTAINER ? {} : { namespace: container }), name },
        surface.call(),
      )
      .catch((error: unknown) => {
        // A missing object is named by its stored segment (`pod/web`), the address the tree and the caller hold.
        if (!(error instanceof KubernetesRequestError) || error.status !== 404 || error.typeMissing) throw error;
        const where = container === CLUSTER_CONTAINER ? "in the cluster" : `in the namespace ${container}`;
        throw new KubernetesRequestError(
          `${path[1]} was not found ${where} (404 Not Found).`,
          404,
          error.reason,
          false,
        );
      });
    const text = stringify(redactResponse(served, body), { aliasDuplicateObjects: false, lineWidth: 0 });
    const bounded = applySourceBound(text, limit);
    return {
      path: [...path],
      kind,
      parts: [
        {
          id: "yaml",
          label: "YAML",
          text: bounded.text,
          language: "yaml",
          // A Secret's view has its values removed, so it is never the whole object.
          form: readsSecrets(served) ? "partial" : "complete",
          origin: "rendered",
          ...(bounded.truncated === undefined ? {} : { truncated: bounded.truncated }),
        },
      ],
    };
  });
}
