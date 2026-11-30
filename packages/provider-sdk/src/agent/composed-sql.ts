/**
 * The building blocks every composed agent statement shares (docs/providers/CONTRACT.md, clauses M-67 and M-68): the
 * refusal a composer throws and its reason codes, the catalog selector and its validation, the catalog read and plan
 * estimate shapes, and `equalsClause`, which writes a selector's narrowing with the literal writer it is handed.
 *
 * Studio's own engine overlays and a provider package's composers use the same functions, so one selector is refused
 * or narrowed the same way on both. Pure, engine-neutral and free of imports, so it loads in a browser as on a server.
 */

/**
 * How an engine asks for its estimating plan: a statement prefix, or a session mode the provider sets around the
 * statement it is given unchanged.
 */
export type AgentPlanEstimate =
  | {
      readonly kind: "prefix";
      /** A model that writes this prefix in front of its statement has it removed before the composer adds its own. */
      readonly prefix: string;
    }
  | { readonly kind: "session-mode"; readonly mode: "estimate-plan" };

/** Every reason a composer refuses a request, in the order `AgentComposedSqlDenyCode` states them. */
export const AGENT_COMPOSED_SQL_DENY_CODES = Object.freeze([
  "UNSUPPORTED_DIALECT",
  "INVALID_SELECTOR",
  "SELECTOR_UNSUPPORTED_BY_DIALECT",
  "INVALID_STATEMENT",
] as const);

export type AgentComposedSqlDenyCode =
  /**
   * This dialect has no verified composition: only an engine whose dialect supplies a catalog read is served one, and
   * anything else is refused rather than served a statement nobody ran against that engine's catalog.
   */
  | "UNSUPPORTED_DIALECT"
  /** Blank, over-long, or carrying a character that cannot be safely quoted. */
  | "INVALID_SELECTOR"
  /** A well-formed selector that has no meaning for this engine. */
  | "SELECTOR_UNSUPPORTED_BY_DIALECT"
  /** Nothing to explain. */
  | "INVALID_STATEMENT";

/**
 * Raised when no statement can honestly be composed. Studio maps it to a typed tool outcome; it is never surfaced as a
 * database failure, because no database was reached. A package bundles its own copy of the SDK, so Studio reads a
 * thrown value by its own data property `reasonCode`, never by its class.
 */
export class AgentComposedSqlError extends Error {
  constructor(
    message: string,
    public readonly reasonCode: AgentComposedSqlDenyCode,
  ) {
    super(message);
    this.name = "AgentComposedSqlError";
    Object.setPrototypeOf(this, AgentComposedSqlError.prototype);
  }
}

/**
 * The widest identifier limit among the engines Studio serves (128 characters; others allow 63 or 64). A selector
 * longer than any engine could name is not a narrowing request, and bounding it keeps a multi-megabyte string out of a
 * composed statement.
 */
export const MAX_CATALOG_SELECTOR_LENGTH = 128;

/**
 * Which inventory a catalog read asks for: four kinds rather than one wide statement, each one bounded read. Only
 * `statistics` reads estimates: what the engine already recorded about table sizes and column distributions, computing
 * nothing.
 */
export type AgentCatalogKind = "columns" | "relations" | "indexes" | "statistics";

export interface AgentCatalogSelector {
  /** Defaults to the column inventory, which is what a bare `inspect_schema` means. */
  readonly kind?: AgentCatalogKind;
  readonly schema?: string;
  readonly table?: string;
}

/** Catalog rows as a catalog read answers them: the columns in order, and each row keyed by those columns. */
export interface AgentCatalogRows {
  readonly fields: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
}

/**
 * How an engine reads its catalog: one composer per kind; the fold from a selector's schema to the name a policy target
 * declares, absent when the name is declared as written; the one retry a refused read may take, absent when there is
 * none; whether the composed statement is a command rather than a SELECT; and the row mapper, absent when the composed
 * statement answers the catalog rows itself.
 */
export interface AgentCatalogRead {
  readonly compose: Readonly<Record<AgentCatalogKind, (selector: AgentCatalogSelector) => string>>;
  readonly declaredSchema?: (schema: string) => string;
  readonly retry?: {
    /** Whether a database error is the one this retry answers. */
    readonly matches: (message: string) => boolean;
    /** The statement to send instead. A rewrite that changes nothing is not sent. */
    readonly rewrite: (sql: string) => string;
  };
  /**
   * Declared by an engine whose catalog answers only to a command, never to a SELECT. The statement fence admits such a
   * command only by identity, on the catalog read alone (clauses M-53 and M-69). A claim, granted only where the
   * engine's register row grants it as well.
   */
  readonly commandShaped?: true;
  /**
   * The rows of one kind as the engine answered them, turned into the catalog rows that kind reads as. Pure: it never
   * throws on an engine answer, never writes into it, keeps no row it was not given, and keys every row by the columns
   * it declares.
   */
  readonly mapRows?: (kind: AgentCatalogKind, rows: readonly Record<string, unknown>[]) => AgentCatalogRows;
}

/**
 * Validates one selector value and returns it trimmed: refused as `INVALID_SELECTOR` when blank, longer than
 * `MAX_CATALOG_SELECTOR_LENGTH`, or carrying any backslash, since the statement guard reads a quoted literal with
 * backslash escapes, so a trailing backslash would make the closing quote read as escaped. Any backslash is refused,
 * not only a trailing one, so the rule's boundary does not depend on where in the name the character sits.
 *
 * @throws {AgentComposedSqlError} `INVALID_SELECTOR`, naming `field`.
 */
export function assertSelector(value: string, field: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length === 0) {
    throw new AgentComposedSqlError(`catalog selector "${field}" must be a non-empty name`, "INVALID_SELECTOR");
  }
  if (trimmed.length > MAX_CATALOG_SELECTOR_LENGTH) {
    throw new AgentComposedSqlError(
      `catalog selector "${field}" is longer than ${MAX_CATALOG_SELECTOR_LENGTH} characters`,
      "INVALID_SELECTOR",
    );
  }
  if (trimmed.includes("\\")) {
    throw new AgentComposedSqlError(
      `catalog selector "${field}" carries a backslash, which no dialect-less reading of a quoted literal settles`,
      "INVALID_SELECTOR",
    );
  }
  return trimmed;
}

/**
 * `AND <column> = <literal>`, the literal written by `quoteLiteral`, the literal writer the engine's SQL writing names,
 * which Studio hands a package's composer; or nothing when the selector is absent.
 *
 * @throws {AgentComposedSqlError} `INVALID_SELECTOR` for a value `assertSelector` refuses.
 */
export function equalsClause(
  column: string,
  value: string | undefined,
  field: string,
  quoteLiteral: (value: string) => string,
): string {
  if (value === undefined) return "";
  return ` AND ${column} = ${quoteLiteral(assertSelector(value, field))}`;
}
