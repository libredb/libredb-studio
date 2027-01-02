import { expect, test } from "bun:test";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import net from "node:net";
import * as path from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

const ROOT = path.resolve(import.meta.dir, "../..");
const NEXT_CLI = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
const RESETS = 12;
const PROBE_BODY = { probe: "body-replay" };

type DevChild = ChildProcessByStdio<null, Readable, Readable>;

/** The small app puts a Node proxy in front of a POST route whose response cannot finish before the client resets. */
function fixture(): string {
  const parent = path.join(ROOT, "node_modules", ".cache");
  fs.mkdirSync(parent, { recursive: true });
  const directory = fs.mkdtempSync(path.join(parent, "next-dev-reset-"));
  const route = (name: string) => {
    fs.mkdirSync(path.join(directory, "app", "api", name), { recursive: true });
  };
  fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({ private: true, type: "module" }));
  fs.writeFileSync(path.join(directory, "next.config.mjs"), "export default {};\n");
  fs.writeFileSync(
    path.join(directory, "proxy.js"),
    `import { NextResponse } from "next/server";
export function proxy() {
  return NextResponse.next();
}
export const config = { matcher: ["/api/:path*"] };
`,
  );
  route("slow");
  fs.writeFileSync(
    path.join(directory, "app", "api", "slow", "route.js"),
    `export async function POST(request) {
  await new Promise((resolve) => setTimeout(resolve, 250));
  const echo = await request.json();
  return Response.json({ ok: true, echo });
}
`,
  );
  route("health");
  fs.writeFileSync(
    path.join(directory, "app", "api", "health", "route.js"),
    `export function GET() {
  return Response.json({ ok: true });
}
`,
  );
  route("uncaught");
  fs.writeFileSync(
    path.join(directory, "app", "api", "uncaught", "route.js"),
    `export function GET() {
  setTimeout(() => {
    throw new Error("intentional next-dev timer throw");
  }, 10);
  return new Response("scheduled");
}
`,
  );
  fs.writeFileSync(
    path.join(directory, "instrumentation.js"),
    `export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./exit-policy.js");
}
`,
  );
  fs.writeFileSync(
    path.join(directory, "exit-policy.js"),
    `process.on("uncaughtException", (error) => {
  console.error("intentional test exit policy", error);
  process.exit(70);
});
`,
  );
  return directory;
}

async function resetCompletePost(port: number): Promise<void> {
  const socket = net.createConnection({ host: "127.0.0.1", port });
  socket.on("error", () => {});
  await once(socket, "connect");
  const body = JSON.stringify(PROBE_BODY);
  const request = [
    "POST /api/slow HTTP/1.1",
    `Host: 127.0.0.1:${port}`,
    "Content-Type: application/json",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Connection: keep-alive",
    "",
    "",
  ].join("\r\n");
  await new Promise<void>((resolve) => {
    socket.write(request + body, () => resolve());
  });
  await delay(5);
  socket.resetAndDestroy();
}

async function stopChild(
  child: DevChild,
  completed: Promise<[number | null, NodeJS.Signals | null]>,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    await completed;
    return;
  }
  child.kill("SIGTERM");
  const exited = await Promise.race([completed, delay(3_000, "timeout")]);
  if (exited === "timeout" && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await completed;
  }
}

async function consume(response: Response): Promise<Response> {
  await response.arrayBuffer();
  return response;
}

test("a reset request leaves next dev serving, while a real uncaught exception still exits 70", async () => {
  const directory = fixture();
  let child: DevChild | undefined;
  let completed: Promise<[number | null, NodeJS.Signals | null]> | undefined;
  let output = "";
  try {
    child = spawn("node", [NEXT_CLI, "dev", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: directory,
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", NO_COLOR: "1", NODE_OPTIONS: "" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const running = child;
    const capture = (chunk: Buffer) => {
      output += chunk.toString();
    };
    running.stdout.on("data", capture);
    running.stderr.on("data", capture);
    completed = once(running, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
    const refusal = () => new Error(`next dev stopped early (${running.exitCode ?? running.signalCode})\n${output}`);

    const until = Date.now() + 30_000;
    let port: number | undefined;
    while (port === undefined) {
      if (running.exitCode !== null || running.signalCode !== null) throw refusal();
      const match = /- Local:\s+http:\/\/(?:localhost|127\.0\.0\.1):(\d+)/.exec(output);
      if (match?.[1] !== undefined) {
        port = Number(match[1]);
        break;
      }
      if (Date.now() >= until) throw new Error(`next dev did not become ready\n${output}`);
      await delay(50);
    }

    const warmed = await fetch(`http://127.0.0.1:${port}/api/slow`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(PROBE_BODY),
    });
    expect(warmed.status).toBe(200);
    expect(await warmed.json()).toEqual({ ok: true, echo: PROBE_BODY });

    for (let index = 0; index < RESETS; index += 1) {
      await resetCompletePost(port);
      if (running.exitCode !== null || running.signalCode !== null) throw refusal();
    }
    // Let Node's socket-close listeners run before checking that the same process still answers.
    await delay(100);
    if (running.exitCode !== null || running.signalCode !== null) throw refusal();
    const healthy = await consume(await fetch(`http://127.0.0.1:${port}/api/health`));
    expect(healthy.status).toBe(200);

    const scheduled = await consume(await fetch(`http://127.0.0.1:${port}/api/uncaught`));
    expect(scheduled.status).toBe(200);
    const outcome = await Promise.race([completed, delay(10_000, "timeout")]);
    if (outcome === "timeout") throw new Error(`next dev did not exit after the timer throw\n${output}`);
    expect(outcome[0]).toBe(70);
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nNext.js output:\n${output}`, {
      cause: error,
    });
  } finally {
    if (child !== undefined && completed !== undefined) {
      await stopChild(child, completed);
    }
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 120_000);
