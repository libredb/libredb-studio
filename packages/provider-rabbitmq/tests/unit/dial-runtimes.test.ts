/**
 * The AMQP dial on the runtimes production runs: a Bun child and one Node child per binary that NODE_TRANSPORT_NODES
 * lists (or the node on PATH), so CI's Node 24 suite and its step on the image's Node both run it. Each child runs a bundle of
 * `amqp/dial.ts` against listeners this file starts, and starts from an unbundled entry.mjs that answers one name
 * itself: pinned.test with 127.0.0.1, a name no resolver knows, so a dial that reaches the listener by it proves the
 * address dialled is the egress service's lookup's answer.
 *
 * Covered on every runtime: the egress service's refusal of a literal and through its lookup, each the dial's error as
 * the very object (Studio's address rule is the host's service's, held by Studio's own tests), the dialled address, the
 * server name for a DNS host only, a host with a trailing dot dialled with the identity `connection-options.ts` gives it
 * (the dot taken off), an IPv6 literal without brackets, the client certificate presented to a server that asks for one,
 * R-S8's three TLS failures, each one connection with no plain retry and each by its kind (the certificate twice, TLS
 * for the plain listener), and a TLS 1.2 broker refusing a dial without the client certificate it requires.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createServer as createTlsServer, type TLSSocket } from "node:tls";
import type { SocketEgress } from "@libredb/provider-sdk/calls";
import type { dialAmqp } from "../../src/amqp/dial";
import { makeCertificates } from "../helpers/listeners";

const DIAL = join(import.meta.dir, "..", "..", "src", "amqp", "dial.ts");

/** The refusal the child's refusing services raise, its message the one each case records. */
const REFUSAL = "refused by the egress service";

interface Plan {
  readonly plain: number;
  readonly amqp: number;
  readonly local: number;
  readonly v6: number;
  readonly farName: number;
  readonly asking: number;
  readonly refusing: number;
  readonly ca: string;
  readonly rogueCa: string;
  readonly client: { readonly cert: string; readonly key: string };
}

interface Outcome {
  readonly ok: boolean;
  readonly errorName?: string;
  readonly kind?: string;
  readonly message?: string;
}

/**
 * Runs every case in turn. SELF-CONTAINED ON PURPOSE: each child runs this function's own text, so it names nothing
 * but its parameters and the runtime's globals.
 */
async function runCases(
  dial: typeof dialAmqp,
  services: {
    readonly passes: SocketEgress;
    readonly refusesLiteral: SocketEgress;
    readonly refusesResolved: SocketEgress;
    readonly refusal: Error;
  },
  plan: Plan,
): Promise<{ runtime: string; outcomes: Record<string, Outcome> }> {
  const outcomes: Record<string, Outcome> = {};
  /** The egress service the next dials are handed. */
  let egress = services.passes;
  const tls = (identity: string, ca: string) => ({ rejectUnauthorized: true, ca: Buffer.from(ca), identity });
  type Material = ReturnType<typeof tls> & { readonly cert?: Buffer; readonly key?: Buffer };
  /** With `answered`, the case waits for the server's one-word answer and records it as `message`. */
  const record = async (name: string, host: string, port: number, material: Material | null, answered = false) => {
    try {
      const socket = await dial(
        { host, port, tls: material, username: "u", password: crypto.randomUUID(), display: `${host}:${port}`, egress },
        new AbortController().signal,
      );
      const answer = answered
        ? await new Promise<string>((resolve) => {
            let text = "";
            socket.on("data", (chunk) => {
              text += Buffer.from(chunk).toString();
            });
            socket.on("end", () => resolve(text));
          })
        : undefined;
      socket.destroy();
      outcomes[name] = answer === undefined ? { ok: true } : { ok: true, message: answer };
    } catch (error) {
      const failure = error as Error & { kind?: string };
      outcomes[name] = {
        ok: false,
        errorName: failure === services.refusal ? "the service's refusal" : failure.name,
        ...(failure.kind === undefined ? {} : { kind: failure.kind }),
        message: failure.message,
      };
    }
  };
  await record("plain literal", "127.0.0.1", plan.plain, null);
  await record("name answered by the service's lookup", "pinned.test", plan.plain, null);
  await record("tls by name", "localhost", plan.local, tls("localhost", plan.ca));
  // The identity connection-options.ts gives a host with a trailing dot: the host without it.
  await record("tls by name with a trailing dot", "localhost.", plan.local, tls("localhost", plan.ca));
  const pair = { cert: Buffer.from(plan.client.cert), key: Buffer.from(plan.client.key) };
  await record(
    "tls with a client certificate",
    "localhost",
    plan.asking,
    { ...tls("localhost", plan.ca), ...pair },
    true,
  );
  await record("tls without a client certificate", "localhost", plan.asking, tls("localhost", plan.ca), true);
  await record("tls by IPv4 literal", "127.0.0.1", plan.local, tls("127.0.0.1", plan.ca));
  await record("tls by IPv6 literal", "::1", plan.v6, tls("::1", plan.ca));
  await record("tls wrong CA", "localhost", plan.local, tls("localhost", plan.rogueCa));
  await record("tls wrong name", "localhost", plan.farName, tls("localhost", plan.ca));
  await record("tls to a plain AMQP port", "localhost", plan.amqp, tls("localhost", plan.ca));
  await record("tls 1.2 refused without a client certificate", "localhost", plan.refusing, tls("localhost", plan.ca));
  egress = services.refusesLiteral;
  await record("refusing service, literal", "127.0.0.1", plan.plain, null);
  egress = services.refusesResolved;
  await record("refusing service, name", "pinned.test", plan.plain, null);
  await record("refusing service, name over tls", "pinned.test", plan.local, tls("pinned.test", plan.ca));
  return { runtime: typeof Bun === "undefined" ? process.version : `bun ${Bun.version}`, outcomes };
}

