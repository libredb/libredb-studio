/**
 * A local listener that completes the TLS handshake from the first byte, as a TLS-only mongod does, presenting one
 * leaf, and counts what the client did: the port of Studio's tunnel TLS harness (tests/helpers/tunnel-tls.ts in
 * Studio's tree at 99045ca7a), with no preamble, since a TLS-only mongod sends none.
 *
 * "Accepted" is measured on the server side: the listener completed the handshake and then received application data,
 * which a client sends only once it took the certificate. The listener closes that connection at once, so a client
 * that took the certificate fails right after. Every order is set by what the listener records before it closes the
 * socket, never by a timer.
 */
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { TLSSocket } from "node:tls";
import type { Leaf } from "./tls-material";

export interface TlsListener {
  readonly port: number;
  /** Connections that completed the handshake and then received application data: the client took the certificate. */
  applicationData(): number;
  close(): Promise<void>;
}

/** A listener on `host` (127.0.0.1 when absent) presenting `leaf` from the first byte. */
export function tlsListener(options: { readonly leaf: Leaf; readonly host?: string }): Promise<TlsListener> {
  let applicationData = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((raw) => {
    sockets.add(raw);
    raw.on("close", () => sockets.delete(raw));
    raw.on("error", () => {});
    const secure = new TLSSocket(raw, { isServer: true, cert: options.leaf.cert, key: options.leaf.key });
    secure.on("error", () => {});
    secure.once("data", () => {
      applicationData += 1;
      secure.destroy();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, options.host ?? "127.0.0.1", () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        applicationData: () => applicationData,
        close: async () => {
          for (const socket of sockets) socket.destroy();
          await new Promise<void>((done) => server.close(() => done()));
        },
      });
    });
  });
}

/** How many connections `listener` saw take its certificate while `run` ran. */
export async function applicationDataDuring(listener: TlsListener, run: () => Promise<unknown>): Promise<number> {
  const before = listener.applicationData();
  await run();
  return listener.applicationData() - before;
}
