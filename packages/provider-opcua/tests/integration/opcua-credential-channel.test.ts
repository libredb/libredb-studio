/**
 * The password rule against real servers: where a password may cross a channel that does not encrypt it (None or Sign,
 * a host that is not this machine, no tunnel), it is decided on the endpoints the session's own channel answers, the
 * ones the library encrypts the password by, and over every UserName token an endpoint lists.
 *
 * WHY SERVERS OF THEIR OWN. The shared server of `opcua-server.test.ts` takes Anonymous only; these take a username and
 * record each one they are asked to check, so a test sees whether a password reached any of them. All three hold one
 * certificate and key, so a session's channel can open to any of them with the same trust list; the second states its
 * UserName token with the None policy on its Sign endpoints, and the third lists an unencrypted UserName token beside an
 * encrypted one. node-opcua-server 2.187.26 offers no option for either on a secured endpoint (its
 * `createEndpointDescription` states one UserName token whose policy is the channel's), so the token policies are
 * rewritten on the description objects its `endpointDescriptions()` returns, which its GetEndpoints answers from: a
 * fixture choice, asserted below to have taken, so a server bump fails here by name.
 *
 * A relay in front of the servers routes each socket it accepts by its order, counts them, and keeps the bytes the
 * client wrote, so a test reads whether the password crossed the wire. The client dials a name no resolver knows,
 * `plc.example.invalid`, through an egress service that answers 127.0.0.1 for it, so the password rule sees a host that
 * is not this machine.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The guard before the library, as the driver chunk's entry (wire.ts) installs it.
import "../../src/hostname-guard";
import { OPCUACertificateManager } from "node-opcua-certificate-manager";
import { UserTokenPolicy, UserTokenType } from "node-opcua-client";
import { OPCUAServer } from "node-opcua-server";
import type { OpcuaSessionOptions } from "../../src/connection-options";
import { OpcuaConfigError } from "../../src/errors";
import { OPCUA_LIBRARY_BRIDGE, openLibrarySession } from "../../src/library";
import { loopbackEgress } from "../helpers/egress";

const PATH_SEGMENT = "/libredb-credential";
const NONE = "http://opcfoundation.org/UA/SecurityPolicy#None";
const BASIC256 = "http://opcfoundation.org/UA/SecurityPolicy#Basic256";
const SCRATCH: string[] = [];

function directory(prefix: string): string {
  const made = mkdtempSync(join(tmpdir(), prefix));
  SCRATCH.push(made);
  return made;
}

/** A server that takes any username, recording each one it is asked to check. */
interface RecordingServer {
  readonly server: OPCUAServer;
  readonly port: number;
  readonly asked: string[];
}

async function recordingServer(over: Record<string, unknown> = {}): Promise<RecordingServer> {
  const asked: string[] = [];
  const server = new OPCUAServer({
    port: 0,
    resourcePath: PATH_SEGMENT,
    serverCertificateManager: new OPCUACertificateManager({
      rootFolder: directory("opcua-credential-server-pki-"),
      automaticallyAcceptUnknownCertificate: true,
    }),
    userManager: {
      isValidUser: (user: string) => {
        asked.push(user);
        return true;
      },
    },
    ...over,
  });
  await server.initialize();
  await server.start();
  const port = server.endpoints[0]?.port;
  if (port === undefined || port === 0) throw new Error("the server started on no port");
  return { server, port, asked };
}

/** Rewrite the UserName tokens of every Sign endpoint description `server` answers GetEndpoints from. */
function rewriteSignTokens(server: OPCUAServer, tokens: (base: UserTokenPolicy) => UserTokenPolicy[]): void {
  for (const endpoint of server.endpoints) {
    for (const description of endpoint.endpointDescriptions()) {
      // MessageSecurityMode.Sign is 2.
      if (description.securityMode !== 2) continue;
      const all = description.userIdentityTokens ?? [];
      const base = all.find((token) => token.tokenType === UserTokenType.UserName);
      if (base === undefined) throw new Error("the server lists no UserName token on a Sign endpoint");
      description.userIdentityTokens = [
        ...tokens(base),
        ...all.filter((token) => token.tokenType !== UserTokenType.UserName),
      ];
    }
  }
}

/** A UserName token like `base`, with its own policy id and `policy`. */
function userNameToken(base: UserTokenPolicy, policyId: string, policy: string): UserTokenPolicy {
  return new UserTokenPolicy({ ...base, policyId, securityPolicyUri: policy });
}

/**
 * A relay whose n-th accepted socket since `route` was last set goes to `route`'s answer for n, counting sockets and
 * keeping every byte the client wrote.
 */
interface RoutingRelay {
  readonly port: number;
  route(to: (accepted: number) => number): void;
  accepted(): number;
  written(): Buffer;
  close(): Promise<void>;
}

async function routingRelay(): Promise<RoutingRelay> {
  let accepted = 0;
  let routedFrom = 0;
  let to: (accepted: number) => number = () => {
    throw new Error("the relay has no route");
  };
  const chunks: Buffer[] = [];
  const sockets = new Set<Socket>();
  const relay: Omit<RoutingRelay, "port"> & { port: number } = {
    port: 0,
    route: (next) => {
      to = next;
      routedFrom = accepted;
    },
    accepted: () => accepted,
    written: () => Buffer.concat(chunks),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())));
    },
  };
  const listener = createServer((downstream) => {
    const upstream = connect(to(accepted - routedFrom), "127.0.0.1");
    accepted += 1;
    for (const socket of [downstream, upstream]) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    }
    downstream.on("data", (data: Buffer) => chunks.push(Buffer.from(data)));
    downstream.on("error", () => upstream.destroy());
    upstream.on("error", () => downstream.destroy());
    downstream.on("close", () => upstream.destroy());
    upstream.on("close", () => downstream.destroy());
    downstream.pipe(upstream);
    upstream.pipe(downstream);
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  relay.port = (listener.address() as AddressInfo).port;
  return relay;
}

