import type { DialectRequestColumn, DialectRequestScope } from "@libredb/provider-sdk/calls";
import { NextRequest } from "next/server";
import { handleObjectRequest, ObjectRouteError, requireObjectPath, requireString } from "@/lib/api/object-route";
import {
  GeneratorRefusedError,
  requestFunctionNamed,
  requestWrittenOnServer,
  testDataFunctionNamed,
} from "@/lib/db/query-generators";
import type { EngineConnection, EngineRecord } from "@/lib/db/server-catalog";
import {
  DIALECT_REQUEST_FORMS,
  type DialectRequestForm,
  isDeclaredRowAction,
  isRequestColumnList,
  isRequestReadRangeList,
  isTestDataRows,
  isTestDataUnique,
  NAMES_KEY_SENTENCE,
  NOT_WRITTEN_ON_SERVER_SENTENCE,
  REQUEST_COLUMNS_SENTENCE,
  REQUEST_FORM_UNNAMED_SENTENCE,
  REQUEST_READ_RANGES_SENTENCE,
  TEST_DATA_ROWS_SENTENCE,
  TEST_DATA_UNIQUE_SENTENCE,
  UNDECLARED_ROW_ACTION_SENTENCE,
  writePackageRequest,
  writePackageRowAction,
  writePackageTestData,
} from "@/lib/provider-host/dialect-requests";
import { PackageFunctionError } from "@/lib/provider-host/package-functions";

export const dynamic = "force-dynamic";

/**
 * The body's `form`: one of the three request forms a dialect writes for an object, `insert`, Generate Test Data's
 * whole request, or `rowAction`, the request of a row action the engine's object model declares.
 */
function requireRequestForm(body: Record<string, unknown>): DialectRequestForm | "insert" | "rowAction" {
  if (body.form === "rowAction" || body.form === "insert") return body.form;
  const forms: readonly unknown[] = DIALECT_REQUEST_FORMS;
  if (!forms.includes(body.form)) {
    throw new ObjectRouteError('"form" must be "table", "select", "count", "insert" or "rowAction"', 400);
  }
  return body.form as DialectRequestForm;
}

/**
 * The text a package engine's row action function wrote for the object at `path`: the body's `action` and `kind`
 * read first (`requireString`), the read-only mode the served `connection`'s and never the body's, then the engine
 * refused where Studio writes its requests in the browser, and the action refused where the engine's object model
 * declares no action of that id for that kind, each at 400 before any call. The body's columns and scope members are
 * not read: a row action is written from the path, the action and the kind alone.
 */
function writtenRowAction(
  engine: EngineRecord,
  path: readonly string[],
  body: Record<string, unknown>,
  connection: EngineConnection,
): string {
  const action = requireString(body, "action");
  const kind = requireString(body, "kind");
  const readOnly = connection.readOnly === true;
  if (!requestWrittenOnServer(engine)) throw new ObjectRouteError(NOT_WRITTEN_ON_SERVER_SENTENCE, 400);
  if (!isDeclaredRowAction(engine, kind, action)) throw new ObjectRouteError(UNDECLARED_ROW_ACTION_SENTENCE, 400);
  return answeredRequest(() => writePackageRowAction(engine, path, action, { kind, readOnly }));
}

/**
 * Generate Test Data's whole request a package engine's function wrote for the object at `path`: the body's `columns`,
 * `rows` (a whole number from 1 to the SDK's `TEST_DATA_ROWS_MAX`) and `unique` (texts each naming one of the columns)
 * read first, the read-only mode the served `connection`'s and never the body's, then the engine refused where Studio
 * writes its requests in the browser, and where its row names no Generate Test Data function, each at 400 before any
 * call (`writePackageTestData`, which hands the function Studio's value writer).
 */
function writtenTestData(
  engine: EngineRecord,
  path: readonly string[],
  body: Record<string, unknown>,
  connection: EngineConnection,
): string {
  const columns = requireRequestColumns(body);
  if (!isTestDataRows(body.rows)) throw new ObjectRouteError(TEST_DATA_ROWS_SENTENCE, 400);
  if (!isTestDataUnique(body.unique, columns)) throw new ObjectRouteError(TEST_DATA_UNIQUE_SENTENCE, 400);
  const scope = { rows: body.rows, unique: body.unique, readOnly: connection.readOnly === true };
  if (!requestWrittenOnServer(engine)) throw new ObjectRouteError(NOT_WRITTEN_ON_SERVER_SENTENCE, 400);
  if (!testDataFunctionNamed(engine)) throw new ObjectRouteError(REQUEST_FORM_UNNAMED_SENTENCE, 400);
  return answeredRequest(() => writePackageTestData(engine, path, columns, scope));
}

/**
 * The text `write` answered, a package's function's refusal mapped to the route's answer: a decline is 422 with
 * Studio's fixed sentence, and a throw or a refused answer 502 with `PackageFunctionError`'s sentence. Any other error
 * is raised as it is.
 */
