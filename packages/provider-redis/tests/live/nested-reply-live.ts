/**
 * Live Redis check: a reply nested deeper than the runtime's stack fails its command with a named error, and the
 * connection serves the next command.
 *
 * A Lua table comes back from `EVAL` and `EVAL_RO` as nested RESP arrays, so this script asks a real server for tables
 * nested 1000 and 7990 levels deep through the record's `console.execute`, the call Studio's editor route makes, and
 * checks for each: what the caller got, that a PING after it answers, and that no error escaped a call meanwhile.
 * ioredis 5.11.1 reads replies inside its socket `data` listener, and the package's patches/ioredis@5.11.1.patch sends
 * a parser throw down ioredis's fatal-error path, which rejects the command in flight; the editor session keeps
 * ioredis's default retry strategy and reconnects for the next one. Ported from Studio's legacy
 * tests/live/redis-nested-reply-live.ts at ee6a8a52f, which ran the same checks through the legacy provider's `query()`.
 *
 * Which stack overflows on the deeper table, the parser's or the package's own decoding of the reply, depends on the
 * runtime and on how far it has optimized the parser, so the check accepts either named error, `Redis error: Maximum
 * call stack size exceeded` with or without ioredis's `Please report this.`, thrown as the record's `query` kind, and
 * on Bun also an answer. tests/integration/driver.test.ts holds the parser path itself with a reply no stack holds.
 *
 * Without the patch the case allocates without bound, so CI runs this script under `timeout 300`, and its Node bundle
 * under `--max-old-space-size=256` as well; the container runs with `--memory 512m`. It is NOT in `bun run test`: the
 * runner runs only `*.test.ts` files. CI runs it in the "Functional Smoke (PostgreSQL, MongoDB, RabbitMQ)" job of
 * .github/workflows/ci.yml, under Bun and then under Node through `bun build --target=node`. It needs Docker and
 * nothing else:
 *
 *   bun packages/provider-redis/tests/live/nested-reply-live.ts
 *
 * The container publishes on a loopback port Docker picks and its name carries a per-run suffix.
 * `LIBREDB_LIVE_REDIS_CONTAINER_PREFIX` replaces the name's prefix for a local run.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { type CallContext, envReader, type OpenPolicy } from "@libredb/provider-sdk/calls";
import { PROVIDER_ERROR_KEY } from "@libredb/provider-sdk/errors";
import { type RedisHandle, redisProviderImpl } from "../../src/provider";

const REDIS_CONTAINER = `${process.env.LIBREDB_LIVE_REDIS_CONTAINER_PREFIX ?? "libredb-live-nested-reply-redis"}-${randomBytes(4).toString("hex")}`;
const RUNTIME = typeof Bun === "undefined" ? "node" : "bun";
/** The parser's overflow carries ioredis's fatal-error ending; an overflow in the package's decoding does not. */
const NESTING_FAILED = /^Redis error: Maximum call stack size exceeded\.?(?:\. Please report this\.)?$/;
/** The editor's policy, the one Studio opens a console session under. */
const EDITOR: OpenPolicy = {
  readOnly: false,
  sendsStatements: true,
  allowExternalFileAccess: false,
  refuseWrites: false,
  managed: false,
  literalSeedFile: false,
};

/** Every error that escaped a call instead of reaching its caller, in order. */
const processEvents: string[] = [];
process.on("uncaughtException", (error) => processEvents.push(`uncaughtException: ${error.message}`));
process.on("unhandledRejection", (reason) =>
  processEvents.push(`unhandledRejection: ${reason instanceof Error ? reason.message : String(reason)}`),
);

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A call with `ms` left on the wall clock, its signal aborting when they pass, as Studio's host builds one. */
function call(ms: number): CallContext {
  return { deadline: Date.now() + ms, signal: AbortSignal.timeout(ms), env: envReader([], () => undefined) };
}

async function startRedis(): Promise<number> {
  docker(["run", "-d", "--rm", "--memory", "512m", "--name", REDIS_CONTAINER, "-p", "127.0.0.1::6379", "redis:8.10.2"]);
  const binding = docker(["port", REDIS_CONTAINER, "6379/tcp"]).trim().split("\n")[0] ?? "";
  const port = Number(binding.slice(binding.lastIndexOf(":") + 1));
  if (!Number.isInteger(port) || port <= 0) throw new Error(`Docker published no port for ${REDIS_CONTAINER}`);
  for (let i = 0; i < 60; i++) {
    try {
      if (docker(["exec", REDIS_CONTAINER, "redis-cli", "ping"]).trim() === "PONG") return port;
    } catch {
      // Not accepting connections yet.
    }
    // oxlint-disable-next-line no-await-in-loop
    await sleep(1000);
  }
  throw new Error(`live redis container ${REDIS_CONTAINER} did not answer PING within 60 s`);
}