interface Counted {
  readonly server: Server;
  accepted: number;
  /** Server names sent in a ClientHello, in order; a client that sends none adds nothing. */
  readonly names: string[];
}

/** Every server listening, a loopback listener's ::1 twin included, closed after the file. */
const listening: Server[] = [];
const sockets = new Set<Socket>();
let dir: string;
let plan: Plan;
let counted: Record<"plain" | "amqp" | "local" | "v6" | "farName" | "asking" | "refusing", Counted>;

type Kind =
  | "plain"
  | "amqp"
  | { readonly cert: string; readonly key: string; readonly clientCa?: string; readonly refuse?: true };

function serve(kind: Kind, entry: Counted): Server {
  const server =
    typeof kind === "object"
      ? createTlsServer(
          {
            cert: kind.cert,
            key: kind.key,
            // Read at the ClientHello: a client that drops its socket at once may never send its Finished.
            SNICallback: (servername, done) => {
              entry.names.push(servername);
              done(null, undefined);
            },
            // With clientCa, the server asks for a client certificate and answers whether one it trusts came; with
            // refuse, it requires one and refuses the connection without it, over TLS 1.2 so every runtime fails the dial.
            ...(kind.clientCa === undefined
              ? {}
              : { ca: kind.clientCa, requestCert: true, rejectUnauthorized: kind.refuse === true }),
            ...(kind.refuse === true ? { maxVersion: "TLSv1.2" as const } : {}),
          },
          (socket: TLSSocket) => {
            socket.on("error", () => {});
            if (kind.clientCa !== undefined && kind.refuse !== true)
              socket.end(socket.authorized ? "authorized" : "unauthorized");
          },
        )
      : createServer((socket: Socket) => {
          socket.on("error", () => {});
          if (kind === "amqp")
            socket.once("data", () => socket.end(Buffer.from("AMQP\u0000\u0000\u0009\u0001", "latin1")));
        });
  server.on("connection", (socket: Socket) => {
    entry.accepted += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
  });
  server.on("tlsClientError", () => {});
  return server;
}

function bind(server: Server, port: number, host: string): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

const close = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

/**
 * A listener on `host`. One on 127.0.0.1 also holds the same port on ::1, with a twin of the same kind counting into
 * the same entry, so a child's dial to "localhost" reaches it whichever family the name resolves to first. Without the
 * twin, where the resolver returns ::1 first for localhost (see dial.test.ts), a ::1 socket holding the same port
 * number, such as this file's own v6 listener or another file's, takes the dial and the counts land on the wrong
 * entry. A ::1 port taken by anything else is a retry on another port. The entry's `server` is the 127.0.0.1 socket
 * only.
 */
