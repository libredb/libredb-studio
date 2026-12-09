/**
 * The MQTT dial's egress on the runtimes production runs: a Bun child and one Node child per binary that
 * NODE_TRANSPORT_NODES lists (or the node on PATH), so CI's Node 24 suite and its step on the image's Node both run it.
 * `egress.test.ts` holds the same behaviour under Bun in process; this file holds it on Node too, where a socket treats
 * an error from its lookup differently.
 *
 * Each child runs a bundle of `session.ts`'s `readTopics`, with no transport injected, so the product's own dial runs,
 * handed a stand-in egress service in place of Studio's, whose rule Studio's own tests hold. The stand-in refuses the
 * literal 169.254.169.254 by throwing, as Studio's service refuses a literal before any socket, and answers a lookup
 * for any name: metadata.test is refused through the lookup's callback, as Studio's checked lookup refuses an answer,
 * and pinned.test is answered with 127.0.0.1, a name no resolver knows, so a dial that reaches the listener by it
 * proves the address dialled is the lookup's answer. A name under .invalid, which RFC 6761 reserves so that no resolver
 * answers it, gets a lookup that fails at once as `dns.lookup` fails for such a name, as Studio's checked lookup hands
 * a resolver error to the socket as the resolver gave it, and silent-broker.invalid gets a lookup that never answers;
 * no case asks the machine's own resolver, so none waits on one that is slow to say a name is unknown. The listener
 * closes every connection it accepts, and counts them.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { readTopics } from "../../src/session";

const SESSION = join(import.meta.dir, "..", "..", "src", "session.ts");

interface Outcome {
  readonly ok: boolean;
  readonly errorName?: string;
  readonly message?: string;
  readonly category?: string;
}

/**
 * Runs every case in turn. SELF-CONTAINED ON PURPOSE: each child runs this function's own text, so it names nothing
 * but its parameters and the runtime's globals.
 */
