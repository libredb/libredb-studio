import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import type { ServerRequestWriter, ServerRowActionWriter } from "@/hooks/use-tab-manager";
import { appFetch } from "@/lib/config/base-path";
import type { DatabaseConnection } from "@/lib/types";

/**
 * Posts `body` to `POST /api/db/objects/request` and answers the text the route wrote. Rejects with the route's
 * sentence where it refused, with the status where it answered no sentence, and where its body holds no text.
 */
async function requestedText(body: Record<string, unknown>): Promise<string> {
  const response = await appFetch("/api/db/objects/request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = (await response.json()) as { readonly error?: unknown; readonly text?: unknown };
  if (!response.ok) {
    throw new Error(
      typeof answer.error === "string" ? answer.error : `The object request failed with HTTP ${response.status}`,
    );
  }
  if (typeof answer.text !== "string") throw new Error("The object request answered no text.");
  return answer.text;
}

/**
 * The standalone shell's `writeServerRequest` for `connection`: posts the connection's payload (`buildConnectionPayload`,
 * a managed seed by id and anything else in full, as every db route is called), the request form, the object's path,
 * its columns, `namesKey: true` where the path names one key, and the object's `readRanges` where the scope states
 * them, to `POST /api/db/objects/request`, and answers the text the route wrote. It posts no read-only mode: the route
 * reads that from the connection it serves. Each column is posted as
 * its name and type alone, the record the route reads, since a column the tree holds carries more members at run time. Rejects with the route's sentence where it
 * refused, with the status where it answered no sentence, and where its body holds no text.
 */
export function httpServerRequestWriter(connection: DatabaseConnection): ServerRequestWriter {
  return (form, path, columns, scope) =>
    requestedText({
      ...buildConnectionPayload(connection),
      form,
      path,
      columns: columns.map(({ name, type }) => ({ name, type })),
      ...(scope.namesKey ? { namesKey: true } : {}),
      ...(scope.readRanges === undefined ? {} : { readRanges: scope.readRanges }),
    });
}

/**
 * The standalone shell's `writeServerRowAction` for `connection`: posts the connection's payload, the `rowAction` form,
 * the object's path, the action's id as `action` and the object's kind as `kind` to `POST /api/db/objects/request`,
 * and answers the text the route wrote. It posts no columns, key mark or read-only mode: a row action is written from
 * the path, the action and the kind, and the route reads the mode from the connection it serves. Rejects as
 * `httpServerRequestWriter` does.
 */
export function httpServerRowActionWriter(connection: DatabaseConnection): ServerRowActionWriter {
  return (path, action) =>
    requestedText({
      ...buildConnectionPayload(connection),
      form: "rowAction",
      path,
      action: action.id,
      kind: action.kind,
    });
}
