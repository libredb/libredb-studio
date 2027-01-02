/** The check of the `columnValues` a request carries. What does not fit is refused, never cut. */
import { z } from "zod";
import { columnValuesOf as columnValuesOfMasking } from "./column-values-masking";
import { requestPath } from "./attachment-request";
import {
  type AgentColumnValuesRequest,
  COLUMN_VALUES_EXCEPT_MAX,
  COLUMN_VALUES_NAME_MAX_CHARACTERS,
} from "./column-values-request";
import type { AgentPermission } from "./types";
import type { MaskingConfig } from "@/lib/data-masking";

const request = z.strictObject({
  except: z.array(z.string().min(1).max(COLUMN_VALUES_NAME_MAX_CHARACTERS)).max(COLUMN_VALUES_EXCEPT_MAX),
});

export function columnValuesOf(
  value: unknown,
  permission: AgentPermission,
): { readonly columnValues?: AgentColumnValuesRequest } | { readonly refusal: string } {
  if (value === undefined) return {};
  if (permission !== "read-data") return { refusal: "columnValues goes only with the permission read-data" };
  const read = request.safeParse(value);
  if (read.success) return { columnValues: read.data };
  const [issue] = read.error.issues;
  return { refusal: `${requestPath("columnValues", issue.path)}: ${issue.message}` };
}

/**
 * Apply the deployment-wide masking policy read on the server to a `columnValues` request so an
 * open browser tab cannot miss newly added masking rules (#2573).
 *
 * - If the server policy uses a regex pattern or exceeds bounds (`refusal`), fails closed by
 *   returning `undefined` (no column values sent to the model).
 * - Otherwise unions the server policy's excluded column names with the client's list, failing
 *   closed if the combined list exceeds `COLUMN_VALUES_EXCEPT_MAX`.
 */
export function applyServerMaskingToColumnValues(
  requested: AgentColumnValuesRequest | undefined,
  policy: MaskingConfig,
): AgentColumnValuesRequest | undefined {
  if (requested === undefined) return undefined;
  const server = columnValuesOfMasking(policy);
  if ("refusal" in server) return undefined;
  const merged = [...new Set([...requested.except, ...server.request.except])];
  if (merged.length > COLUMN_VALUES_EXCEPT_MAX) return undefined;
  return { except: merged };
}
