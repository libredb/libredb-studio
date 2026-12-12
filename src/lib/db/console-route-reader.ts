import {
  type ConsoleDialectSpec,
  type ConsoleRequest,
  parseConsole,
  RequestRefusal,
} from "@libredb/provider-sdk/console";
import type { ConsoleData } from "@libredb/provider-sdk/manifest";
import { declaredConsoleLanguage } from "./declared-console-table";
import type { OperationReader } from "./destructive-vocabulary";

/**
 * The confirmation gate's `console-route` reader: core's engine-neutral reader of a statement language that is the
 * console its engine states as data (`editor.language.consoleData`), which names the class of the one route a text
 * matches, read with the SDK's console grammar (`parseConsole` of `@libredb/provider-sdk/console`) over the table the
 * editor draws the same console from (./declared-console-table.ts).
 *
 * The rules it reads a stated class by:
 * - It answers a class name or nothing: it never completes or sends a request, and the one text it builds, a
 *   request's canonical form, it only reads back.
 * - A text the grammar refuses names nothing, so the gate asks (`read`), and is refused before anything is sent with
 *   the grammar's own sentence (`refuse`).
 * - A class is named only for a request whose every path parameter, decoded, is one plain segment: not empty, not
 *   `.` or `..`, and holding no `/`, `\`, `?`, `#`, `%` or C0 or C1 control character. A request whose parameter is
 *   not one names nothing, so the gate asks: the class of the route the text matched vouches only for a request the
 *   package sends to that same route. It is not refused here, so the package's own name rules answer it.
 * - A class is named only for a request whose canonical form, its route's template under the dialect's prefix with
 *   each path parameter written as `encodeURIComponent` of its decoded value, as a package sends it, names the same
 *   route. The grammar compares a template's literal segment with the segment as written, so a percent-encoded
 *   literal (`%70urge`) matches a sibling parameter route of the same method, while the package sends the literal
 *   route (`purge`): such a text names nothing, so the gate asks.
 * - A stated class counts only where the engine's register row grants the language under the digest that covers the
 *   console (`engineLanguageSha256` of libredb-studio-plugins/sdk/src/manifest/digests.ts), and the manifest validator
 *   holds the language's operations to every class other than read its routes state and its text bound to the
 *   dialect's.
 *
 * Pure: it reads nothing but its arguments, so the browser's gate and the server's compile the same reader from the
 * same data (`statementLanguageRow` in ./statement-language-row.ts).
 */
export interface ConsoleRouteReader {
  /** The class of the route `text` matches as a one-element list, or undefined where it names none. */
  readonly read: OperationReader;
  /** The grammar's sentence for a text it refuses, or undefined to send it. */
  readonly refuse: (text: string) => string | undefined;
}

/** A character a plain path segment never holds: a separator, an escape, or a C0 or C1 control character. */
const NOT_IN_PLAIN_SEGMENT = /[/\\?#%\u0000-\u001f\u007f-\u009f]/;

/** Whether `value`, a decoded path parameter, is one plain segment. */
function plainSegment(value: string): boolean {
  return value !== "" && value !== "." && value !== ".." && !NOT_IN_PLAIN_SEGMENT.test(value);
}

/**
 * The text of `request`'s canonical form: its method and its route's template under the dialect's prefix, each path
 * parameter `encodeURIComponent` of its decoded value, with the empty body a route that requires one takes. Its query
 * string is left out, since a query never decides the route.
 */
function canonicalText(spec: ConsoleDialectSpec, request: ConsoleRequest): string {
  const { route, params } = request;
  const path = route.template.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => encodeURIComponent(params[name]));
  return `${route.method} ${spec.pathPrefix}${path}${route.body === "required" ? "\n{}" : ""}`;
}

/**
 * The `console-route` reader of the console stated as `data` under Monaco id `monacoId`.
 *
 * Each of its functions throws what the grammar throws that is not a `RequestRefusal`, a host defect, which the
 * server's run gate reads as the gate asking.
 */
export function consoleRouteReader(monacoId: string, data: ConsoleData): ConsoleRouteReader {
  const { spec, routes } = declaredConsoleLanguage(monacoId, data);
  /** The request `text` is, or the grammar's refusal of it; any other throw passes. */
  const parsed = (text: string): ConsoleRequest | RequestRefusal => {
    try {
      return parseConsole(spec, routes, text);
    } catch (error) {
      if (error instanceof RequestRefusal) return error;
      throw error;
    }
  };
  const read: OperationReader = (text) => {
    const request = parsed(text);
    if (request instanceof RequestRefusal) return undefined;
    if (!Object.values(request.params).every((value) => plainSegment(value))) return undefined;
    const canonical = parsed(canonicalText(spec, request));
    if (canonical instanceof RequestRefusal || canonical.route !== request.route) return undefined;
    return [request.route.class];
  };
  const refuse = (text: string): string | undefined => {
    const request = parsed(text);
    return request instanceof RequestRefusal ? request.message : undefined;
  };
  return Object.freeze({ read, refuse });
}
