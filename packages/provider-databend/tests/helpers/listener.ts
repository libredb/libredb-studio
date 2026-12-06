/**
 * Local listeners for the package's wire tests, copied from Studio's node-transport fixtures
 * (tests/helpers/node-transport-fixtures.ts at the repository root), since a package's tests import nothing of
 * Studio's: `httpListener`, `httpsListener`, `closeAll`, `streamingAnswer` and `gzipOfZeros`, unchanged.
 *
 * Every listener binds a loopback address on a port the system picks, counts the connections it accepts, records every
 * request that reaches its handler, and is closed by closeAll(). So "nothing was sent" and "the socket was closed" are
 * measured on the server side, not assumed from the client's side.
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo, Server as NetServer, Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import { constants, createGzip } from "node:zlib";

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

export interface Pair {
  readonly cert: string;
  readonly key: string;
}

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

/** An HTTPS listener presenting `material`; with `clientCa`, it requires a client certificate that CA signed. */
export function httpsListener(
  material: Pair & { readonly clientCa?: string },
  handler: Handler,
  host = "127.0.0.1",
): Promise<Listener> {
  const seen: Seen[] = [];
  const server = createHttpsServer(
    {
      cert: material.cert,
      key: material.key,
      ...(material.clientCa === undefined
        ? {}
        : { ca: material.clientCa, requestCert: true, rejectUnauthorized: true }),
    },
    recording(handler, seen),
  );
  return observe(server, seen, host);
}

/** Closes every listener this process opened. */
export async function closeAll(): Promise<void> {
  await Promise.all(closers.splice(0).map((close) => close()));
}

/** An answer of `bytes` bytes of the letter a, written in 1 MiB pieces as the socket drains. */
export function streamingAnswer(bytes: number): Handler {
  return (_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    const piece = Buffer.alloc(1024 * 1024, 0x61);
    let left = bytes;
    const write = (): void => {
      while (left > 0) {
        const next = left >= piece.length ? piece : piece.subarray(0, left);
        left -= next.length;
        if (!response.write(next)) {
          response.once("drain", write);
          return;
        }
      }
      response.end();
    };
    write();
  };
}

/** A gzip stream of `bytes` zero bytes, compressed as a stream so the zeros are never held whole: about 1 MB per GiB. */
export async function gzipOfZeros(bytes: number): Promise<Buffer> {
  const gzip = createGzip({ level: constants.Z_BEST_COMPRESSION });
  const parts: Buffer[] = [];
  gzip.on("data", (part: Buffer) => parts.push(part));
  const ended = new Promise<void>((resolve, reject) => {
    gzip.on("end", resolve);
    gzip.on("error", reject);
  });
  const zeros = Buffer.alloc(16 * 1024 * 1024);
  for (let left = bytes; left > 0; left -= zeros.length) {
    const piece = left >= zeros.length ? zeros : zeros.subarray(0, left);
    if (!gzip.write(piece)) {
      // oxlint-disable-next-line no-await-in-loop -- backpressure: one 16 MiB piece in the compressor at a time.
      await new Promise((resolve) => gzip.once("drain", resolve));
    }
  }
  gzip.end();
  await ended;
  return Buffer.concat(parts);
}
