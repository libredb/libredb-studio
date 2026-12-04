import { NextRequest, NextResponse } from "next/server";
import { INVALID_REQUEST_BODY, isJsonObject, readJsonObject } from "@/lib/api/json-object-body";
import { readProviderDeclarations } from "@/lib/db";
import { createErrorResponse } from "@/lib/api/errors";
import { connectionTextScrub, type ProviderTextScrub } from "@/lib/db/operations/provider-text";
import { FacetNotOfferedError, markNotSent } from "@/lib/db/errors";
import { recordCapabilities } from "@/lib/db/client-capabilities";
import { assertOpenable } from "@/lib/db/open-check";
import type { ProviderCapabilities } from "@/lib/db/types";
import {
  declaredSessionModel,
  type EngineRecord,
  legacyConnection,
  legacyProviderType,
  servedPackage,
} from "@/lib/db/server-catalog";
import { resolveServedConnection } from "@/lib/seed/resolve-connection";
import { guardRoute } from "@/lib/api/require-session";
import { editorExecutionContext } from "@/lib/api/execution-context";
import { analyzeStatement, type StatementAnalysis } from "@/lib/editor/statement-analysis";
import { servedEditorLanguageOf } from "@/lib/catalog/served-editor-language";
import type { ConnectionEnvironment } from "@/lib/types";
import { readingOfRecord } from "@/lib/sql/dangerous-query";
import { type RunTargetRange, RunTargetRangeError } from "@/lib/sql/run-target";

export const dynamic = "force-dynamic";

/**
 * The longest text this route analyses, in UTF-16 code units, the unit of its offsets (#2204, decision 1).
 *
 * The analysis is CPU on the event loop, and every reader in it is linear in the text. Measured on 2026-11-05 on
 * `analyzeStatement` under Bun 1.4.4 with the whole text selected: a 1,000,000-unit PostgreSQL script took about
 * 45 ms, 166,666 words `BEGIN ` on Snowflake about 48 ms, and the slowest texts found about 0.22 s, a SQL Server script
 * of 100,000 short statements and CTE bodies nested 83,000 deep. The proxy truncates a body at 10 MB rather than
 * refusing it, so without a bound of its own one request could hold every other request of the process for ten times
 * as long. It is the LibreDB Mobile editor's own cap, so that client never meets it; the web editor and the VS Code
 * extension analyse their text locally and never send it here.
 *
 * The bound does not stop one signed-in user from holding much of the event loop: at one slot per request, the `query`
 * bucket's default 120 a minute buy up to about 26 s of CPU time in every minute. That is a known limit in
 * docs/SECURITY.md.
 *
 * An engine whose statement language's confirmation reader is its package's own is read here by that reader, through
 * its record's row, on the event loop as every other reader is: the row hands it a text of at most the SDK's
 * `CONFIRMATION_TEXT_MAX_BYTES` UTF-8 bytes, so a call costs no more than the slowest of Studio's own readers above.
 */
const MAX_TEXT_LENGTH = 1_000_000;

type AnalysisFields =
  | { readonly ok: true; readonly text: string; readonly selection: RunTargetRange; readonly cursor: number }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

function isInteger(value: unknown): value is number {
  return Number.isInteger(value);
}

/**
 * The request's text, selection and caret, or the refusal of the first one that is not what the contract names, in
 * the words VS Code's `query/target` refuses the same field with. `null` is no value for any of them. The text is
 * handed on exactly as it was sent, never trimmed or normalised, because the offsets index into it.
 *
 * Whether the offsets fall within the text is not asked here: that is the run target's own rule, and its
 * `RunTargetRangeError` is answered below, so the rule has one implementation.
 */
function readAnalysisFields(body: Record<string, unknown>): AnalysisFields {
  const { text, selection, cursor } = body;
  if (typeof text !== "string") return { ok: false, status: 400, error: "text must be a string" };
  if (!isJsonObject(selection)) return { ok: false, status: 400, error: "selection must be an object" };
  const { start, end } = selection;
  if (!isInteger(start)) return { ok: false, status: 400, error: "selection.start must be an integer" };
  if (!isInteger(end)) return { ok: false, status: 400, error: "selection.end must be an integer" };
  if (!isInteger(cursor)) return { ok: false, status: 400, error: "cursor must be an integer" };
  if (text.length > MAX_TEXT_LENGTH) {
    return {
      ok: false,
      status: 413,
      error: `The text is ${text.length} UTF-16 code units long, over the ${MAX_TEXT_LENGTH}-unit limit for statement analysis. Shorten it to run it.`,
    };
  }
  return { ok: true, text, selection: { start, end }, cursor };
}

/**
 * Refuses `engine` when its record states no SQL text, before anything is read of a provider: such an engine has no
 * statement to find. The refusal is `FacetNotOfferedError` of the console facet, outcome not-sent
 * (docs/providers/CONTRACT.md, clause C-107).
 *
 * @throws {FacetNotOfferedError} Not-sent, when the record states no SQL text.
 */
function assertAnalysable(engine: EngineRecord): void {
  if (engine.statementGrammar !== null) return;
  const refusal = new FacetNotOfferedError(
    "This connection's engine states no SQL text, so Studio has no statement to analyse and analysed nothing.",
    legacyProviderType(engine),
    "console",
    "statementAnalysis",
  );
  markNotSent(refusal);
  throw refusal;
}

