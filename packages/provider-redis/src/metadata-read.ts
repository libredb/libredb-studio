/**
 * What an agent's Redis read answers: one row per read, projected from the server's reply to names, counts and flags
 * alone, and the wording of a failure without the server's words, since a Redis error can repeat a key.
 *
 * Each operation of the closed table (`agent-statement.ts`) has a typed projection here, and `REDIS_METADATA_ONLY`
 * states them. No column's name comes from the server, and no reply is passed on as it came: the key a
 * request names is not echoed in its answer, and a reply that does not fit its column's kind refuses the whole answer,
 * as a stored value smuggled into a metadata field would look. The replies are those of
 * the package's tests/fixtures/<version>/agent-boundary/reader-info.json: integers come as digit strings (`stringNumbers`),
 * `TTL` answers -2 for a missing key and -1 for one with no expiry, and `OBJECT ENCODING` and `MEMORY USAGE` answer
 * nil for a missing key.
 */
import {
  declareMetadataOnly,
  type MetadataCell,
  type MetadataOnlyDeclaration,
  type MetadataProjection,
  MetadataProjectionError,
  projectMetadata,
} from "@libredb/provider-sdk/calls";
import type { RedisAgentOperation } from "./agent-statement";
import { ByteBudgetRefusal, QueryError, RowBudgetRefusal, TimeBudgetRefusal } from "./kinds";
import {
  byteBudgetSentence,
  measureResultBytes,
  type RedisAgentBudget,
  rowBudgetSentence,
  TIME_BUDGET_PREFIX,
} from "./read-only-budget";

/** One agent read's answer: its one projected row, and the time the read took in milliseconds. */
export interface RedisAgentAnswer {
  readonly fields: readonly string[];
  readonly rows: readonly Readonly<Record<string, MetadataCell>>[];
  readonly rowCount: number;
  readonly executionTime: number;
}

/** An integer reply as a number, or undefined when it is not one. */
function integerOf(reply: unknown): number | undefined {
  if (typeof reply === "number") return Number.isSafeInteger(reply) ? reply : undefined;
  if (typeof reply !== "string" || !/^-?\d{1,15}$/.test(reply)) return undefined;
  return Number(reply);
}

/** A non-negative integer reply, or the reply itself, which the projection then refuses. */
function countOf(reply: unknown): unknown {
  return integerOf(reply) ?? reply;
}

/** `EXISTS`'s 1 or 0 as a flag, or the reply itself, which the projection then refuses. */
function flagOf(reply: unknown): unknown {
  const value = integerOf(reply);
  return value === 1 ? true : value === 0 ? false : reply;
}

/** A time to live: -2 is no key, -1 a key with no expiry, any other value its remaining time. */
function ttlProjection(column: string): MetadataProjection<unknown> {
  return [
    {
      column: "exists",
      kind: "flag",
      read: (reply) => (integerOf(reply) === undefined ? reply : integerOf(reply) !== -2),
    },
    {
      column: "expires",
      kind: "flag",
      read: (reply) => {
        const value = integerOf(reply);
        return value === undefined ? reply : value >= 0;
      },
    },
    {
      column,
      kind: "count",
      optional: true,
      read: (reply) => {
        const value = integerOf(reply);
        return value === -1 || value === -2 ? null : countOf(reply);
      },
    },
  ];
}

const LENGTH: MetadataProjection<unknown> = [{ column: "length", kind: "count", read: countOf }];

const PROJECTIONS: Readonly<Record<RedisAgentOperation, MetadataProjection<unknown>>> = Object.freeze({
  DBSIZE: [{ column: "keys", kind: "count", read: countOf }],
  TYPE: [{ column: "type", kind: "name", read: (reply) => reply }],
  EXISTS: [{ column: "exists", kind: "flag", read: flagOf }],
  TTL: ttlProjection("ttl_seconds"),
  PTTL: ttlProjection("ttl_milliseconds"),
  STRLEN: LENGTH,
  LLEN: LENGTH,
  HLEN: LENGTH,
  SCARD: LENGTH,
  ZCARD: LENGTH,
  XLEN: LENGTH,
  "OBJECT ENCODING": [{ column: "encoding", kind: "name", optional: true, read: (reply) => reply }],
  "MEMORY USAGE": [{ column: "bytes", kind: "count", optional: true, read: countOf }],
});