let first: RecordingServer;
let second: RecordingServer;
let listing: RecordingServer;
let relay: RoutingRelay;
let trusted = "";

/** A Sign session to the relay by a name that is not this machine, with a username and a fresh password. */
function signIn(password: string): OpcuaSessionOptions {
  return {
    endpointUrl: `opc.tcp://plc.example.invalid:${relay.port}${PATH_SEGMENT}`,
    host: "plc.example.invalid",
    port: relay.port,
    mode: "Sign",
    identity: "username",
    user: "plant-reader",
    password,
    pkiRoot: trusted,
    tunnelled: false,
    egress: loopbackEgress(),
  };
}

/** What the relay saw while `run` ran: the sockets it accepted and whether `password` crossed the wire. */
async function observed(password: string, run: () => Promise<unknown>) {
  const before = relay.accepted();
  const already = relay.written().length;
  const outcome = await run().then(
    () => undefined,
    (error: unknown) => error,
  );
  return {
    outcome,
    accepted: relay.accepted() - before,
    onTheWire: relay.written().subarray(already).includes(Buffer.from(password, "utf8")),
  };
}

beforeAll(async () => {
  first = await recordingServer();
  // The same certificate and key, so a channel opens to any of the three with one trust list.
  const identity = {
    certificateFile: first.server.certificateFile,
    privateKeyFile: first.server.privateKeyFile,
    serverCertificateManager: first.server.serverCertificateManager,
  };
  second = await recordingServer(identity);
  rewriteSignTokens(second.server, (base) => [userNameToken(base, "username_none", NONE)]);
  listing = await recordingServer(identity);
  rewriteSignTokens(listing.server, (base) => [
    userNameToken(base, "username_basic256", BASIC256),
    userNameToken(base, "username_none", NONE),
  ]);
  relay = await routingRelay();
  // The client trusts the shared certificate: a first Sign dial is refused and leaves it in the root's rejected
  // folder, which the reader is told to move into trusted/certs, and that is done here.
  trusted = directory("opcua-credential-client-pki-");
  relay.route(() => first.port);
  await openLibrarySession({
    ...signIn(randomUUID()),
    identity: "anonymous",
    user: undefined,
    password: undefined,
  }).then(
    async (client) => client.close(),
    () => undefined,
  );
  mkdirSync(join(trusted, "trusted", "certs"), { recursive: true });
  for (const file of readdirSync(join(trusted, "rejected"))) {
    renameSync(join(trusted, "rejected", file), join(trusted, "trusted", "certs", file));
  }
}, 90_000);

afterAll(async () => {
  await relay.close();
  for (const { server } of [first, second, listing]) await server.shutdown(0);
  for (const made of SCRATCH) rmSync(made, { recursive: true, force: true });
});

describe("the password rule on the session's own channel", () => {
  test("the servers state the token policies this file plants", async () => {
    const signTokens = async (port: number) => {
      relay.route(() => port);
      const endpoints = await OPCUA_LIBRARY_BRIDGE.readEndpoints({ ...signIn(randomUUID()), mode: "None" });
      return endpoints
        .filter((endpoint) => endpoint.securityMode === "Sign")
        .map((endpoint) =>
          endpoint.userIdentityTokens
            .filter((token) => token.tokenType === "UserName")
            .map((token) => token.securityPolicyUri),
        );
    };
    for (const tokens of await signTokens(first.port)) expect(tokens).toEqual([null]);
    for (const tokens of await signTokens(second.port)) expect(tokens).toEqual([NONE]);
    for (const tokens of await signTokens(listing.port)) expect(tokens).toEqual([BASIC256, NONE]);
  }, 60_000);

  test("a session whose two answers come from servers stating different token policies sends no password", async () => {
    const password = randomUUID();
    first.asked.length = 0;
    second.asked.length = 0;
    relay.route((accepted) => (accepted === 0 ? first.port : second.port));
    const seen = await observed(password, async () => {
      const client = await openLibrarySession(signIn(password));
      await client.close();
    });
    expect(seen.outcome).toBeInstanceOf(OpcuaConfigError);
    expect((seen.outcome as Error).message).toContain("the security mode is Sign");
    expect(seen.accepted).toBe(2);
    expect(seen.onTheWire).toBe(false);
    expect([...first.asked, ...second.asked]).toEqual([]);
  }, 60_000);

  test("the same connection opens when both answers come from the first server", async () => {
    const password = randomUUID();
    first.asked.length = 0;
    relay.route(() => first.port);
    const seen = await observed(password, async () => {
      const client = await openLibrarySession(signIn(password));
      await client.close();
    });
    expect(seen.outcome).toBeUndefined();
    expect(seen.accepted).toBe(2);
    expect(first.asked).toEqual(["plant-reader"]);
  }, 60_000);

  test("a server listing an unencrypted UserName token beside an encrypted one on Sign is refused before any password is sent", async () => {
    const password = randomUUID();
    listing.asked.length = 0;
    relay.route(() => listing.port);
    const seen = await observed(password, async () => {
      const client = await openLibrarySession(signIn(password));
      await client.close();
    });
    expect(seen.outcome).toBeInstanceOf(OpcuaConfigError);
    expect((seen.outcome as Error).message).toContain("the security mode is Sign");
    expect(seen.accepted).toBe(1);
    expect(seen.onTheWire).toBe(false);
    expect(listing.asked).toEqual([]);
  }, 60_000);
});
