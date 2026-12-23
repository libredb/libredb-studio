/**
 * A request whose client left ends alone (src/lib/cut-request.ts), on the runtimes production runs:
 * one Node child per binary that NODE_TRANSPORT_NODES lists (or the node on PATH) and one on the Bun that runs this file.
 *
 * Each child runs a plain node:http server whose handler does to a request what Next.js does before it routes one that
 * passes the proxy, with Next.js's own code, `getCloneableBody` of `next/dist/server/body-streams.js`, and never answers.
 * The child's `uncaughtException` listener records what reached it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { platformTimeoutMs } from "../../helpers/platform-timeout";

const ROOT = join(import.meta.dir, "..", "..", "..");

interface Report {
  readonly runtime: string;
  /** What reached `uncaughtException`, by case. */
  readonly uncaught: Record<string, string[]>;
  /** The errors a handler's own listener was told, in the case that attaches one. */
  readonly heard: string[];
  /** The `close` listeners on a kept-alive connection after its first answer and after its fifth. */
  readonly listeners: { readonly first: number; readonly fifth: number };
}

const CHILD = `
import http from "node:http";
import net from "node:net";
import { getCloneableBody } from ${JSON.stringify(join(ROOT, "node_modules", "next", "dist", "server", "body-streams.js"))};
import { guardCutRequests } from ${JSON.stringify(join(ROOT, "src", "lib", "cut-request.ts"))};

if (process.argv[2] === "guarded") guardCutRequests();
let now = "";
const uncaught = {};
process.on("uncaughtException", (error) => (uncaught[now] ??= []).push(String(error.code) + " " + error.message));
const heard = [];
let arrived = () => {};
let kept;
let queued;
const server = http.createServer(async (request, response) => {
  if (request.url === "/plain") {
    kept = request.socket;
    response.end("plain");
    return;
  }
  const body = getCloneableBody(request);
  body.cloneBodyStream().resume();
  await body.finalize();
  if (request.url === "/listened") request.on("error", (error) => heard.push(String(error.code)));
  if (request.url === "/given-up") queued = response;
  arrived();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const post = (path) => "POST " + path + " HTTP/1.1\\r\\nHost: cut\\r\\nContent-Length: 2\\r\\n\\r\\n{}";
async function cut(name, paths, before = () => {}) {
  now = name;
  uncaught[name] = [];
  let count = 0;
  const all = new Promise((resolve) => (arrived = () => ++count === paths.length && resolve()));
  const socket = net.connect(server.address().port, "127.0.0.1");
  socket.on("error", () => {});
  socket.write(paths.map(post).join(""));
  await all;
  before();
  await settle();
  socket.destroy();
  await settle();
}
await cut("one request", ["/one"]);
await cut("two requests of one connection", ["/one", "/two"]);
await cut("a request somebody listens on", ["/listened"]);
// The answer behind a waiting one holds no socket yet, so giving it up closes it and leaves the connection open.
await cut("a request whose queued answer was given up", ["/one", "/given-up"], () => queued.destroy());

now = "answered";
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
const get = () => new Promise((resolve, reject) => http.get({ port: server.address().port, host: "127.0.0.1", path: "/plain", agent }, (response) => response.resume().on("end", resolve)).on("error", reject));
await get();
await settle();
const first = kept.listenerCount("close");
for (let i = 0; i < 4; i += 1) await get();
await settle();
const fifth = kept.listenerCount("close");
agent.destroy();
await settle();
const runtime = process.versions.bun === undefined ? process.version : "bun " + process.versions.bun;
process.stdout.write(JSON.stringify({ runtime, uncaught, heard, listeners: { first, fifth } }) + "\\n");
process.exit(0);
`;

/** The Node binaries NODE_TRANSPORT_NODES lists, or the node on PATH; an empty list or no node fails by name. */
function nodes(): string[] {
  const listed = process.env.NODE_TRANSPORT_NODES;
  const found = listed === undefined ? [Bun.which("node")] : listed.split(delimiter).filter((entry) => entry !== "");
  if (found.length === 0 || found.includes(null)) {
    throw new Error("No Node binary: set NODE_TRANSPORT_NODES or put Node 24 or later on PATH");
  }
  return found as string[];
}

let dir: string;
const runs: { readonly bun: boolean; readonly guarded: Report; readonly bare: Report }[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cut-request-"));
  writeFileSync(join(dir, "child.ts"), CHILD);
  const build = await Bun.build({ entrypoints: [join(dir, "child.ts")], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
  const run = async (binary: string, mode: string): Promise<Report> => {
    const child = Bun.spawn([binary, join(dir, "child.js"), mode], {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
      env: { PATH: process.env.PATH ?? "", NODE_ENV: "production" },
      timeout: 30_000,
      killSignal: "SIGKILL",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`The child ${binary} ${mode} exited ${exitCode}: ${stderr}`);
    return JSON.parse(stdout.trim().split("\n").at(-1) as string) as Report;
  };
  for (const binary of [...nodes(), process.execPath]) {
    const [guarded, bare] = await Promise.all([run(binary, "guarded"), run(binary, "bare")]);
    runs.push({ bun: binary === process.execPath, guarded, bare });
  }
}, platformTimeoutMs(60_000));

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("a request whose client cut the connection, after Next.js replaced its body", () => {
  test("reaches no uncaught exception, whether it was alone on its connection or one of two", () => {
    for (const { guarded } of runs) {
      expect({ runtime: guarded.runtime, uncaught: guarded.uncaught }).toEqual({
        runtime: guarded.runtime,
        uncaught: {
          "one request": [],
          "two requests of one connection": [],
          "a request somebody listens on": [],
          "a request whose queued answer was given up": [],
        },
      });
    }
  });

  test("reaches one without the guard, on every listed Node: a Next.js release where this fails needs no guard", () => {
    for (const { bun, bare } of runs) {
      if (!bun) expect(bare.uncaught["one request"]).toEqual(["ECONNRESET aborted"]);
    }
  });

  test("still tells a handler that listens", () => {
    for (const { bun, guarded, bare } of runs) {
      expect(guarded.heard).toEqual(bare.heard);
      if (!bun) expect(guarded.heard).toEqual(["ECONNRESET"]);
    }
  });

  test("leaves one listener on a connection, however many requests it carried", () => {
    for (const { guarded, bare } of runs) {
      expect(guarded.listeners).toEqual({ first: bare.listeners.first + 1, fifth: bare.listeners.fifth + 1 });
    }
  });
});