async function runCases(
  read: typeof readTopics,
  port: number,
): Promise<{ runtime: string; outcomes: Record<string, Outcome> }> {
  const refusal = (message: string): Error => Object.assign(new Error(message), { name: "StandInRefusal" });
  type Answer = (error: Error | null, address: string | { address: string; family: number }[], family?: number) => void;
  // As `dns.lookup` fails for a name no resolver knows: its message, `code`, `syscall` and `hostname` (its `errno` is
  // the platform's number, which nothing reads). `syscall: "getaddrinfo"` is what the session reads to tell the
  // resolver's own error from a refusal of the service.
  const notFound = (hostname: string, _options: unknown, callback: Answer) =>
    callback(
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
        code: "ENOTFOUND",
        syscall: "getaddrinfo",
        hostname,
      }),
      "",
      0,
    );
  const silent = () => {};
  const lookup = (host: string) => {
    if (host === "169.254.169.254") throw refusal(`refused the literal ${host}`);
    if (host === "silent-broker.invalid") return silent;
    if (host.endsWith(".invalid")) return notFound;
    return (
      hostname: string,
      options: { all?: boolean },
      callback: (error: Error | null, address: string | { address: string; family: number }[], family?: number) => void,
    ) => {
      if (hostname !== "pinned.test") callback(refusal(`refused the answer for ${hostname}`), "", 0);
      else if (options.all === true) callback(null, [{ address: "127.0.0.1", family: 4 }]);
      else callback(null, "127.0.0.1", 4);
    };
  };
  const outcomes: Record<string, Outcome> = {};
  const record = async (name: string, host: string, tls: boolean) => {
    try {
      await read({ host, port, tls, dialTimeoutMs: 2_000, lookup: lookup as never });
      outcomes[name] = { ok: true };
    } catch (error) {
      const failure = error as Error;
      const { category } = failure as { category?: string };
      outcomes[name] = { ok: false, errorName: failure.name, message: failure.message, category };
    }
  };
  await record("literal refused by the service", "169.254.169.254", false);
  await record("literal refused by the service over tls", "169.254.169.254", true);
  await record("name refused through the lookup", "metadata.test", false);
  await record("name refused through the lookup over tls", "metadata.test", true);
  await record("name answered by the lookup", "pinned.test", false);
  await record("name the resolver does not know", "no-such-broker.invalid", false);
  await record("name the resolver does not know over tls", "no-such-broker.invalid", true);
  // Both at once, so the child waits one dial timeout and not two.
  await Promise.all([
    record("name whose lookup never answers", "silent-broker.invalid", false),
    record("name whose lookup never answers over tls", "silent-broker.invalid", true),
  ]);
  return { runtime: typeof Bun === "undefined" ? process.version : `bun ${Bun.version}`, outcomes };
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
  readonly accepted: number;
}
const runs: Run[] = [];
const sockets = new Set<Socket>();
let accepted = 0;
let dir: string;
const server = createServer((socket: Socket) => {
  accepted += 1;
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => {});
  socket.destroy();
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  dir = mkdtempSync(join(tmpdir(), "mqtt-dial-"));
  const at = (file: string) => join(dir, file);
  writeFileSync(
    at("child.ts"),
    [
      `import { readTopics } from ${JSON.stringify(SESSION)};`,
      `const runCases = ${runCases.toString()};`,
      "const report = await runCases(readTopics, Number(process.argv[2]));",
      'process.stdout.write(JSON.stringify(report) + "\\n");',
      "process.exit(0);",
      "",
    ].join("\n"),
  );
  const build = await Bun.build({ entrypoints: [at("child.ts")], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
  for (const binary of binaries()) {
    const before = accepted;
    const child = Bun.spawn([binary, at("child.js"), String(port)], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`The child ${binary} exited ${exitCode}: ${stderr}`);
    const report = JSON.parse(stdout.trim().split("\n").at(-1) as string) as Omit<Run, "accepted">;
    runs.push({ ...report, accepted: accepted - before });
  }
}, 120_000);

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

describe("the MQTT dial's egress on Bun and every listed Node", () => {
  test("a Bun child and at least one Node child ran", () => {
    expect(runs[0]?.runtime.startsWith("bun ")).toBe(true);
    expect(runs.length).toBeGreaterThan(1);
    for (const run of runs.slice(1)) expect(["24", "26"]).toContain(run.runtime.slice(1).split(".")[0]);
  });

  test("a refusal the egress service throws for a literal reaches the read unchanged, over TCP and TLS", () => {
    // A function, not one shared object: Bun's toMatchObject checks a repeated reference only where it first appears.
    const refused = () => ({ ok: false, errorName: "StandInRefusal", message: "refused the literal 169.254.169.254" });
    for (const { runtime, outcomes } of runs) {
      expect({ runtime, outcomes }).toMatchObject({
        runtime,
        outcomes: {
          "literal refused by the service": refused(),
          "literal refused by the service over tls": refused(),
        },
      });
    }
  });

  test("a refusal the egress service's lookup hands the socket reaches the read unchanged, over TCP and TLS", () => {
    const refused = () => ({ ok: false, errorName: "StandInRefusal", message: "refused the answer for metadata.test" });
    for (const { runtime, outcomes } of runs) {
      expect({ runtime, outcomes }).toMatchObject({
        runtime,
        outcomes: {
          "name refused through the lookup": refused(),
          "name refused through the lookup over tls": refused(),
        },
      });
    }
  });

  test("a name the egress service's lookup answers is dialled at that answer, once", () => {
    for (const { runtime, outcomes, accepted } of runs) {
      expect(outcomes["name answered by the lookup"]?.errorName).not.toBe("StandInRefusal");
      expect({ runtime, accepted }).toEqual({ runtime, accepted: 1 });
    }
  });

  test("a name the resolver does not know is a broker that could not be reached, over TCP and TLS", () => {
    for (const { runtime, outcomes } of runs) {
      for (const name of ["name the resolver does not know", "name the resolver does not know over tls"]) {
        const outcome = outcomes[name];
        expect({ runtime, name, errorName: outcome?.errorName, category: outcome?.category }).toEqual({
          runtime,
          name,
          errorName: "MqttSessionError",
          category: "unreachable",
        });
        expect({ runtime, name, message: outcome?.message }).toEqual({
          runtime,
          name,
          message: "The broker could not be reached: getaddrinfo ENOTFOUND no-such-broker.invalid",
        });
      }
    }
  });

  test("a name whose lookup never answers is a broker that did not answer within the dial timeout, over TCP and TLS", () => {
    for (const { runtime, outcomes } of runs) {
      for (const name of ["name whose lookup never answers", "name whose lookup never answers over tls"]) {
        const outcome = outcomes[name];
        expect({ runtime, name, errorName: outcome?.errorName, category: outcome?.category }).toEqual({
          runtime,
          name,
          errorName: "MqttSessionError",
          category: "unreachable",
        });
        expect(outcome?.message).toMatch(
          /^The broker at silent-broker\.invalid:\d+ did not answer within 2 seconds\. /,
        );
      }
    }
  });
});
