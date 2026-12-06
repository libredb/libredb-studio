/**
 * One console run on the server (spec 5.4, 5.7): the statement parsed and compiled before any request, the one request
 * sent with the statement phase (a listing page by page up to its cap), and the answer shaped into a ConsoleRunResult
 * carrying every warning. The text runs as written (`executeStatement`), and a statement's own `.explain()` still plans
 * it (plan D4). A statement Studio's Explain button sends with the execute request field `plan` is planned, never run
 * (`planStatement`): compiled as the legacy Explain button's marker compiled it, plan-only with `analyze: false`, a
 * statement kind that has no plan or one that calls `.explain()` itself refused before any request; its answer is the
 * one plan row the explain shape reads.
 */
import { LIMITS, SENTENCES } from "../constants";
import type { ErrorContext } from "../errors";
import { QueryError } from "../kinds";
import type { FirestoreRequest } from "../requests";
import { RESULT_SENTENCES, readQueryStream, type ShapedResult, shapeResult } from "../results";
import type { FirestoreClient } from "../transport";
import { compileStatement } from "./compile";
import { parseStatement } from "./parser";

export interface ExecuteDeps {
  readonly client: FirestoreClient;
  readonly signal: AbortSignal;
  readonly now: () => number;
  readonly credential: ErrorContext["credential"];
  /** The credential's forms (`CallBase` in objects.ts); a Google message holding one is withheld (spec S7). */
  readonly secretForms?: readonly string[];
}

/** One run's answer: the shaped rows and columns, the row count, the time it took, and every warning. */
export interface ConsoleRunResult extends Omit<ShapedResult, "warnings"> {
  readonly rowCount: number;
  /** Milliseconds from the start of the run to its shaped answer. */
  readonly executionTime: number;
  readonly warnings?: readonly { readonly message: string }[];
}

type Listing = Extract<FirestoreRequest, { kind: "listCollectionIds" | "listDocuments" }>;

/** Per listing: the answer's list key, the noun a malformed page is named by, and the most requests one run sends. */
const LISTINGS: Readonly<Record<Listing["kind"], { key: string; what: string; requests: number }>> = {
  listCollectionIds: { key: "collectionIds", what: "a collection listing", requests: LIMITS.idListingRequests },
  listDocuments: {
    key: "documents",
    what: "a document listing",
    requests: Math.ceil(LIMITS.consoleListDocumentsRows / LIMITS.collectionPageSizeUnmasked),
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Every page of a listing up to its request cap, merged into one answer that keeps the last page token. */
async function readPages(request: Listing, deps: ExecuteDeps, context: ErrorContext): Promise<Record<string, unknown>> {
  const { key, what, requests } = LISTINGS[request.kind];
  const items: unknown[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < requests; page++) {
    // oxlint-disable-next-line no-await-in-loop -- each page's request carries the token the one before it returned.
    const answer = await deps.client.send(pageToken === undefined ? request : { ...request, pageToken }, {
      signal: deps.signal,
      context,
    });
    const listed = isRecord(answer) ? (answer[key] ?? []) : undefined;
    if (!Array.isArray(listed)) throw new QueryError(RESULT_SENTENCES.malformed(what));
    items.push(...listed);
    const next = isRecord(answer) && typeof answer.nextPageToken === "string" ? answer.nextPageToken : "";
    if (next === "") return { [key]: items };
    pageToken = next;
  }
  return { [key]: items, nextPageToken: pageToken };
}

/** One console statement, run: the text as the editor sent it. */
export function executeStatement(text: string, deps: ExecuteDeps): Promise<ConsoleRunResult> {
  return runStatement(text, deps, false);
}

/** One console statement, planned and never run: the text as the editor sent it with the execute request field plan. */
export function planStatement(text: string, deps: ExecuteDeps): Promise<ConsoleRunResult> {
  return runStatement(text, deps, true);
}

/** One console statement, run, or planned only where `explainButton`, as the Explain button's statement compiles. */
async function runStatement(text: string, deps: ExecuteDeps, explainButton: boolean): Promise<ConsoleRunResult> {
  const started = deps.now();
  const { target } = deps.client;
  const { request, shape, warnings } = compileStatement(parseStatement(text), text, { target, explainButton });
  // The emulator ignores Query Explain (spec 4.3): refused before any request, with the emulator sentence of
  // constants.ts.
  if (shape.kind === "explain" && deps.client.mode === "emulator") {
    throw new QueryError(SENTENCES.emulatorExplain);
  }
  const context: ErrorContext = {
    phase: "statement",
    credential: deps.credential,
    target,
    surface: "console",
    aggregation: request.kind === "runAggregationQuery",
    ...(deps.secretForms === undefined ? {} : { secretForms: deps.secretForms }),
  };
  const answer =
    request.kind === "listCollectionIds" || request.kind === "listDocuments"
      ? await readPages(request, deps, context)
      : await deps.client.send(request, { signal: deps.signal, context });
  if (shape.kind === "explain" && readQueryStream(answer).explainMetrics === undefined) {
    throw new QueryError(RESULT_SENTENCES.noPlan);
  }
  const shaped = shapeResult(answer, shape, target);
  const messages = [...warnings, ...shaped.warnings];
  return {
    rows: shaped.rows,
    fields: shaped.fields,
    rowCount: shaped.rows.length,
    executionTime: deps.now() - started,
    ...(shaped.columnTypes === undefined ? {} : { columnTypes: shaped.columnTypes }),
    ...(shaped.vectorColumns === undefined ? {} : { vectorColumns: shaped.vectorColumns }),
    ...(messages.length === 0 ? {} : { warnings: messages.map((message) => ({ message })) }),
  };
}
