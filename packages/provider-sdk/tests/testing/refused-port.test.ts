/**
 * `REFUSED_LOOPBACK_PORT` of `@libredb/provider-sdk/testing`: a loopback port the operating system refuses a dial to,
 * which no bind on port 0 is ever handed.
 *
 * The dials run in children, one Bun and one Node (`--max-old-space-size=256`, each bounded by the spawn's timeout), so
 * each runtime's own `node:net`, `node:http` and `fetch` answer; Node's `fetch` refuses the Fetch standard's bad ports,
 * port 1 among them, before any dial. The dials run concurrently, since a refused loopback connect takes about 2
 * seconds on Windows. A child's stdout is read line by line whatever the line ending, since it ends lines with CRLF on
 * Windows.
 *
 * The ephemeral range is read where each platform keeps it: on Linux from /proc/sys/net/ipv4, on macOS with `sysctl`,
 * on Windows with `netsh`; the macOS and Windows branches run only on those CI runners.
 *
 * The last case is the reproduction of the race a closed ephemeral port has: a Bun child binds port 0 on 127.0.0.1 in
 * a loop, holding its newest 200 listeners, while this process dials the refused port. The child prints a line when it
 * holds 200 listeners and another when it stops, the test waits on those lines and never on a timer, and the child
 * exits on its own after 30 seconds if no `stop` reaches it.
 */
import { describe, expect, test } from "bun:test";
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import type { Readable, Writable } from "node:stream";
import { REFUSED_LOOPBACK_PORT } from "@libredb/provider-sdk/testing";

const REFUSED = "ECONNREFUSED";

/** Dials the port through node:net, node:http and fetch on 127.0.0.1 and ::1 at once, and prints each answer's code. */
const DIALS = `
const net = require("node:net");
const http = require("node:http");
const PORT = ${REFUSED_LOOPBACK_PORT};
const code = (error) => error.code ?? (error.cause === undefined ? undefined : error.cause.code) ?? String(error);
const viaNet = (host) => new Promise((resolve) => {
  const socket = net.connect({ host, port: PORT });
  socket.once("connect", () => { socket.destroy(); resolve("connected"); });
  socket.once("error", (error) => resolve(code(error)));
});
const viaHttp = (host) => new Promise((resolve) => {
  const request = http.get({ host, port: PORT, path: "/" }, (response) => { response.resume(); resolve("answered " + response.statusCode); });
  request.once("error", (error) => resolve(code(error)));
});
const viaFetch = async (host) => {
  const name = host.includes(":") ? "[" + host + "]" : host;
  try {
    const response = await fetch("http://" + name + ":" + PORT + "/");
    return "answered " + response.status;
  } catch (error) {
    return code(error);
  }
};
const dials = [];
for (const host of ["127.0.0.1", "::1"]) {
  for (const [via, dial] of [["net", viaNet], ["http", viaHttp], ["fetch", viaFetch]]) {
    dials.push(dial(host).then((answer) => [via + " " + host, answer]));
  }
}
Promise.all(dials).then((answers) => process.stdout.write(JSON.stringify(Object.fromEntries(answers)) + "\\n"));
`;

/** Binds port 0 on 127.0.0.1 in one loop, holding the newest 200 listeners, until stdin reads `stop` or 30 s pass. */
const BINDER = `
const net = require("node:net");
const HOLD = 200;
const held = [];
let binds = 0;
let ready = false;
let stopping = false;
function bindOne() {
  if (stopping) return;
  const server = net.createServer((socket) => socket.on("error", () => {}));
  server.once("error", () => setImmediate(bindOne));
  server.listen(0, "127.0.0.1", () => {
    binds += 1;
    held.push(server);
    if (held.length > HOLD) held.shift().close();
    if (!ready && held.length === HOLD) {
      ready = true;
      process.stdout.write("ready " + binds + "\\n");
    }
    setImmediate(bindOne);
  });
}
process.stdin.on("data", (chunk) => {
  if (stopping || !String(chunk).includes("stop")) return;
  stopping = true;
  process.stdout.write("stopped " + binds + "\\n", () => process.exit(0));
});
setTimeout(() => process.exit(0), 30000);
bindOne();
`;

async function runDials(runtime: "bun" | "node"): Promise<Record<string, string>> {
  const binary = runtime === "node" ? Bun.which("node") : process.execPath;
  if (binary === null) throw new Error("node is not on PATH: production runs the package under Node.js");
  const bound = runtime === "node" ? ["--max-old-space-size=256"] : [];
  const child = Bun.spawn([binary, ...bound, "-e", DIALS], { stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`the ${runtime} child exited ${exitCode}: ${stderr}`);
  const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0] as string) as Record<string, string>;
}

function dialNet(host: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: REFUSED_LOOPBACK_PORT });
    socket.once("connect", () => {
      socket.destroy();
      resolve(`connected to ${host}:${REFUSED_LOOPBACK_PORT}`);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? String(error)));
  });
}

type Range = readonly [first: number, last: number];