/** A script whose answer is a Lua table nested `depth` levels deep around the integer 1. */
function nestedScript(verb: "EVAL" | "EVAL_RO", depth: number): string {
  return `${verb} "local root = {} local cur = root for i = 1, ${depth} do local nxt = {} cur[1] = nxt cur = nxt end cur[1] = 1 return root" 0`;
}

/** How a call settled: the error it rejected with, or `undefined` when it answered. Never left pending. */
async function settle(run: () => Promise<unknown>): Promise<Error | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("still pending after 10 s")), 10_000);
  });
  try {
    await Promise.race([run(), pending]);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  } finally {
    clearTimeout(timer);
  }
}

/** The provider error kind the record's failure carries, as Studio's host reads it. */
function kindOf(error: Error): unknown {
  const record = Object.getOwnPropertyDescriptor(error, PROVIDER_ERROR_KEY)?.value as { kind?: unknown } | undefined;
  return record?.kind;
}

const record = redisProviderImpl();

/** One console run of `statement`, its answer's results read and closed, as the editor route reads them. */
async function execute(handle: RedisHandle, statement: string): Promise<void> {
  const answer = await record.console.execute(handle, { statement, page: { unlimited: true } }, call(8_000));
  for (const result of answer.results) {
    // oxlint-disable-next-line no-await-in-loop -- each result is read and closed in turn, as the route does.
    await result.next({ maxRows: 10, maxBytes: 65_536, measure: (row) => JSON.stringify(row).length });
    // oxlint-disable-next-line no-await-in-loop
    await result.close();
  }
}

async function check(handle: RedisHandle, verb: "EVAL" | "EVAL_RO", depth: number): Promise<void> {
  const label = `${verb} of a table nested ${depth} levels deep, on ${RUNTIME}`;
  processEvents.length = 0;
  const error = await settle(() => execute(handle, nestedScript(verb, depth)));
  const mayAnswer = depth <= 1000 || RUNTIME === "bun";
  const named = error !== undefined && kindOf(error) === "query" && NESTING_FAILED.test(error.message);
  if (error === undefined ? !mayAnswer : !named) {
    const got = error === undefined ? "answered" : `${String(kindOf(error))}: ${error.message}`;
    throw new Error(`${label}: ${got} (escaped errors: ${processEvents.join(" | ") || "none"})`);
  }
  const ping = await settle(() => execute(handle, "PING"));
  if (ping !== undefined) throw new Error(`${label}: the PING after it failed: ${ping.message}`);
  await sleep(300);
  if (processEvents.length > 0) throw new Error(`${label}: escaped errors: ${processEvents.join(" | ")}`);
  console.log(`ok   ${label}: ${error === undefined ? "answered" : error.message}; the next PING answered`);
}

async function main(): Promise<void> {
  try {
    const port = await startRedis();
    console.log(`Redis container ${REDIS_CONTAINER} started on 127.0.0.1:${port}`);
    const { handle } = await record.open({
      ...call(30_000),
      engine: "redis",
      connectionId: "live-redis-nested-reply",
      connection: { host: "127.0.0.1", port },
      egress: { blocksPrivateHosts: false, source: "default" },
      trust: { certificates: [] },
      policy: EDITOR,
    });
    let failure: unknown;
    try {
      for (const verb of ["EVAL", "EVAL_RO"] as const) {
        // oxlint-disable-next-line no-await-in-loop
        for (const depth of [1000, 7990]) await check(handle, verb, depth);
      }
    } catch (error) {
      failure = error;
    }
    // Bounded: a connection left waiting never answers the QUIT a close sends.
    const closed = await settle(() => record.close(handle, call(10_000)));
    if (failure !== undefined) throw failure;
    if (closed !== undefined) throw new Error(`close after the checks: ${closed.message}`);
  } catch (error) {
    console.error("FAIL live Redis nested-reply check");
    console.error(error);
    // exitCode, not process.exit(1): exit would skip the finally below and leave the container running.
    process.exitCode = 1;
  } finally {
    try {
      docker(["rm", "-f", REDIS_CONTAINER]);
    } catch {
      // Container may not exist or may already have been removed.
    }
  }
}

await main();
