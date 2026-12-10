/**
 * The agent's reads under the read-only profile: the proof a session opened for the profile is held to at its open,
 * and one agent command on a connection of its own, proved again right before it. Ported from Studio's legacy provider
 * (src/lib/db/providers/keyvalue/redis.ts at ee6a8a52f: `pipelineRoundTrip`, the proof in `connect`, `queryReadOnly`)
 * with its readings and sentences.
 *
 * THE PROOF IS ASKED AGAIN BEFORE EVERY COMMAND, on the command's own connection, with no verdict kept from the open or
 * from the command before: an ACL changed between two commands (a write granted mid-run) is refused at the next one,
 * which is never sent. The closed command table (`agent-statement.ts`) stays the boundary on top of the proof: a
 * command outside it is refused before any connection opens.
 *
 * ONE CONNECTION PER COMMAND, CLOSED AFTER IT, so no state a command could leave reaches the next. It is opened within
 * the read's call with the call's time left as its connect wait and as every command's timeout, with no reconnect and
 * no offline queue (`redisDriverOptions`), and every wait on it ends when the call's signal aborts (`within`).
 *
 * HOW A FAILURE IS WORDED. The answer is the metadata-only projection, refused past the row or byte budget rather than
 * cut (`metadata-read.ts`); a server's error line is worded by its code alone, since a Redis error can repeat a key;
 * the call's deadline, whether the connect, the proof or the command reached it, is the time budget's refusal, as
 * legacy read the driver's own "Command timed out"; the caller's stop stays a cancel; a failure the driver gave
 * without a reply is the editor's "Redis error: ..." with its message alone, never the driver's error object.
 */
import type Redis from "ioredis";
import type { RedisAgentPlan } from "./agent-statement";
import { connectFailure, isServerErrorReply, openRedisClient, type RedisClientHold, redisError } from "./client";
import {
  ExecutionProfileError,
  isRedisFailure,
  RefusedBeforeSendError,
  TimeBudgetRefusal,
  TimeoutError,
} from "./kinds";
import { type RedisAgentAnswer, redisAgentFailure, redisAgentResult } from "./metadata-read";
import { type RedisAgentBudget, TIME_BUDGET_PREFIX } from "./read-only-budget";
import { proveRedisReadOnly, type RedisRoundTrip, redisAgentUser } from "./read-only-proof";
import { isStop, type RedisSession, SESSION_CLOSED } from "./session";
import { type CallTime, within } from "./time";

/** The pipeline surface the round trip reads: ioredis's `pipeline()`, one `call` per command, one `exec`. */
interface RedisPipeline {
  call(command: string, ...args: string[]): RedisPipeline;
  exec(): Promise<[Error | null, unknown][] | null>;
}

/**
 * One round trip of commands on `client`, each answered in order with its reply or the server's error line. A command
 * the server did not answer, timed out or dropped with its connection, raises the client's own error instead, so the
 * proof never reads a failed round trip as a verdict.
 */
function pipelineRoundTrip(client: Redis): RedisRoundTrip {
  return async (commands) => {
    const pipeline = client.pipeline() as unknown as RedisPipeline;
    for (const [command, ...args] of commands) pipeline.call(command, ...args);
    const results = (await pipeline.exec()) ?? [];
    return commands.map((_, index) => {
      const [error, reply] = results[index] ?? [new Error("Redis answered no reply to a command of the round trip")];
      if (error && !isServerErrorReply(error)) throw error;
      return error ? { ok: false as const, error: error.message } : { ok: true as const, reply };
    });
  };
}

/**
 * Proves the session's ACL user `user` reads only, on the session's own client, within the open's `call`. The proof's
 * verdicts leave as they are; a round trip the driver failed without a reply is a connect that failed, and the
 * call's stop leaves as itself. The client is closed on any failure.
 */
export async function proveRedisSession(session: RedisSession, user: string, call: CallTime): Promise<void> {
  const { client } = session.hold;
  try {
    await within(call, "connect", () => proveRedisReadOnly(pipelineRoundTrip(client), user));
  } catch (error) {
    client.disconnect();
    if (error instanceof ExecutionProfileError || isStop(error)) throw error;
    throw connectFailure(error, session.options.address);
  }
}

/** The agent's refusal of a read the call's deadline reached: the time budget, as legacy worded the driver's timeout. */
function timeBudgetRefusal(budget: RedisAgentBudget): TimeBudgetRefusal {
  return new TimeBudgetRefusal(`${TIME_BUDGET_PREFIX}: no answer within ${budget.statementTimeoutMs}ms`);
}

/**
 * One admitted agent command (`plan`) under `budget`, within `call`: a connection of its own in the session's
 * database, the proof, the command, the projection; closed after it, whatever it answered.
 */
export async function runRedisAgentRead(
  session: RedisSession,
  plan: RedisAgentPlan,
  budget: RedisAgentBudget,
  call: CallTime,
): Promise<RedisAgentAnswer> {
  if (session.closed) throw new RefusedBeforeSendError(SESSION_CLOSED);
  const started = call.now();
  const user = redisAgentUser(session.options.username);
  let hold: RedisClientHold | undefined;
  try {
    hold = await openRedisClient(
      session.driver,
      session.options,
      { db: session.options.database, agentProfile: session.agentProfile, oneCommand: true },
      call,
    );
    const { client } = hold;
    await within(call, "command", () => proveRedisReadOnly(pipelineRoundTrip(client), user));
    const [command, ...args] = plan.argv;
    const reply: unknown = await within(call, "command", () => client.call(command, ...args));
    return redisAgentResult(plan.op, reply, budget, call.now() - started);
  } catch (error) {
    if (error instanceof TimeoutError) throw timeBudgetRefusal(budget);
    // The package's own failures leave as they are: the proof's verdicts, a refused connect or SELECT, a budget
    // refusal, the caller's stop.
    if (isRedisFailure(error)) throw error;
    const worded = redisAgentFailure(error, budget);
    if (worded !== undefined) throw worded;
    if (hold === undefined) throw error;
    throw redisError(hold, error);
  } finally {
    hold?.client.disconnect();
  }
}