async function listen(kind: Kind, host = "127.0.0.1"): Promise<[Counted, number]> {
  const entry: Counted = { server: undefined as never, accepted: 0, names: [] };
  for (let attempt = 1; ; attempt += 1) {
    const server = serve(kind, entry);
    // oxlint-disable-next-line no-await-in-loop -- each attempt needs the previous one's port to be closed or kept
    const port = await bind(server, 0, host);
    if (host === "127.0.0.1") {
      const twin = serve(kind, entry);
      // oxlint-disable-next-line no-await-in-loop -- the twin takes the port the line above was given
      const refused = await bind(twin, port, "::1").then(
        () => null,
        (error: NodeJS.ErrnoException) => error,
      );
      if (refused) {
        // The twin never listened, so only the 127.0.0.1 server is open; close it before a retry or a rethrow.
        // oxlint-disable-next-line no-await-in-loop -- the next attempt starts after this port is released
        await close(server);
        if (refused.code !== "EADDRINUSE" || attempt === 10) throw refused;
        continue;
      }
      listening.push(twin);
    }
    listening.push(server);
    Object.assign(entry, { server });
    return [entry, port];
  }
}

function binaries(): string[] {
  const listed = process.env.NODE_TRANSPORT_NODES;
  const nodes = listed === undefined ? [Bun.which("node")] : listed.split(delimiter).filter((entry) => entry !== "");
  if (nodes.length === 0 || nodes.includes(null)) {
    throw new Error("No Node binary: set NODE_TRANSPORT_NODES or put Node 24 or later on PATH");
  }
  return [process.execPath, ...(nodes as string[])];
}

interface Run {
  readonly runtime: string;
  readonly outcomes: Record<string, Outcome>;
  readonly accepted: Record<string, number>;
  readonly names: string[];
}
const runs: Run[] = [];

