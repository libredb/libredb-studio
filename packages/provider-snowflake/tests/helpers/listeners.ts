/**
 * Local listeners for the package's wire tests: a copy of the parts of Studio's tests/helpers/node-transport-fixtures.ts
 * the transport and wire tests read (the plaintext listener, the raw listener and its answer), the certificates left
 * out, since a package's tests import nothing of Studio's.
 *
 * Every listener binds a loopback address on a port the system picks, counts the connections it accepts, records every
 * request that reaches its handler, and is closed by closeAll(). So "nothing was sent" and "no socket opened" are
 * measured on the server side, not assumed from the client's side.
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { type AddressInfo, createServer as createTcpServer, type Server as NetServer, type Socket } from "node:net";
import type { TLSSocket } from "node:tls";

export interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
  /** The TLS server name the client sent, false when it sent none; absent over plaintext. */
  readonly servername?: string | false;
}

export interface Listener {
  readonly port: number;
  /** Every request that reached the handler, in order. */
  readonly seen: Seen[];
  /** TCP connections accepted so far. */
  accepted(): number;
  /** Connections accepted and not yet closed. */
  open(): number;
  close(): Promise<void>;
}

export type Handler = (request: IncomingMessage, response: ServerResponse, body: string) => void;

const closers: Array<() => Promise<void>> = [];

function observe(server: NetServer, seen: Seen[], host: string): Promise<Listener> {
  let accepted = 0;
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      let closed = false;
      const close = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((done) => server.close(() => done()));
      };
      closers.push(close);
      resolve({
        port: (server.address() as AddressInfo).port,
        seen,
        accepted: () => accepted,
        open: () => sockets.size,
        close,
      });
    });
  });
}

function recording(handler: Handler, seen: Seen[]) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const socket = request.socket as Partial<TLSSocket>;
      seen.push({
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body,
        ...(socket.encrypted === true ? { servername: socket.servername ?? false } : {}),
      });
      handler(request, response, body);
    });
  };
}

/** A plaintext HTTP listener on `host` that hands each request, read whole, to `handler`. */
export function httpListener(handler: Handler, host = "127.0.0.1"): Promise<Listener> {
  const seen: Seen[] = [];
  return observe(createHttpServer(recording(handler, seen)), seen, host);
}

/** Closes every listener this process opened. */
export async function closeAll(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
}

/** A listener that records each request head byte for byte, as rawHttpListener does. */
export interface RawListener extends Listener {
  /** Every request head received, the request line and header lines as sent, without the closing blank line. */
  readonly heads: Buffer[];
}

/**
 * A raw node:net listener for byte-exact wire assertions (byte transport design 4): it splits what each socket sends
 * into request heads at each blank line, records every head as received, and writes back what `script` returns for
 * it, keeping the socket open, so keep-alive reuse is counted by `accepted()`. A node:http server is not used here
 * because its parsing of dot segments in a request path is not what a server receives. GET and HEAD carry no body, so
 * a blank line always ends one request.
 */
export function rawHttpListener(
  script: (head: Buffer, index: number) => Buffer,
  host = "127.0.0.1",
): Promise<RawListener> {
  const heads: Buffer[] = [];
  const server = createTcpServer((socket) => {
    // A client that destroys its socket mid-answer, as truncateAt does, resets the write; that is the test's subject.
    socket.on("error", () => {});
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (let end = pending.indexOf("\r\n\r\n"); end !== -1; end = pending.indexOf("\r\n\r\n")) {
        const head = Buffer.from(pending.subarray(0, end));
        pending = pending.subarray(end + 4);
        heads.push(head);
        const answer = script(head, heads.length - 1);
        if (!socket.destroyed) socket.write(answer);
      }
    });
  });
  return observe(server, [], host).then((listener) => ({ ...listener, heads }));
}

/** One raw HTTP/1.1 answer: the status line, each header line as given in UTF-8, a blank line, then `body`. */
export function rawAnswer(status: string, headerLines: readonly string[], body: Buffer | string = ""): Buffer {
  const head = `HTTP/1.1 ${status}\r\n${headerLines.map((line) => `${line}\r\n`).join("")}\r\n`;
  return Buffer.concat([Buffer.from(head, "utf8"), typeof body === "string" ? Buffer.from(body, "utf8") : body]);
}