function rangeFromNetsh(protocol: "tcp" | "udp"): Range {
  const result = Bun.spawnSync(["netsh", "int", "ipv4", "show", "dynamicport", protocol]);
  const text = result.stdout.toString();
  if (result.exitCode !== 0) throw new Error(`netsh exited ${result.exitCode}: ${text}${result.stderr.toString()}`);
  const start = /Start Port\s*:\s*(\d+)/.exec(text);
  const count = /Number of Ports\s*:\s*(\d+)/.exec(text);
  if (start === null || count === null) throw new Error(`netsh printed no dynamic port range for ${protocol}: ${text}`);
  return [Number(start[1]), Number(start[1]) + Number(count[1]) - 1];
}

/**
 * The ephemeral port range of each protocol, read as the platform keeps it. Linux and macOS give TCP and UDP one
 * range; Windows keeps one per protocol.
 */
function ephemeralRanges(): { tcp: Range; udp: Range } {
  if (process.platform === "linux") {
    const [first, last] = readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8")
      .trim()
      .split(/\s+/)
      .map(Number);
    const range: Range = [first as number, last as number];
    return { tcp: range, udp: range };
  }
  if (process.platform === "darwin") {
    const result = Bun.spawnSync(["sysctl", "-n", "net.inet.ip.portrange.first", "net.inet.ip.portrange.last"]);
    if (result.exitCode !== 0) throw new Error(`sysctl exited ${result.exitCode}: ${result.stderr.toString()}`);
    const [first, last] = result.stdout.toString().trim().split(/\s+/).map(Number);
    const range: Range = [first as number, last as number];
    return { tcp: range, udp: range };
  }
  if (process.platform === "win32") return { tcp: rangeFromNetsh("tcp"), udp: rangeFromNetsh("udp") };
  throw new Error(`no ephemeral port range reader for platform ${process.platform}`);
}

interface Binder {
  readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  /** The count a line starting with `word` carries, once the child prints it; rejects if the child ends first. */
  line(word: string): Promise<number>;
}

function startBinder(): Binder {
  const child = spawn(process.execPath, ["-e", BINDER], { stdio: ["pipe", "pipe", "pipe"] });
  const seen: string[] = [];
  const waiting: Array<() => void> = [];
  let partial = "";
  let stderr = "";
  let ended: string | null = null;
  const settle = () => {
    for (const check of waiting.splice(0)) check();
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    const parts = (partial + chunk).split(/\r?\n/);
    partial = parts.pop() ?? "";
    seen.push(...parts);
    settle();
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.once("error", (error) => {
    ended = `the binder failed to start: ${error.message}`;
    settle();
  });
  child.once("close", (code, signal) => {
    ended = `the binder exited (${code ?? signal}): ${stderr}`;
    settle();
  });
  const line = (word: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const check = () => {
        const found = seen.find((text) => text.startsWith(`${word} `));
        if (found !== undefined) resolve(Number(found.slice(word.length + 1)));
        else if (ended !== null) reject(new Error(`${ended} before it printed "${word}"`));
        else waiting.push(check);
      };
      check();
    });
  return { child, line };
}

describe("REFUSED_LOOPBACK_PORT", () => {
  test("a dial to the refused loopback port is refused on 127.0.0.1 and ::1 through node:net, node:http and fetch", async () => {
    const everyDial = {
      "net 127.0.0.1": REFUSED,
      "http 127.0.0.1": REFUSED,
      "fetch 127.0.0.1": REFUSED,
      "net ::1": REFUSED,
      "http ::1": REFUSED,
      "fetch ::1": REFUSED,
    };
    const [bun, node] = await Promise.all([runDials("bun"), runDials("node")]);
    expect({ bun, node }).toEqual({ bun: everyDial, node: everyDial });
  }, 30_000);

  test("the refused loopback port lies outside the ephemeral port range, and on Linux below the unprivileged bind floor", () => {
    const outside = ([first, last]: Range) => REFUSED_LOOPBACK_PORT < first || REFUSED_LOOPBACK_PORT > last;
    const { tcp, udp } = ephemeralRanges();
    expect({ tcp: outside(tcp), udp: outside(udp) }).toEqual({ tcp: true, udp: true });
    // Linux alone refuses an unprivileged bind below this floor; macOS since 10.14 and Windows have no such floor, so
    // there only the ephemeral range keeps a bind on port 0 off the port, and an explicit bind is the guard's to refuse.
    if (process.platform === "linux") {
      const floor = Number(readFileSync("/proc/sys/net/ipv4/ip_unprivileged_port_start", "utf8").trim());
      expect(REFUSED_LOOPBACK_PORT).toBeLessThan(floor);
    }
  });

  test("the refused loopback port stays refused while another process binds ephemeral loopback ports in a loop", async () => {
    const binder = startBinder();
    try {
      const ready = await binder.line("ready");
      const answers: string[] = [];
      for (let batch = 0; batch < 5; batch += 1) {
        // oxlint-disable-next-line no-await-in-loop -- sequential batches, so the dials spread over the binder's run.
        answers.push(...(await Promise.all(Array.from({ length: 10 }, () => dialNet("127.0.0.1")))));
      }
      binder.child.stdin.write("stop\n");
      const stopped = await binder.line("stopped");
      expect(answers).toEqual(Array.from({ length: 50 }, () => REFUSED));
      expect(stopped).toBeGreaterThan(ready);
    } finally {
      if (binder.child.exitCode === null && binder.child.signalCode === null) binder.child.kill();
    }
  }, 60_000);
});
