/**
 * An in-process NETCONF device over real SSH, for the tests that run the package's built bundle: ssh2's own `Server`
 * on 127.0.0.1, a host key generated per run, any account accepted, and a netconf subsystem that answers with the
 * Netopeer2 2.8.7 capture (`tests/fixtures/session.json`): its hello, then its recorded replies in order, each
 * request's reply the capture's next exchange (the open's YANG library read and datastore list), and `<ok/>` to a
 * close-session. The device speaks first, as Netopeer2 does, and both sides use the chunked framing the capture's
 * base 1.1 hello settles.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { type ServerChannel, Server as SshServer, utils } from "ssh2";
import { fingerprintOf } from "../../src/hostkey";

interface Capture {
  readonly hello: readonly string[];
  readonly exchanges: readonly { readonly request: string; readonly chunks: readonly string[] }[];
}

const CAPTURE = JSON.parse(readFileSync(path.resolve(import.meta.dir, "../fixtures/session.json"), "utf8")) as Capture;

const NC = 'xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"';

/** One device: where it listens, the pin of its host key, and how to stop it. */
export interface CaptureDevice {
  readonly port: number;
  readonly pin: string;
  /** Every request the device was sent over all its sessions, in order, its framing removed. */
  readonly requests: string[];
  /** How many SSH connections the device accepted in all, and how many are open now. */
  readonly connections: { total: number; open: number };
  /** Closes every channel the device has open, as a device's idle timeout does. */
  closeChannels(): void;
  /** Resolves once the device has no open SSH connection. */
  noneOpen(): Promise<void>;
  close(): void;
}

function serve(channel: ServerChannel, requests: string[]): void {
  channel.write(CAPTURE.hello.join(""));
  let inbound = "";
  let helloSeen = false;
  /** This session's requests so far: each session's replies start at the capture's first exchange. */
  let answered = 0;
  channel.on("data", (chunk: Buffer) => {
    inbound += chunk.toString("utf8");
    if (!helloSeen) {
      const end = inbound.indexOf("]]>]]>");
      if (end < 0) return;
      helloSeen = true;
      inbound = inbound.slice(end + "]]>]]>".length);
    }
    for (let end = inbound.indexOf("\n##\n"); end >= 0; end = inbound.indexOf("\n##\n")) {
      const request = inbound.slice(0, end);
      inbound = inbound.slice(end + "\n##\n".length);
      requests.push(request);
      answered += 1;
      const id = /message-id="([^"]*)"/.exec(request)?.[1] ?? "";
      if (request.includes("<close-session/>")) {
        const ok = `<rpc-reply ${NC} message-id="${id}"><ok/></rpc-reply>`;
        channel.write(`\n#${Buffer.byteLength(ok)}\n${ok}\n##\n`);
      } else {
        // The capture's exchange 0 is the client's hello; request n is answered with exchange n, ids and all.
        channel.write((CAPTURE.exchanges[answered]?.chunks ?? []).join(""));
      }
    }
  });
}

/** A device listening on 127.0.0.1 at a port the system chose. */
export async function startCaptureDevice(): Promise<CaptureDevice> {
  // ECDSA rather than ed25519: ssh2's own ed25519 keys fail its own parser a few times in a thousand.
  const key = utils.generateKeyPairSync("ecdsa", { bits: 256 });
  const pin = fingerprintOf((utils.parseKey(key.public) as { getPublicSSH(): Buffer }).getPublicSSH());
  const requests: string[] = [];
  const connections = { total: 0, open: 0 };
  const channels = new Set<ServerChannel>();
  let waiting: (() => void)[] = [];
  const server = new SshServer({ hostKeys: [key.private] }, (client) => {
    connections.total += 1;
    connections.open += 1;
    client.on("close", () => {
      connections.open -= 1;
      if (connections.open > 0) return;
      const woken = waiting;
      waiting = [];
      for (const wake of woken) wake();
    });
    client.on("error", () => {});
    client.on("authentication", (ctx) => ctx.accept());
    client.on("ready", () => {
      client.on("session", (accept) => {
        accept().on("subsystem", (acceptSubsystem) => {
          const channel = acceptSubsystem();
          channels.add(channel);
          channel.on("close", () => channels.delete(channel));
          serve(channel, requests);
        });
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    pin,
    requests,
    connections,
    closeChannels: () => {
      for (const channel of channels) channel.close();
    },
    noneOpen: () =>
      new Promise((resolve) => {
        if (connections.open === 0) resolve();
        else waiting.push(resolve);
      }),
    close: () => {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      server.close();
    },
  };
}
