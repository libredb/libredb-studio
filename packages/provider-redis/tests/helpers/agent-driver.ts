/**
 * A stand-in for ioredis that answers what Redis 8.10.2 answered each agent principal, from the package's captures
 * (tests/fixtures/8.10.2/agent-boundary/), handed to the record as its driver (`seams.driver`). It is the legacy
 * agent-provider suite's `mock.module("ioredis")` double as a class: the proof's round trip through `pipeline()`, a
 * table read through `call()`, the `SELECT` of a numbered database through `select()`.
 *
 * `AgentServer` is the server and the record of what reached it: each client's options, the commands and pipelines it
 * sent, the database it selected and whether it was closed. Its members a test sets stand for a principal, the probe
 * answers of a mid-run grant, a driver that fails the whole round trip, a reply or a failure in place of the next
 * table read, an error the driver emits while connecting (the connect still resolves, as a timed-out sign-in does), and
 * a `SELECT` that rejects.
 */
import type Redis from "ioredis";
import type { RedisOptions } from "ioredis";
import type { RedisDriver } from "../../src/client";
import { type CapturedStep, principalCapture, probeLabel, stepFor } from "./redis-agent";

const VERSION = "8.10.2";

/** A server error reply, shaped as ioredis 5.11.1 delivers one. */
export function agentReplyError(message: string): Error {
  const error = new Error(message);
  error.name = "ReplyError";
  return error;
}

/** What one client sent and how it ended. */
export interface AgentClientRecord {
  readonly options: RedisOptions;
  readonly calls: string[][];
  readonly pipelines: string[][][];
  selected?: number;
  disconnected: boolean;
}

/** The server every client of one test reaches. */
export class AgentServer {
  /** Which captured principal the server answers as. */
  principal = "reader-info";
  /** Probe answers in place of the principal's own (a mid-run grant's two passes). */
  probeOverride: readonly CapturedStep[] | undefined = undefined;
  /** An error the driver fails the whole proof round trip with, as it does every command of a reply it cannot read. */
  proofFailure: Error | undefined = undefined;
  /** A reply in place of the next table read's, or an error to fail it with. */
  readOverride: { readonly reply?: unknown; readonly error?: Error } | undefined = undefined;
  /** An error the driver emits while the next connection connects, which still resolves. */
  connectingError: Error | undefined = undefined;
  /** An error `SELECT` rejects with. */
  selectError: Error | undefined = undefined;
  /** Every client, in the order it was made. */
  readonly opened: AgentClientRecord[] = [];

  readonly driver: RedisDriver = (options) => new AgentClient(this, options) as unknown as Redis;

  /** The answer `HELLO 2` or one probe gets: the capture's, or the override's. */
  probeAnswer(argv: readonly string[]): [Error | null, unknown] {
    if (argv[0] === "HELLO") {
      const hello = stepFor(principalCapture(VERSION, "reader-info").outside, ["HELLO", "2"]) as CapturedStep;
      return hello.outcome === "ok" ? [null, hello.reply] : [agentReplyError(hello.error ?? ""), undefined];
    }
    const probes = this.probeOverride ?? principalCapture(VERSION, this.principal).probes;
    const step = probes.find((probe) => probeLabel(probe.argv) === probeLabel(argv));
    if (step === undefined) throw new Error(`no captured probe for ${argv.join(" ")}`);
    return step.outcome === "ok" ? [null, step.reply] : [agentReplyError(step.error ?? ""), undefined];
  }
}

class AgentClient {
  status: "wait" | "ready" | "end" = "wait";
  private readonly record: AgentClientRecord;
  private readonly listeners: Array<(error: Error) => void> = [];

  constructor(
    private readonly server: AgentServer,
    options: RedisOptions,
  ) {
    this.record = { options, calls: [], pipelines: [], disconnected: false };
    server.opened.push(this.record);
  }

  on(event: string, listener: (error: Error) => void): this {
    if (event === "error") this.listeners.push(listener);
    return this;
  }

  async connect(): Promise<void> {
    const error = this.server.connectingError;
    if (error !== undefined) for (const listener of this.listeners) listener(error);
    this.status = "ready";
  }

  async select(db: number): Promise<"OK"> {
    if (this.server.selectError !== undefined) throw this.server.selectError;
    this.record.selected = db;
    return "OK";
  }

  async call(command: string, ...args: string[]): Promise<unknown> {
    const argv = [command, ...args];
    this.record.calls.push(argv);
    const override = this.server.readOverride;
    if (override !== undefined) {
      if (override.error !== undefined) throw override.error;
      return override.reply;
    }
    const step = stepFor(principalCapture(VERSION, this.server.principal).table, argv);
    if (step === undefined) throw new Error(`no captured read for ${argv.join(" ")}`);
    if (step.outcome === "error") throw agentReplyError(step.error ?? "");
    return step.reply;
  }

  pipeline(): unknown {
    const queued: string[][] = [];
    this.record.pipelines.push(queued);
    const server = this.server;
    const pipeline = {
      call(command: string, ...args: string[]) {
        queued.push([command, ...args]);
        return pipeline;
      },
      async exec(): Promise<[Error | null, unknown][]> {
        const failure = server.proofFailure;
        if (failure !== undefined) return queued.map((): [Error, undefined] => [failure, undefined]);
        return queued.map((argv) => server.probeAnswer(argv));
      },
    };
    return pipeline;
  }

  disconnect(): void {
    this.record.disconnected = true;
    this.status = "end";
  }

  async quit(): Promise<"OK"> {
    this.disconnect();
    return "OK";
  }
}