/** Every operation's columns and their kinds, which the record states as the read-only execute's metadata only. */
export const REDIS_METADATA_ONLY: MetadataOnlyDeclaration = declareMetadataOnly(PROJECTIONS);

/** The answer of one read: its one projected row, refused past the row or byte budget rather than cut. */
export function redisAgentResult(
  op: RedisAgentOperation,
  reply: unknown,
  budget: RedisAgentBudget,
  executionTime: number,
): RedisAgentAnswer {
  const projected = projectMetadata(PROJECTIONS[op], [reply]);
  if (projected.rows.length > budget.maxResultRows) {
    throw new RowBudgetRefusal(rowBudgetSentence(projected.rows.length, budget.maxResultRows));
  }
  const bytes = measureResultBytes(projected.rows);
  if (bytes > budget.maxResultBytes) {
    throw new ByteBudgetRefusal(byteBudgetSentence(bytes, budget.maxResultBytes));
  }
  return { fields: projected.fields, rows: projected.rows, rowCount: projected.rows.length, executionTime };
}

/** The error codes a Redis error line may begin with that the agent's wording names; any other is "an error". */
const NAMED_CODES: ReadonlySet<string> = new Set([
  "ERR",
  "WRONGTYPE",
  "NOPERM",
  "LOADING",
  "BUSY",
  "MASTERDOWN",
  "MISCONF",
  "READONLY",
  "OOM",
  "CLUSTERDOWN",
  "MOVED",
  "ASK",
  "TRYAGAIN",
  "NOAUTH",
]);

const NOT_PASSED_ON =
  "The server's own words are not passed on to agent mode, since a Redis error can repeat a key or a value.";

export const REDIS_AGENT_FAILURE_SENTENCES = {
  wrongType: `The key holds a value of another type than this read measures: read its TYPE first, then the length read of that type. ${NOT_PASSED_ON}`,
  noPerm: `The agent's ACL user may not read the key this request names. ${NOT_PASSED_ON}`,
  /** `code` is one of `NAMED_CODES`, or none. */
  refused: (code: string | undefined): string =>
    `Redis refused the read${code === undefined ? "" : ` with ${code}`}. ${NOT_PASSED_ON}`,
} as const;

/** The first word of an error line, when it is a code the wording names. */
function codeOf(message: string): string | undefined {
  const match = /^([A-Z]{2,12}) /.exec(message);
  return match !== null && NAMED_CODES.has(match[1]) ? match[1] : undefined;
}

/** The error ioredis rejects a command with when its `commandTimeout` passes without an answer. */
export const REDIS_COMMAND_TIMED_OUT = "Command timed out";

/**
 * The agent's wording of a failure, or undefined for one the package passes on as it is (a refused connect, whose
 * words name the host and the credential's fate, never a key). A server's error line is worded by its code alone, a
 * deadline is the time budget's refusal, and a reply that fits no column is the projection's own sentence.
 */
export function redisAgentFailure(error: unknown, budget: RedisAgentBudget): QueryError | undefined {
  if (error instanceof MetadataProjectionError) return new QueryError(error.message);
  if (!(error instanceof Error)) return undefined;
  if (error.message === REDIS_COMMAND_TIMED_OUT) {
    return new TimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms`);
  }
  if (error.name !== "ReplyError") return undefined;
  const code = codeOf(error.message);
  const message =
    code === "WRONGTYPE"
      ? REDIS_AGENT_FAILURE_SENTENCES.wrongType
      : code === "NOPERM"
        ? REDIS_AGENT_FAILURE_SENTENCES.noPerm
        : REDIS_AGENT_FAILURE_SENTENCES.refused(code);
  return new QueryError(message);
}
