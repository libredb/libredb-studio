/**
 * An in-process SSH server on 127.0.0.1 that speaks the netconf subsystem far enough to open a session, for the tests
 * that need a real handshake: ssh2's own `Server`, with a host key generated per run.
 *
 * It records every authentication attempt it is asked, by method, so a test holds that a dial refused on the host key
 * sent no credential at all. Its one account's password is the caller's, generated at run time. On the netconf
 * subsystem it sends a hello offering base:1.0 with a session id, end-of-message framed, and answers a close-session.
 *
 * ECDSA rather than ed25519: an ed25519 key from ssh2 1.17.0's own generator fails ssh2's own parser about 4 times in
 * 1,000 ("Malformed OpenSSH private key", measured on Node 24.14 and Bun 1.4.2); 3,000 ECDSA keys all parsed.
 */
import { createHash } from "node:crypto";
import { Server as SshServer, utils } from "ssh2";

const EOM = "]]>]]>";
const HELLO = `<hello xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><capabilities><capability>urn:ietf:params:netconf:base:1.0</capability></capabilities><session-id>9</session-id></hello>${EOM}`;

export interface SshFixture {
  readonly port: number;
  /** The server's host key fingerprint, as `ssh-keygen -lf` prints it. */
  readonly fingerprint: string;
  /** Each authentication method a client offered, in order. */
  readonly attempts: string[];
  /** Each subsystem a client asked for, in order. */
  readonly subsystems: string[];
  close(): void;
}

/** Starts a server whose one account is `username` with `password`. */
export async function startSshServer(account: { username: string; password: string }): Promise<SshFixture> {
  const key = utils.generateKeyPairSync("ecdsa", { bits: 256 });
  const parsed = utils.parseKey(key.private);
  if (parsed instanceof Error || Array.isArray(parsed)) throw new Error("the generated host key did not parse");
  const fingerprint = `SHA256:${createHash("sha256").update(parsed.getPublicSSH()).digest("base64").replace(/=+$/, "")}`;
  const attempts: string[] = [];
  const subsystems: string[] = [];
  const server = new SshServer({ hostKeys: [key.private] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      attempts.push(ctx.method);
      if (ctx.method === "password" && ctx.username === account.username && ctx.password === account.password) {
        ctx.accept();
      } else {
        ctx.reject(["password"]);
      }
    });
    client.on("ready", () => {
      client.on("session", (accept) => {
        const session = accept();
        session.on("subsystem", (subsystemAccept, subsystemReject, info) => {
          subsystems.push(info.name);
          if (info.name !== "netconf") {
            subsystemReject();
            return;
          }
          const channel = subsystemAccept();
          channel.on("error", () => {});
          channel.write(HELLO);
          channel.on("data", (chunk: Buffer) => {
            const text = chunk.toString("utf8");
            const id = /message-id="(\d+)"/.exec(text)?.[1];
            if (id !== undefined && text.includes("<close-session/>")) {
              channel.write(
                `<rpc-reply message-id="${id}" xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><ok/></rpc-reply>${EOM}`,
              );
            }
          });
        });
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    fingerprint,
    attempts,
    subsystems,
    close: () => {
      (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
      server.close();
    },
  };
}