/**
 * What Run would do with the editor's text, decided as the web editor decides it (#2204): the statement to send,
 * where it sits, whether the connection type refuses it, whether to ask before it runs and what to type, and which
 * route it takes. The answer is `analyzeStatement`'s, whole, so the web editor and a client outside the browser read
 * one implementation of every decision; this route only reads the request and resolves the connection.
 *
 * IT RUNS NOTHING. The capabilities are read as `POST /api/db/provider-meta` reads them: a record that offers connection
 * declarations (`EngineOffers.connectionDeclarations`), a legacy engine's, through `readProviderDeclarations`, which
 * builds the provider without connecting it, opens no SSH tunnel and hands back data; any other, a provider package's
 * engine, composed from its record (`recordCapabilities`) after core's open check to its declarations step refuses by
 * name, not-sent, a connection it could never open, so no session opens. The statement is read under the record's own
 * grammar and the gate's verdict under its grants (`readingOfRecord`), whatever its register row reviewed, as the run
 * routes read it, and the editor language is read here from the capabilities and the served catalog
 * (`servedEditorLanguageOf`): the tab type the capabilities resolve, rendered in the Monaco id the served records state
 * for it, as the web editor's tab reads it, so a package engine's tab type is read in its package's language, and the
 * shared analysis loads no capability ladder. No socket, file or pool opens; resolving the connection may still read
 * Vault for a `${vault:...}` seed and ask the Kubernetes API under the access review, as on every connection route.
 * It records no query event and asks no admission gate, because nothing runs. It logs no part of the text, of the
 * statement or of the refusal, which may quote a word of the text.
 *
 * IT IS ADVISORY, like the web editor's confirmation dialog: it is no authorization check, and `POST /api/db/query`
 * does not require it.
 *
 * THE ORDER IS THE SECURITY CENSUSES': the session, the body, the connection, then the fields. A connection the caller
 * may not resolve, refused with 403, 404 or 503, answers that refusal whatever the body holds, which
 * tests/security/custom-connections.test.ts, governance-grants.test.ts and kubernetes-access-review.test.ts send every
 * connection route, and which `POST /api/db/query` answers the same way. The connection resolves for any engine the
 * server serves (`resolveServedConnection`), and after the field checks a record that states no SQL text is refused by
 * name, outcome not-sent (`assertAnalysable`). A type the server cannot build, a provider `LIBREDB_ENABLED_PROVIDERS`
 * leaves out or a `readOnly` the provider does not enforce, is the factory's refusal, or core's open check's for a
 * package's engine, so it comes after them.
 *
 * Metered on the `query` bucket, one slot per request: the analysis is CPU on the event loop, and the provider is
 * built as on `POST /api/db/provider-meta`, which that bucket meters too.
 */
export async function POST(req: NextRequest) {
  // Ahead of body parsing: an unauthenticated caller gets no body parsed on its behalf, and the rate limiter sees the
  // request before any work is done for it.
  const guard = await guardRoute({ route: "POST /api/db/statement/analyze", bucket: "query", request: req });
  if ("response" in guard) return guard.response;

  // Core's scrub of the resolved connection, held out here for the `catch` below: before the connection resolves no
  // provider ran.
  let scrub: ProviderTextScrub | undefined;
  try {
    const body = await readJsonObject(req);
    if (body === null) {
      return NextResponse.json({ error: INVALID_REQUEST_BODY }, { status: 400 });
    }

    // `resolveServedConnection` refuses an inline record whose type is missing or no string or names no engine the
    // server serves, or whose name is present and no string, so the connection names an engine, and a name the
    // analysis can read as the text a typed confirmation expects.
    const { connection: named, engine } = await resolveServedConnection(body, guard.session);
    scrub = connectionTextScrub(named, legacyProviderType(engine), "any");

    // Before any provider is built: a request this route cannot read costs no provider.
    const fields = readAnalysisFields(body);
    if (!fields.ok) {
      return NextResponse.json({ error: fields.error }, { status: fields.status });
    }
    assertAnalysable(engine);
    let capabilities: ProviderCapabilities;
    let connectionName: string | undefined;
    let connectionEnvironment: ConnectionEnvironment | undefined;
    if (engine.offers.connectionDeclarations) {
      const connection = legacyConnection(engine, named);
      // The execution context, as every route that builds a provider passes it, although this one opens no handle:
      // the factory refuses with it a connection the caller's posture could never open (SQLite under a denied one).
      // The declarations are read without connecting and without opening the connection's tunnel (FND-2 slice 5).
      ({ capabilities } = await readProviderDeclarations(
        connection,
        editorExecutionContext(guard.session, connection),
      ));
      connectionName = connection.name;
      connectionEnvironment = connection.environment;
    } else {
      // Core's checks of any open, to their declarations step, as provider-meta reads a package's record: a
      // connection core could never open is refused by name before anything is analysed, and no session opens.
      assertOpenable(engine, named, editorExecutionContext(guard.session, named), "declarations");
      capabilities = recordCapabilities(engine, declaredSessionModel(engine), servedPackage(engine).session);
      connectionName = named.name;
      connectionEnvironment = named.environment;
    }

    let analysis: StatementAnalysis;
    try {
      analysis = analyzeStatement({
        text: fields.text,
        selection: fields.selection,
        cursor: fields.cursor,
        // The reading of the engine's record, never of the connection's type.
        reading: readingOfRecord(engine),
        capabilities,
        editorLanguage: servedEditorLanguageOf(capabilities),
        connectionName,
        connectionEnvironment,
      });
    } catch (error) {
      // Offsets the run target cannot honour are the caller's, answered in the rule's own sentence, which names
      // numbers only and never the text, as VS Code's query/target answers them. Anything else is the server's, a
      // RangeError the runtime raises included: a stack overflow in an engine's reader is no offset of the caller's.
      if (!(error instanceof RunTargetRangeError)) throw error;
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return NextResponse.json(analysis);
  } catch (error) {
    return createErrorResponse(error, { route: "api/db/statement/analyze", scrub });
  }
}
