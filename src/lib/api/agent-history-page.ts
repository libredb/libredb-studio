import { AGENT_HISTORY_PAGE_DEFAULT, AGENT_HISTORY_PAGE_MAX } from "@/lib/agent/execution-policy";
import { type AgentHistoryCursor, type AgentHistoryFilter, decodeHistoryCursor } from "@/lib/agent/history";

/** Which page of the history a request asks for, or the sentence it is refused with. */
export type HistoryPageRequest =
  { readonly refusal: string } | { readonly limit: number; readonly cursor?: AgentHistoryCursor };

/** Reads `limit` and `cursor`, for the routes that list a person's runs and conversations. */
export function historyPageRequest(req: Request): HistoryPageRequest {
  const { searchParams } = new URL(req.url);
  const rawLimit = searchParams.get("limit");
  let limit = AGENT_HISTORY_PAGE_DEFAULT;
  if (rawLimit !== null) {
    // A plain decimal spelling only: `Number.parseInt` would accept "1.5" as 1,
    // and a value that is not the integer it claims to be must be refused rather
    // than coerced into the page the caller happened to ask for.
    if (!/^\d+$/.test(rawLimit) || Number(rawLimit) <= 0) return { refusal: "limit must be a positive integer" };
    // Clamped rather than refused: a caller asking for a page larger than the
    // bounded index is served the bounded page, and a refusal would teach it a
    // number it does not need to know.
    limit = Math.min(Number(rawLimit), AGENT_HISTORY_PAGE_MAX);
  }

  const rawCursor = searchParams.get("cursor");
  if (rawCursor === null) return { limit };
  const cursor = decodeHistoryCursor(rawCursor);
  return cursor === null ? { refusal: "cursor is not a valid history cursor" } : { limit, cursor };
}

/**
 * Reads `connectionId`, `catalog` and `others`, for the route that lists conversations: those about one database, or
 * those about every other one. Without a connection it lists them all.
 */
export function historyFilterRequest(
  req: Request,
): { readonly refusal: string } | { readonly of?: AgentHistoryFilter } {
  const { searchParams } = new URL(req.url);
  const connectionId = searchParams.get("connectionId");
  const catalog = searchParams.get("catalog");
  const others = searchParams.get("others");
  if (connectionId === null) {
    return catalog === null && others === null ? {} : { refusal: "catalog and others need a connectionId" };
  }
  if (connectionId === "") return { refusal: "connectionId must not be empty" };
  if (catalog === "") return { refusal: "catalog must not be empty" };
  if (others !== null && others !== "true") return { refusal: "others must be true where it is given" };
  return { of: { connectionId, ...(catalog === null ? {} : { catalog }), others: others !== null } };
}
