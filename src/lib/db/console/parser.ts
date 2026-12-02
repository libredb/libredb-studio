import {
  type ConsoleRefusalCode,
  type ConsoleRequest,
  type ConsoleText,
  type ConsoleDialectSpec,
  type RouteSpec,
  ConsoleRefusal as SdkConsoleRefusal,
  consoleTokens as sdkConsoleTokens,
  parseConsole as sdkParseConsole,
  readConsoleBody as sdkReadConsoleBody,
} from "@libredb/provider-sdk/console";
import type { TaggedObject } from "./tagged-json";
import { RequestRefusal } from "./dialect";

/**
 * The console grammar's one reader, the SDK's console entry (`@libredb/provider-sdk/console`), with core's error class
 * added and nothing else: a text is comment lines, one request line and one JSON object, refused by name at the first
 * rule it breaks.
 *
 * Core answers a legacy provider's error by class, so a legacy console's refusal must be a `QueryError`. The SDK's
 * `ConsoleRefusal` is a plain `Error`, so each of the three readers here is the SDK's, called inside `raisedAsCore`,
 * which raises the SDK's refusal as core's `ConsoleRefusal` with the same reason, sentence, place and key, and the
 * SDK's refusal as its `cause`; any other throw passes as it is. The binding leaves with the last legacy console
 * engine, when the confirmation gate and the editor read the SDK's classes directly.
 */
export type { ConsoleRefusalCode, ConsoleRequest, ConsoleText } from "@libredb/provider-sdk/console";

/**
 * A console text the grammar refuses, with the rule's code and the 1-based line and column it names.
 *
 * The rule's code is `reason`, not `code`: every `DatabaseError` already carries `code`, the API error code the
 * routes map, which a `ConsoleRefusalCode` cannot replace. A reader that branches on the grammar's rule reads
 * `reason`.
 */
export class ConsoleRefusal extends RequestRefusal {
  constructor(
    public readonly reason: ConsoleRefusalCode,
    sentence: string,
    public readonly line: number,
    public readonly column: number,
    key: string | null = null,
  ) {
    super(`${sentence} (line ${line}, column ${column})`, 0, key);
    this.name = "ConsoleRefusal";
    Object.setPrototypeOf(this, ConsoleRefusal.prototype);
  }
}

/** `read`'s answer, with the SDK grammar's refusal raised as core's `ConsoleRefusal`. */
function raisedAsCore<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof SdkConsoleRefusal)) throw error;
    const refusal = new ConsoleRefusal(error.reason, error.sentence, error.line, error.column, error.key);
    // Not enumerable, as `new Error(message, { cause })` writes it: `QueryError`'s constructor takes no options.
    Object.defineProperty(refusal, "cause", { value: error, enumerable: false, writable: true, configurable: true });
    throw refusal;
  }
}

/** The SDK's `consoleTokens`: the text read within the dialect's bounds, and where its request line is. */
export function consoleTokens(spec: ConsoleDialectSpec, text: string, comments = false): ConsoleText {
  return raisedAsCore(() => sdkConsoleTokens(spec, text, comments));
}

/** The SDK's `readConsoleBody`: the body of a text the lexer read, or null when there is none. */
export function readConsoleBody(spec: ConsoleDialectSpec, text: ConsoleText): TaggedObject | null {
  return raisedAsCore(() => sdkReadConsoleBody(spec, text));
}

/** The SDK's `parseConsole`: one console text read as one request against the route table. */
export function parseConsole<Op extends string>(
  spec: ConsoleDialectSpec,
  routes: readonly RouteSpec<Op>[],
  text: string,
): ConsoleRequest<Op> {
  return raisedAsCore(() => sdkParseConsole(spec, routes, text));
}
