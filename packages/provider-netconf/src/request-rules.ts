/**
 * The rules a NETCONF read request is refused by, each by its own code, so the agent's reader answers the rule a
 * request broke and the language data states one refusal per rule (`readerRefusals.answered` in the manifest).
 *
 * A refusal of the console's parser (`read-request.ts`) and of the key path grammar (`keypath.ts`) is a
 * `RequestRuleError`: the package's `QueryError` (kind `query`), so the console still answers its sentence, carrying
 * the rule as well. The agent's reader (`agent-statement.ts`) reads the rule and passes any other error as a defect.
 */
import { QueryError } from "./kinds";

/** One rule of a NETCONF read request, by the code its refusal answers. */
export type NetconfRequestRule =
  /** The text is no JSON. */
  | "not-json"
  /** The JSON is no object: an array, a scalar or null. */
  | "not-an-object"
  /** An object naming neither a schema nor a datastore or a path. */
  | "no-shape"
  /** A schema request that names more than one module, or a module that is no string. */
  | "schema-shape"
  /** A read request holding a field neither shape names. */
  | "unknown-field"
  /** A key written twice in one object of the request, by any spelling JSON reads as the same key. */
  | "repeated-key"
  | "no-datastore"
  | "no-path"
  | "bad-limit"
  /** A datastore NETCONF has none of. */
  | "unknown-datastore"
  /** A path whose first node names no module. */
  | "no-module"
  /** A node or module name outside the YANG identifier grammar. */
  | "not-an-identifier"
  /** A list key holding a percent escape that is not valid. */
  | "malformed-escape"
  /** A list key holding the end-of-message separator. */
  | "separator-in-key"
  /** A path into, or the schema of, a module withheld from agent mode whole. */
  | "withheld-module";

/** A refusal of one rule of a read request: a `QueryError` whose sentence the console shows, and the rule's code. */
export class RequestRuleError extends QueryError {
  readonly rule: NetconfRequestRule;

  constructor(rule: NetconfRequestRule, message: string) {
    super(message);
    this.name = "RequestRuleError";
    this.rule = rule;
  }
}
