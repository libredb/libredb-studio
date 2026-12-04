import type { DialectRequestColumn, DialectRequestScope } from "@libredb/provider-sdk/calls";
import { NextRequest } from "next/server";
import { handleObjectRequest, ObjectRouteError, requireObjectPath } from "@/lib/api/object-route";
import { GeneratorRefusedError, requestWrittenOnServer } from "@/lib/db/query-generators";
import {
  DIALECT_REQUEST_FORMS,
  type DialectRequestForm,
  isRequestColumnList,
  NAMES_KEY_SENTENCE,
  NOT_WRITTEN_ON_SERVER_SENTENCE,
  REQUEST_COLUMNS_SENTENCE,
  writePackageRequest,
} from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";

export const dynamic = "force-dynamic";

/** The body's `form`, one of the two request forms a dialect writes. */
function requireRequestForm(body: Record<string, unknown>): DialectRequestForm {
  const forms: readonly unknown[] = DIALECT_REQUEST_FORMS;
  if (!forms.includes(body.form)) throw new ObjectRouteError('"form" must be "table" or "select"', 400);
  return body.form as DialectRequestForm;
}

/**
 * The body's `columns`, required: the object's columns as the browser holds them for the tree, each a record of a name
 * and a type alone (an empty list where it holds none). A row holding any other member is refused, never trimmed.
 */
function requireRequestColumns(body: Record<string, unknown>): readonly DialectRequestColumn[] {
  if (!isRequestColumnList(body.columns)) throw new ObjectRouteError(REQUEST_COLUMNS_SENTENCE, 400);
  return body.columns;
}

/**
 * The body's `namesKey`, optional: the literal true where the path names one key the key browser opened, and left out
 * otherwise. Any other value, false included, is refused, never read as a tree click.
 */
function requestScope(body: Record<string, unknown>): DialectRequestScope {
  if (body.namesKey === undefined) return { namesKey: false };
  if (body.namesKey !== true) throw new ObjectRouteError(NAMES_KEY_SENTENCE, 400);
  return { namesKey: true };
}

/**
 * The request a provider package engine's tree click runs (`form: "table"`) or Generate Query writes (`form: "select"`)
 * for the object at `path`, answered as `{ text }`: the text the function the engine's dialect row names for that form
 * answered, called on this server with the object's path, the `columns` the body carries, each column's name and type
 * alone, and the scope its `namesKey` states, whether the path names one key (`writePackageRequest`,
 * src/lib/provider-host/dialect-requests.ts). The form, the path, the columns and the scope are read before anything
 * else, so a malformed body calls nothing. The browser never runs a package's code, so it fetches the text here.
 *
 * The engine is the record the body's connection resolves to (`{ resolves: "engine" }`), never an id the client names,
 * and nothing is opened: the function is handed no connection. An engine whose row names no request functions is
 * refused at 400 before any call, since Studio writes its requests in the browser. A function that declines the object
 * answers 422 with Studio's fixed sentence; one that threw or answered a refused value answers 502 with
 * `PackageFunctionError`'s sentence, which quotes nothing the function wrote and was logged once where it was raised.
 */
export async function POST(req: NextRequest) {
  return handleObjectRequest(
    req,
    "api/db/objects/request",
    async (engine, body) => {
      const form = requireRequestForm(body);
      const path = requireObjectPath(body);
      const columns = requireRequestColumns(body);
      const scope = requestScope(body);
      if (!requestWrittenOnServer(engine)) throw new ObjectRouteError(NOT_WRITTEN_ON_SERVER_SENTENCE, 400);
      try {
        return { text: writePackageRequest(engine, form, path, columns, scope) };
      } catch (error) {
        if (error instanceof GeneratorRefusedError) throw new ObjectRouteError(error.message, 422);
        if (error instanceof PackageFunctionError) throw new ObjectRouteError(error.message, 502);
        throw error;
      }
    },
    { resolves: "engine" },
  );
}
