/**
 * The console's page of one read: Studio's host asks a page at a time, a limit and an offset over the rows the read
 * answers, and the record applies it to what it sends, so a later page is a read of its own (the manifest honours
 * `offset`, and the answer says `pageApplied`).
 *
 * A RANGE IS PAGED BY ADDRESS. A row of a range is one bit of a bit table, or one value of its type's registers, so the
 * page's rows are the range's addresses from `offset` rows in, and the page reads only those: a later page reads the
 * next addresses of the same range, never an address past the range the request names, so every bound `checkRead`
 * holds for the request holds for each page. A POINTS READ IS PAGED BY NAME, in the order the request names them, so a
 * page reads only its own points. AN IDENTIFICATION READ IS PAGED AFTER THE WALK: its objects are known only once the
 * device has answered them, so each page walks the device and answers its objects from `offset` in.
 */
import type { PageBound } from "@libredb/provider-sdk/calls";
import type { ReadRequest } from "./request";
import { REGISTERS_OF_TYPE } from "./values";

/** The rows a bounded page takes: at most `limit` of them, from `offset` rows in. */
export interface RowWindow {
  readonly limit: number;
  readonly offset: number;
}

const BIT_TABLES: ReadonlySet<string> = new Set(["coil", "discrete_input"]);

/** The rows a page takes, or null for a page of every row, which reads the request as it is. */
export function windowOf(page: PageBound): RowWindow | null {
  return "unlimited" in page ? null : { limit: page.limit, offset: page.offset };
}

/** The first row a window takes of `rows` and how many it takes, none for a window past the end. */
function span(window: RowWindow, rows: number): { readonly first: number; readonly take: number } {
  const first = Math.min(window.offset, rows);
  return { first, take: Math.max(0, Math.min(window.limit, rows - first)) };
}

/**
 * The request a page of `request` sends: a range narrowed to its page's addresses, a points read to its page's names,
 * an identification read as it is; null where the page holds no row, so nothing is sent.
 */
export function pagedRequest(request: ReadRequest, window: RowWindow | null): ReadRequest | null {
  if (window === null) return request;
  switch (request.kind) {
    case "range": {
      const registers =
        BIT_TABLES.has(request.table) || request.type === undefined ? 1 : (REGISTERS_OF_TYPE[request.type] ?? 1);
      const { first, take } = span(window, Math.floor(request.count / registers));
      if (take === 0) return null;
      return { ...request, address: request.address + first * registers, count: take * registers };
    }
    case "points": {
      const { first, take } = span(window, request.names.length);
      return take === 0 ? null : { ...request, names: request.names.slice(first, first + take) };
    }
    case "identify":
      return request;
  }
}

/** The rows of a page of `request`: an identification walk's rows cut to the window, every other shape's as read. */
export function pageRows<T>(request: ReadRequest, rows: readonly T[], window: RowWindow | null): readonly T[] {
  if (window === null || request.kind !== "identify") return rows;
  const { first, take } = span(window, rows.length);
  return rows.slice(first, first + take);
}
