import { buildConnectionPayload } from "@/hooks/use-connection-payload";
import type { ServerRequestWriter } from "@/hooks/use-tab-manager";
import { appFetch } from "@/lib/config/base-path";
import type { DatabaseConnection } from "@/lib/types";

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
  return async (form, path, columns, scope) => {
    const response = await appFetch("/api/db/objects/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...buildConnectionPayload(connection),
        form,
        path,
        columns: columns.map(({ name, type }) => ({ name, type })),
        ...(scope.namesKey ? { namesKey: true } : {}),
        ...(scope.readRanges === undefined ? {} : { readRanges: scope.readRanges }),
      }),
    });
    const body = (await response.json()) as { readonly error?: unknown; readonly text?: unknown };
    if (!response.ok) {
      throw new Error(
        typeof body.error === "string" ? body.error : `The object request failed with HTTP ${response.status}`,
      );
    }
    if (typeof body.text !== "string") throw new Error("The object request answered no text.");
    return body.text;
  };
}