function answeredRequest(write: () => string): string {
  try {
    return write();
  } catch (error) {
    if (error instanceof GeneratorRefusedError) throw new ObjectRouteError(error.message, 422);
    if (error instanceof PackageFunctionError) throw new ObjectRouteError(error.message, 502);
    throw error;
  }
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
 * The request's scope:
 * - the body's `namesKey`, optional: the literal true where the path names one key the key browser opened, and left
 *   out otherwise. Any other value, false included, is refused, never read as a tree click;
 * - the body's `readRanges`, optional: the object's readable pieces as the browser holds them from the tree, each one
 *   key, one prefix, or a start and an end, all texts, and left out where the tree listed none. A piece holding any other
 *   member is refused, never trimmed;
 * - `readOnly`, the read-only mode of `connection`, the connection this route serves (`connection.readOnly === true`,
 *   the expression the edit routes refuse by), never a member of the body: a top-level `readOnly` is not read.
 */
function requestScope(body: Record<string, unknown>, connection: EngineConnection): DialectRequestScope {
  if (body.namesKey !== undefined && body.namesKey !== true) throw new ObjectRouteError(NAMES_KEY_SENTENCE, 400);
  if (body.readRanges !== undefined && !isRequestReadRangeList(body.readRanges)) {
    throw new ObjectRouteError(REQUEST_READ_RANGES_SENTENCE, 400);
  }
  return {
    namesKey: body.namesKey === true,
    ...(body.readRanges === undefined ? {} : { readRanges: body.readRanges }),
    readOnly: connection.readOnly === true,
  };
}

/**
 * The request a provider package engine's tree click runs (`form: "table"`), Generate Query writes (`form: "select"`)
 * or Generate Count Query writes (`form: "count"`) for the object at `path`, Generate Test Data's whole request
 * (`form: "insert"`, `writtenTestData`: the function its row names for it, handed the path, the columns, the body's
 * `rows` and `unique`, the read-only mode and Studio's value writer), or a row action its object model declares opens (`form: "rowAction"`, `writtenRowAction`:
 * the function its row names for row actions, handed the path, the body's `action` and `kind` and the read-only mode),
 * answered as `{ text }`: the text the function the engine's dialect row names for that form answered, called on this
 * server with the object's path, the `columns` the body carries, each column's name and type alone, and the scope
 * (`requestScope`): whether the path names one key and the object's readable pieces, as the body states them, and the
 * read-only mode of the connection this route serves (`writePackageRequest`,
 * src/lib/provider-host/dialect-requests.ts). The form, the path, and the columns and the scope, or a row action's
 * action and kind, are read before anything else, so a malformed body calls nothing. The browser never runs a package's
 * code, so it fetches the text here.
 *
 * The engine is the record the body's connection resolves to (`{ resolves: "engine" }`), never an id the client names,
 * and nothing is opened: the function is handed no connection. The read-only mode is that resolved connection's
 * (`context.connection`, the record `resolveServedConnection` answered and the edit routes refuse by), and no member of
 * the body beside the connection is read for it: for a connection the operator serves (a `seed:` id, named or claimed)
 * the caller's copy is discarded and the operator's entry's mode holds; for a caller's own connection it is that
 * connection's own field, the caller's own setting and no grant. The mode only shapes the request's text: what a
 * statement may do is still decided when it runs. An engine whose dialect row and SQL statement facts name no request
 * functions is refused at 400 before any call, since Studio writes its requests in the browser, and so is a form its
 * package names no function for (`REQUEST_FORM_UNNAMED_SENTENCE`): a count asked of a row that offers none, or of an
 * SQL engine, whose count Studio writes. A function that declines the object
 * answers 422 with Studio's fixed sentence; one that threw or answered a refused value answers 502 with
 * `PackageFunctionError`'s sentence, which quotes nothing the function wrote and was logged once where it was raised.
 */
export async function POST(req: NextRequest) {
  return handleObjectRequest(
    req,
    "api/db/objects/request",
    async (engine, body, { connection }) => {
      const form = requireRequestForm(body);
      const path = requireObjectPath(body);
      if (form === "rowAction") return { text: writtenRowAction(engine, path, body, connection) };
      if (form === "insert") return { text: writtenTestData(engine, path, body, connection) };
      const columns = requireRequestColumns(body);
      const scope = requestScope(body, connection);
      if (!requestWrittenOnServer(engine)) throw new ObjectRouteError(NOT_WRITTEN_ON_SERVER_SENTENCE, 400);
      if (!requestFunctionNamed(engine, form)) throw new ObjectRouteError(REQUEST_FORM_UNNAMED_SENTENCE, 400);
      return { text: answeredRequest(() => writePackageRequest(engine, form, path, columns, scope)) };
    },
    { resolves: "engine" },
  );
}
