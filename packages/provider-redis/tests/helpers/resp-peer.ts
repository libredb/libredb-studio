/**
 * An in-process RESP peer on loopback, for the tests that run the real ioredis from the workspace install: it reads
 * each command a client sends (RESP arrays of bulk strings, the only form ioredis writes), records it, and answers what
 * the test's handler answers, in order.
 *
 * A reply is written in RESP2: `{ status }` a simple string, `{ error }` an error line, `{ integer }` an integer, a
 * string a bulk string, `null` a nil bulk, an array an array. The handler may answer a promise, which holds that reply
 * and every later one on the connection until it settles, as a server busy with one command does: a test releases it
 * when it has asserted what it needs while the command waits.
 *
 * What ioredis 5.11.1 sends on its own while connecting is answered here unless the handler answers it first: `AUTH`
 * and `SELECT` OK, `CLIENT` (SETINFO) OK, `INFO` a server section with no `loading` field, so the ready check passes,
 * and `READONLY` OK.
 */
import { createServer, type Server, type Socket } from "node:net";

export type RespReply =
  | { readonly status: string }
  | { readonly error: string }
  | { readonly integer: number }
  | string
  | null
  | readonly RespReply[];

/** Answers one command, its words as sent; undefined leaves it to the peer's own answer. */
export type RespHandler = (words: readonly string[]) => RespReply | Promise<RespReply> | undefined;

/** The answer to what ioredis sends while connecting, when the handler leaves it. */
function connectingReply(words: readonly string[]): RespReply {
  const command = words[0]?.toUpperCase();
  if (command === "INFO") return "# Server\r\nredis_version:8.10.2\r\n";
  if (command === "AUTH" || command === "SELECT" || command === "CLIENT" || command === "READONLY") {
    return { status: "OK" };
  }
  return { error: `ERR unknown command '${words[0] ?? ""}'` };
}

function isReplyList(reply: RespReply): reply is readonly RespReply[] {
  return Array.isArray(reply);
}

function encode(reply: RespReply): string {
  if (reply === null) return "$-1\r\n";
  if (typeof reply === "string") return `$${Buffer.byteLength(reply)}\r\n${reply}\r\n`;
  if (isReplyList(reply)) return `*${reply.length}\r\n${reply.map(encode).join("")}`;
  if ("status" in reply) return `+${reply.status}\r\n`;
  if ("error" in reply) return `-${reply.error}\r\n`;
  return `:${reply.integer}\r\n`;
}

/**
 * The commands complete at the head of `buffer`, and the bytes after them. A command is an array of bulk strings;
 * anything else is a fault of the test's client, and throws.
 */
function readCommands(buffer: Buffer): { readonly commands: string[][]; readonly rest: Buffer } {
  const commands: string[][] = [];
  let at = 0;
  for (;;) {
    const parsed = readCommand(buffer, at);
    if (parsed === undefined) return { commands, rest: buffer.subarray(at) };
    commands.push(parsed.words);
    at = parsed.next;
  }
}

function readLine(buffer: Buffer, at: number): { readonly line: string; readonly next: number } | undefined {
  const end = buffer.indexOf("\r\n", at);
  return end === -1 ? undefined : { line: buffer.toString("utf8", at, end), next: end + 2 };
}

function readCommand(buffer: Buffer, start: number): { readonly words: string[]; readonly next: number } | undefined {
  const header = readLine(buffer, start);
  if (header === undefined) return undefined;
  if (!header.line.startsWith("*")) throw new Error(`the peer reads RESP arrays only, got ${header.line}`);
  const count = Number(header.line.slice(1));
  const words: string[] = [];
  let at = header.next;
  for (let index = 0; index < count; index += 1) {
    const length = readLine(buffer, at);
    if (length === undefined) return undefined;
    if (!length.line.startsWith("$")) throw new Error(`the peer reads bulk strings only, got ${length.line}`);
    const size = Number(length.line.slice(1));
    if (buffer.length < length.next + size + 2) return undefined;
    words.push(buffer.toString("utf8", length.next, length.next + size));
    at = length.next + size + 2;
  }
  return { words, next: at };
}

/** A running peer: its port, every command it read in order, and its close. */
export class RespPeer {
  private constructor(
    private readonly server: Server,
    readonly port: number,
    readonly commands: readonly string[][],
    private readonly sockets: Set<Socket>,
  ) {}

  /** Starts a peer on an ephemeral loopback port answering through `handler`. */
  static async start(handler: RespHandler): Promise<RespPeer> {
    const commands: string[][] = [];
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      let pending: Buffer = Buffer.alloc(0);
      let answered: Promise<void> = Promise.resolve();
      socket.on("data", (chunk: Buffer) => {
        const read = readCommands(Buffer.concat([pending, chunk]));
        pending = read.rest;
        for (const words of read.commands) {
          commands.push(words);
          const reply = handler(words) ?? connectingReply(words);
          answered = answered.then(async () => {
            const settled = await reply;
            if (!socket.destroyed) socket.write(encode(settled));
          });
        }
      });
      socket.on("error", () => socket.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("the peer has no TCP address");
    return new RespPeer(server, address.port, commands, sockets);
  }

  /** The commands read whose first word is `command`, case-insensitively. */
  sent(command: string): string[][] {
    return this.commands.filter((words) => words[0]?.toUpperCase() === command.toUpperCase());
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