beforeAll(async () => {
  const certificates = makeCertificates();
  const [plain, plainPort] = await listen("plain");
  const [amqp, amqpPort] = await listen("amqp");
  const [local, localPort] = await listen(certificates.local);
  const [v6, v6Port] = await listen(certificates.local, "::1");
  const [farName, farNamePort] = await listen(certificates.farName);
  const [asking, askingPort] = await listen({ ...certificates.local, clientCa: certificates.ca });
  const [refusing, refusingPort] = await listen({ ...certificates.local, clientCa: certificates.ca, refuse: true });
  counted = { plain, amqp, local, v6, farName, asking, refusing };
  plan = {
    plain: plainPort,
    amqp: amqpPort,
    local: localPort,
    v6: v6Port,
    farName: farNamePort,
    asking: askingPort,
    refusing: refusingPort,
    ca: certificates.ca,
    rogueCa: certificates.rogueCa,
    client: certificates.client,
  };
  dir = mkdtempSync(join(tmpdir(), "rabbitmq-dial-"));
  const at = (file: string) => join(dir, file);
  writeFileSync(at("plan.json"), JSON.stringify(plan));
  writeFileSync(
    at("child.ts"),
    [
      'import { lookup } from "node:dns";',
      'import { readFileSync } from "node:fs";',
      `import { dialAmqp } from ${JSON.stringify(DIAL)};`,
      `const runCases = ${runCases.toString()};`,
      'const plan = JSON.parse(readFileSync(process.argv[2], "utf8"));',
      // The stand-in services: the runtime's own lookup (pinned.test answered by entry.mjs), and two that refuse.
      `const refusal = new Error(${JSON.stringify(REFUSAL)});`,
      "const passes = { lookup: () => lookup };",
      "const refusesLiteral = { lookup() { throw refusal; } };",
      "const refusesResolved = { lookup: () => (_host, _options, callback) => process.nextTick(() => callback(refusal)) };",
      "const report = await runCases(dialAmqp, { passes, refusesLiteral, refusesResolved, refusal }, plan);",
      'process.stdout.write(JSON.stringify(report) + "\\n");',
      "process.exit(0);",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({ entrypoints: [at("child.ts")], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
  // Unbundled, so the patch lands before the bundle's node:dns import (the node-transport runtime test's entry.mjs).
  writeFileSync(
    at("entry.mjs"),
    [
      'import { createRequire, syncBuiltinESMExports } from "node:module";',
      'const dns = createRequire(import.meta.url)("node:dns");',
      "const original = dns.lookup;",
      'const answers = { "pinned.test": "127.0.0.1" };',
      "dns.lookup = function lookup(hostname, options, callback) {",
      "  const address = answers[hostname];",
      "  if (address === undefined) return original.call(this, hostname, options, callback);",
      '  const done = typeof options === "function" ? options : callback;',
      '  const all = typeof options === "object" && options !== null && options.all === true;',
      "  const answer = { address, family: 4 };",
      "  process.nextTick(() => (all ? done(null, [answer]) : done(null, answer.address, answer.family)));",
      "};",
      "syncBuiltinESMExports();",
      'await import("./child.js");',
      "",
    ].join("\n"),
  );
  for (const binary of binaries()) {
    const before = Object.fromEntries(Object.entries(counted).map(([name, entry]) => [name, entry.accepted]));
    const namesFrom = local.names.length;
    const child = Bun.spawn([binary, at("entry.mjs"), at("plan.json")], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`The child ${binary} exited ${exitCode}: ${stderr}`);
    const report = JSON.parse(stdout.trim().split("\n").at(-1) as string) as Omit<Run, "accepted" | "names">;
    runs.push({
      ...report,
      accepted: Object.fromEntries(
        Object.entries(counted).map(([name, entry]) => [name, entry.accepted - (before[name] as number)]),
      ),
      names: local.names.slice(namesFrom),
    });
  }
}, 120_000);

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  for (const server of listening) await close(server);
  rmSync(dir, { recursive: true, force: true });
});

const REFUSED = { ok: false, errorName: "the service's refusal", message: REFUSAL };
const tlsFailure = { ok: false, errorName: "DialFailed", kind: "tls" };
const certificateFailure = { ok: false, errorName: "DialFailed", kind: "certificate" };
const clientCertificateFailure = { ok: false, errorName: "DialFailed", kind: "client-certificate" };

describe("the AMQP dial on Bun and every listed Node", () => {
  test("a Bun child and at least one Node child ran", () => {
    expect(runs[0]?.runtime.startsWith("bun ")).toBe(true);
    expect(runs.length).toBeGreaterThan(1);
    for (const run of runs.slice(1)) expect(["24", "26"]).toContain(run.runtime.slice(1).split(".")[0]);
  });

  test("egress: the dialled address is the service's lookup answer, and its refusal of a literal or through its lookup is the dial's error as the very object", () => {
    for (const { runtime, outcomes } of runs) {
      expect({ runtime, outcomes }).toMatchObject({
        runtime,
        outcomes: {
          "plain literal": { ok: true },
          "name answered by the service's lookup": { ok: true },
          "refusing service, literal": REFUSED,
          "refusing service, name": REFUSED,
          "refusing service, name over tls": REFUSED,
        },
      });
    }
  });

  test("TLS: the name only for a DNS host, a trailing-dot host by its identity; an IPv6 literal dials bare", () => {
    for (const { runtime, outcomes, names } of runs) {
      expect({ runtime, outcomes }).toMatchObject({
        runtime,
        outcomes: {
          "tls by name": { ok: true },
          "tls by name with a trailing dot": { ok: true },
          "tls by IPv4 literal": { ok: true },
          "tls by IPv6 literal": { ok: true },
        },
      });
      // Four handshakes reach this listener (by name, with the dot, by IPv4 literal, with the wrong CA); the literal sends none.
      expect({ runtime, names }).toEqual({ runtime, names: ["localhost", "localhost", "localhost"] });
    }
  });

  test("TLS: the material's client certificate and key are presented to a server that asks for one", () => {
    for (const { runtime, outcomes } of runs) {
      expect({ runtime, outcomes }).toMatchObject({
        runtime,
        outcomes: {
          "tls with a client certificate": { ok: true, message: "authorized" },
          "tls without a client certificate": { ok: true, message: "unauthorized" },
        },
      });
    }
  });

  test("R-S8: a wrong CA, a wrong name and a plain listener each fail once, by kind; a refused client certificate", () => {
    for (const { runtime, outcomes, accepted } of runs) {
      expect({ runtime, outcomes }).toMatchObject({
        runtime,
        outcomes: {
          "tls wrong CA": certificateFailure,
          "tls wrong name": certificateFailure,
          "tls to a plain AMQP port": tlsFailure,
          "tls 1.2 refused without a client certificate": clientCertificateFailure,
        },
      });
      expect({ runtime, accepted }).toEqual({
        runtime,
        accepted: { plain: 2, amqp: 1, local: 4, v6: 1, farName: 1, asking: 2, refusing: 1 },
      });
    }
  });
});
