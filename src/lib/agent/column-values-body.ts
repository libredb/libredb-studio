/** The check of the `columnValues` a request carries. What does not fit is refused, never cut. */
import { z } from "zod";
import { requestPath } from "./attachment-request";
import {
  type AgentColumnValuesRequest,
  COLUMN_VALUES_EXCEPT_MAX,
  COLUMN_VALUES_NAME_MAX_CHARACTERS,
} from "./column-values-request";
import type { AgentPermission } from "./types";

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
