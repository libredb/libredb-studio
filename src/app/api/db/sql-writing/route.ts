import { AgentComposedSqlError } from "@libredb/provider-sdk/agent";
import { NextRequest } from "next/server";
import { handleObjectRequest, ObjectRouteError, readObjectRouteBody } from "@/lib/api/object-route";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";
import {
  SQL_WRITING_BODY_MAX_BYTES,
  SqlWritingInputError,
  SqlWrittenInBrowserError,
  sqlWritingInput,
  writeEngineSql,
} from "@/lib/provider-host/server-sql-writing";

export const dynamic = "force-dynamic";

/** The body's members that name the connection, which the handler resolves and the input does not hold. */
const CONNECTION_MEMBERS: readonly string[] = Object.freeze(["connection", "connectionId"]);

/**
 * The SQL Studio's server writes of the engine the body's connection resolves to, for an engine whose provider package
 * names a function of its own at an SQL writing or migration DDL slot: the result export's SQL forms (`form: "export"`)
 * and the schema diff's migration (`form: "migration"`), answered as `{ text }`, and one row's inline edit bound values
 * (`form: "bound-edit"`), answered as `{ values, binds }` (`writeEngineSql`, src/lib/provider-host/server-sql-writing.ts).
 * The browser never runs a package's code, so it asks here.
 *
 * The body is read under its own byte bound, `SQL_WRITING_BODY_MAX_BYTES`, by its byte count (`readObjectRouteBody`),
 * so a body over it is refused 413 before it is parsed and nothing is called; the browser sends an export's rows in
 * chunks under it. Every member but the connection's is held to `SqlWritingInput` (`sqlWritingInput`) before anything
 * is called, a malformed one refused 400 by name. The engine is the record the connection resolves to
 * (`{ resolves: "engine" }`), never an id the client names, and nothing is opened: the package's functions are handed
 * no connection. An engine whose package names no function of its own for the form is refused 400 before any call
 * (`SqlWrittenInBrowserError`). The rows written are the ones the body carries, which the browser masked where its page
 * masks; the route reads no row itself, and logs no cell: a package function that threw or answered a refused value is
 * answered 502 with `PackageFunctionError`'s sentence, which quotes nothing the function wrote or was handed and was
 * logged once by engine, slot and kind where it was raised.
 */
export async function POST(req: NextRequest) {
  return handleObjectRequest(
    req,
    "api/db/sql-writing",
    async (engine, body) => {
      const members = Object.fromEntries(Object.entries(body).filter(([key]) => !CONNECTION_MEMBERS.includes(key)));
      try {
        return writeEngineSql(engine, sqlWritingInput(members));
      } catch (error) {
        if (error instanceof SqlWritingInputError || error instanceof SqlWrittenInBrowserError) {
          throw new ObjectRouteError(error.message, 400);
        }
        if (error instanceof PackageFunctionError || error instanceof AgentComposedSqlError) {
          throw new ObjectRouteError(error.message, 502);
        }
        throw error;
      }
    },
    { resolves: "engine", readBody: (request) => readObjectRouteBody(request, SQL_WRITING_BODY_MAX_BYTES) },
  );
}
