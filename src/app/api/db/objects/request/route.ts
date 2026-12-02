import { NextRequest } from "next/server";
import { handleObjectRequest, ObjectRouteError, requireObjectPath } from "@/lib/api/object-route";
import { GeneratorRefusedError, requestWrittenOnServer } from "@/lib/db/query-generators";
import {
  DIALECT_REQUEST_FORMS,
  type DialectRequestForm,
  writePackageRequest,
} from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";

export const dynamic = "force-dynamic";

/** The sentence an engine whose dialect row names no request functions is refused with, before any call. */
const NOT_WRITTEN_ON_SERVER_SENTENCE =
  "Studio writes this engine's requests in the browser: its query dialect names no request functions.";

/** The body's `form`, one of the two request forms a dialect writes. */
function requireRequestForm(body: Record<string, unknown>): DialectRequestForm {
  const forms: readonly unknown[] = DIALECT_REQUEST_FORMS;
  if (!forms.includes(body.form)) throw new ObjectRouteError('"form" must be "table" or "select"', 400);
  return body.form as DialectRequestForm;
}

/**
 * The request a provider package engine's tree click runs (`form: "table"`) or Generate Query writes (`form: "select"`)
 * for the object at `path`, answered as `{ text }`: the text the function the engine's dialect row names for that form
 * answered, called on this server with the object's path alone (`writePackageRequest`,
 * src/lib/provider-host/dialect-requests.ts). The browser never runs a package's code, so it fetches the text here.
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
      if (!requestWrittenOnServer(engine)) throw new ObjectRouteError(NOT_WRITTEN_ON_SERVER_SENTENCE, 400);
      try {
        return { text: writePackageRequest(engine, form, path) };
      } catch (error) {
        if (error instanceof GeneratorRefusedError) throw new ObjectRouteError(error.message, 422);
        if (error instanceof PackageFunctionError) throw new ObjectRouteError(error.message, 502);
        throw error;
      }
    },
    { resolves: "engine" },
  );
}
