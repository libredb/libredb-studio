/**
 * The package's built bundle, its patched ioredis included, on the runtimes production runs: a reply the parser
 * cannot hold and a TLS record the client cannot decrypt each reach the caller as a named error, and the connection
 * serves the next command. Ported from Studio's legacy tests/integration/db/redis-driver.test.ts at ee6a8a52f, its
 * titles kept but where a title named the `[Redis]` warning the package no longer logs (answer change A3): those say
 * what the warning announced, that nothing escaped its caller and the next command answers.
 *
 * This file builds the package once (build-steps.mjs) and runs tests/helpers/driver-harness.ts over the built entry
 * in a Bun child and, bundled with `bun build --target=node`, in one Node child per binary NODE_TRANSPORT_NODES lists
 * (or the node on PATH). Every child is bounded in time by the spawn's timeout (CHILD_BOUND_MS). Only the Node
 * children are bounded in memory, by `--max-old-space-size=256`, so only they run the nested reply: a reply 200,000
 * arrays deep, which without the patch is an allocation that does not stop growing. The Bun child runs every other
 * case and is told not to run that one (the harness's `without-nested-reply`): Bun's `--smol` asks the collector to
 * run more often and sets no ceiling on the heap, so it bounds nothing, and the Bun child does not take it. The two
 * runtimes report socket errors differently: after an unreadable TLS record Bun closes the socket while Node keeps it
 * open, so the Node child is the one that holds the fatal-error path for an error the socket survives.
 *
 * The driver is patched (the package's patches/ioredis@5.11.1.patch): the parser's throw takes ioredis's own
 * fatal-error path, which rejects the commands in flight and reconnects under the package's options (the session's
 * connection keeps ioredis's default retry strategy); an error the TLS socket survives takes the same path, and
 * commands not yet sent wait for the next connection; the stream keeps its error listener for its whole life; and a
 * reset fails the commands in flight with ioredis's own "Connection is closed." instead of leaving them unsettled, now
 * that the package stops ioredis from sending them again on the next connection (`autoResendUnfulfilledCommands`).
 *
 * A failure reads `<kind>: <message>`, the kind the record's error carries for Studio's host: `query` where legacy
 * named its QueryError, `connection` where it named its ConnectionError.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { buildPackage } from "../../build-steps.mjs";
import type { CaseReport, DriverReport } from "../helpers/driver-harness";
import { howItFailed } from "../helpers/spawn-outcome";
import { tunnelTlsCertificates } from "../helpers/tls-material";

const HARNESS = join(import.meta.dir, "../helpers/driver-harness.ts");
const PONG = 'ok {"result":"PONG"}';
/** ioredis's fatal-error path appends this sentence to the message of every error it takes. */
const FATAL = "\\. Please report this\\.$";
/** How Node (OpenSSL) and Bun (BoringSSL) word a TLS record the client cannot decrypt. */
const UNREADABLE = "(decryption failed or bad record mac|DECRYPTION_FAILED_OR_BAD_RECORD_MAC)";
/** How long one child may run: the harness's cases take seconds each. */
const CHILD_BOUND_MS = 180_000;

function nodeBinaries(): string[] {
  const listed = process.env.NODE_TRANSPORT_NODES;
  const nodes = listed === undefined ? [Bun.which("node")] : listed.split(delimiter).filter((entry) => entry !== "");
  if (nodes.length === 0 || nodes.includes(null)) {
    throw new Error("No Node binary: set NODE_TRANSPORT_NODES or put Node 24 or later on PATH");
  }
  return nodes as string[];
}

/** Runs one child to its end, bounded in time, and reads the JSON report it prints last. */
function run(command: string, args: string[], env: Record<string, string>): DriverReport {
  const child = Bun.spawnSync([command, ...args], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: CHILD_BOUND_MS,
  });
  if (child.exitCode !== 0) {
    throw new Error(`${command} ${howItFailed(child)} running the harness: ${child.stderr.toString()}`);
  }
  const lines = child.stdout
    .toString()
    .split(/\r?\n/)
    .filter((line) => line !== "");
  return JSON.parse(lines[lines.length - 1] as string) as DriverReport;
}

let dir = "";
const reports: DriverReport[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "redis-driver-"));
  await buildPackage({ outdir: join(dir, "out"), metafile: undefined });
  const entry = join(dir, "out", "dist", "index.mjs");
  const build = await Bun.build({ entrypoints: [HARNESS], target: "node", format: "esm", outdir: dir });
  if (!build.success) throw new Error(`Bun.build could not bundle the harness: ${build.logs.join("\n")}`);
  const { local } = tunnelTlsCertificates();
  const env = { REDIS_HARNESS_TLS_CERT: local.cert, REDIS_HARNESS_TLS_KEY: local.key };
  reports.push(run(process.execPath, [HARNESS, entry, "without-nested-reply"], env));
  for (const node of nodeBinaries()) {
    reports.push(
      run(node, ["--max-old-space-size=256", join(dir, "driver-harness.js"), entry, "with-nested-reply"], env),
    );
  }
}, 600_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The harness's nested reply cases, which only a Node child runs. */
const NESTED_CASES = [
  "deeply nested reply",
  "deeply nested reply answering SELECT",
  "deeply nested reply answering the read-only proof",
];

function nodeReports(): DriverReport[] {
  return reports.filter((report) => report.runtime === "node");
}

function find(report: DriverReport, name: string): CaseReport {
  const found = report.cases.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`the ${report.runtime} harness reported no case "${name}"`);
  return found;
}

describe("Redis over the patched ioredis, on Bun and Node", () => {
  test("every runtime ran", () => {
    expect(reports.map((report): string => report.runtime)).toEqual(["bun", ...nodeBinaries().map(() => "node")]);
  });

  test("the nested reply runs only in the Node children, the ones bounded in memory", () => {
    const nested = (report: DriverReport) =>
      report.cases.filter((entry) => entry.name.startsWith("deeply nested reply")).map((entry) => entry.name);
    const [bun, ...node] = reports as [DriverReport, ...DriverReport[]];
    expect(nested(bun)).toEqual([]);
    for (const report of node) {
      expect(nested(report)).toEqual(NESTED_CASES);
    }
  });

  test("an array header no JS array can hold fails the command with a named error, and the next command answers", () => {
    for (const report of reports) {
      const reply = find(report, "oversized array header");
      expect(reply.call).toMatch(new RegExp(`^query: Redis error: .+${FATAL}`));
      expect(reply.next).toBe(PONG);
      expect(reply.escaped).toEqual([]);
    }
  });

  test("a reply nested deeper than the stack fails the command with a named error, and the next command answers", () => {
    for (const report of nodeReports()) {
      const reply = find(report, "deeply nested reply");
      expect(reply.call).toMatch(new RegExp(`^query: Redis error: Maximum call stack size exceeded\\.?${FATAL}`));
      expect(reply.next).toBe(PONG);
      expect(reply.escaped).toEqual([]);
    }
  });

  test("the same header answering a connect fails the connect with a named error", () => {
    for (const report of reports) {
      const connect = find(report, "oversized array header while connecting");
      expect(connect.call).toMatch(new RegExp(`^connection: Failed to connect to Redis: .+${FATAL}`));
      expect(connect.escaped).toEqual([]);
    }
  });

  test("the same replies answering the SELECT of a numbered database fail the connect with a named error", () => {
    for (const report of reports) {
      for (const name of ["oversized array header answering SELECT", "deeply nested reply answering SELECT"]) {
        if (report.runtime === "bun" && name.startsWith("deeply nested reply")) continue;
        const connect = find(report, name);
        expect(connect.call).toMatch(new RegExp(`^connection: Failed to connect to Redis: .+${FATAL}`));
        expect(connect.escaped).toEqual([]);
      }
    }
  });

  test("the same replies answering the agent read-only proof fail the connect with a named error", () => {
    for (const report of reports) {
      for (const name of [
        "oversized array header answering the read-only proof",
        "deeply nested reply answering the read-only proof",
      ]) {
        if (report.runtime === "bun" && name.startsWith("deeply nested reply")) continue;
        const connect = find(report, name);
        expect(connect.call).toMatch(new RegExp(`^connection: Failed to connect to Redis: .+${FATAL}`));
        expect(connect.escaped).toEqual([]);
      }
    }
  });

  // Legacy: "... on an idle connection is reported, and the next command answers" (the `[Redis]` warning, A3).
  test("an unreadable TLS record and then a reset on an idle connection escape no caller, and the next command answers", () => {
    for (const report of reports) {
      const idle = find(report, "unreadable TLS record then reset");
      expect(idle.next).toBe(PONG);
      expect(idle.escaped).toEqual([]);
    }
  });

  // Legacy: "... the record is reported and the command answers" (the `[Redis]` warning, A3).
  test("an unreadable TLS record and then a command: the record escapes no caller and the command answers", () => {
    for (const report of reports) {
      const write = find(report, "unreadable TLS record then a command");
      // The record closes the connection, so the command is written to the next one, not to the failed socket.
      expect(write.call).toBe(PONG);
      expect(write.escaped).toEqual([]);
    }
  });

  test("an unreadable TLS record and a reset while connecting fail the connect with a named error", () => {
    for (const report of reports) {
      const connect = find(report, "unreadable TLS record while connecting, then reset");
      expect(connect.call).toMatch(new RegExp(`^connection: Failed to connect to Redis: .*${UNREADABLE}`));
      expect(connect.escaped).toEqual([]);
    }
  });

  test("an unreadable TLS record fails the command in flight with a named error, once, and the next command answers", () => {
    for (const report of reports) {
      const inflight = find(report, "unreadable TLS record while a command waits");
      expect(inflight.call).toMatch(new RegExp(`^query: Redis error: .*${UNREADABLE}`));
      // The server may have run the command before the record, so it is not sent again on the next connection.
      expect(inflight.delivered).toBe(1);
      expect(inflight.next).toBe(PONG);
      expect(inflight.escaped).toEqual([]);
    }
  });

  test("an unreadable TLS record while connecting fails the connect with a named error", () => {
    for (const report of reports) {
      const connect = find(report, "unreadable TLS record while connecting");
      expect(connect.call).toMatch(new RegExp(`^connection: Failed to connect to Redis: .*${UNREADABLE}`));
      expect(connect.escaped).toEqual([]);
    }
  });

  test("an unreadable TLS record answering the SELECT or the read-only proof fails the connect with a named error", () => {
    for (const report of reports) {
      for (const name of [
        "unreadable TLS record answering SELECT",
        "unreadable TLS record answering the read-only proof",
      ]) {
        const connect = find(report, name);
        expect(connect.call).toMatch(new RegExp(`^connection: Failed to connect to Redis: .*${UNREADABLE}`));
        expect(connect.escaped).toEqual([]);
      }
    }
  });

  // Legacy: "... is reported like the first error" (the `[Redis]` warnings, A3).
  test("a reset that follows the record while the connection closes escapes no caller, and the next command answers", () => {
    for (const report of reports) {
      const closing = find(report, "unreadable TLS record then reset while the connection closes");
      expect(closing.next).toBe(PONG);
      expect(closing.escaped).toEqual([]);
    }
  });

  test("a command sent while the client reconnects after the record waits for a connection that answers it", () => {
    for (const report of reports) {
      const queued = find(report, "unreadable TLS record, then a command sent while the client reconnects");
      expect(queued.call).toBe('ok {"result":"value"}');
      expect(queued.delivered).toBe(1);
      expect(queued.escaped).toEqual([]);
    }
  });

  test("a reset while a command waits fails the command with a named error, once, and the next command answers", () => {
    for (const report of reports) {
      const reset = find(report, "reset while a command waits");
      // The exact message also holds the patch's `!stream.destroyed` check: without it, the reset's own error would
      // take the fatal-error path and fail the command with "read ECONNRESET" instead.
      expect(reset.call).toBe("query: Redis error: Connection is closed.");
      // The server may have run the command before the reset, so it is not sent again on the next connection.
      expect(reset.delivered).toBe(1);
      expect(reset.next).toBe(PONG);
      expect(reset.escaped).toEqual([]);
    }
  });

  test("a command sent while the client reconnects after a reset waits for a connection that answers it, once", () => {
    for (const report of reports) {
      const queued = find(report, "reset, then a command sent while the client reconnects");
      // The command is sent once the client is reconnecting, so it is not written to the connection that reset.
      expect(queued.call).toBe('ok {"result":"value"}');
      expect(queued.delivered).toBe(1);
      expect(queued.escaped).toEqual([]);
    }
  });

  test("a header no JS array can hold answering the SELECT of an object read fails the read as a failed connect", () => {
    for (const report of reports) {
      const read = find(report, "oversized array header answering an object read's SELECT");
      expect(read.call).toMatch(new RegExp(`^connection: Failed to connect to Redis: .+${FATAL}`));
      expect(read.escaped).toEqual([]);
    }
  });

  test("a header no JS array can hold answering an object read fails the read with a named error", () => {
    for (const report of reports) {
      const read = find(report, "oversized array header answering an object read");
      expect(read.call).toMatch(new RegExp(`^query: Redis error: .+${FATAL}`));
      expect(read.escaped).toEqual([]);
    }
  });

  // ioredis selects a numbered database again on the connection that follows a reset with a SELECT it sends itself for
  // its `db` option, which no caller awaits, before the ready check. A failure of it is the client's `error` event,
  // which the package takes and does not throw; a reset before the ready check leaves it unsettled, and the next
  // connection sends its own. The next command still runs in the database. The SELECTs ioredis sends itself after the
  // ready check have no handler (the patch leaves them as ioredis ships them), so a connection that reached one here,
  // instead of being selected before the ready check, would fail these cases with an unhandled rejection.
  // Legacy: "... waits is logged, and the next command runs in the database" (the `[Redis]` warnings, A3).
  test("a reset while the reconnect's own SELECT waits escapes no caller, and the next command runs in the database", () => {
    for (const report of reports) {
      const reselect = find(report, "reset while the reconnect's own SELECT of database 1 waits");
      expect(reselect.escaped).toEqual([]);
      expect(reselect.call).toBe('ok {"result":"value"}');
      expect(reselect.database).toBe("1");
    }
  });

  // Legacy: "... answering the reconnect's own SELECT is logged, and the next command answers" (A3).
  test("a header no JS array can hold answering the reconnect's own SELECT escapes no caller, and the next command answers", () => {
    for (const report of reports) {
      const reselect = find(report, "oversized array header answering the reconnect's own SELECT of database 1");
      expect(reselect.escaped).toEqual([]);
      expect(reselect.call).toBe('ok {"result":"value"}');
      expect(reselect.database).toBe("1");
    }
  });

  test("a reset while an object read selects its database again marks the kind in flight unavailable by name", () => {
    for (const report of reports) {
      const read = find(report, "reset while an object read selects its database again after a reset");
      expect(read.escaped).toEqual([]);
      // The count answers a kind it could not count as unavailable, with the driver's message. The next kind's read
      // waits for a connection that is ready in the database, and is counted there.
      expect(read.call).toBe('ok {"keyspace":{"unavailable":"Connection is closed."},"function":{"count":0}}');
      expect(read.next).toBe(PONG);
    }
  });

  // ioredis records with a command queued while it reconnects the database the client is in, and the package gives it
  // the session's database as its `db` option, so the command runs there and never in database 0.
  test("a command sent after the reconnect opens and before it is ready runs in the session's database", () => {
    for (const report of reports) {
      const queued = find(report, "a command sent after the reconnect opens and before it is ready, in database 1");
      expect(queued.call).toBe('ok {"result":"value"}');
      expect(queued.database).toBe("1");
      expect(queued.escaped).toEqual([]);
    }
  });

  // The package closes a client whose reconnect's SELECT of the database the server refused, whatever the reply, so
  // the command waiting fails by name and none runs in database 0; the session's next call opens its client again,
  // which then selects the database or is refused by name.
  test("a reconnect whose SELECT of the database is refused fails the command waiting by name, and none of them runs", () => {
    for (const report of reports) {
      const refused = find(report, "the server refuses the reconnect's SELECT of database 1");
      expect(refused.call).toBe("query: Redis refused database 1 after a reconnect: ERR DB index is out of range");
      expect(refused.delivered).toBe(0);
      expect(refused.next).toBe("query: Redis refused database 1: ERR DB index is out of range");
      expect(refused.escaped).toEqual([]);
    }
  });

  test("a reconnect whose SELECT is answered BUSY fails the command waiting, and the next connect answers in the database", () => {
    const busy = "BUSY Redis is busy running a script. You can only call SCRIPT KILL or SHUTDOWN NOSAVE.";
    for (const report of reports) {
      const refused = find(
        report,
        "the server answers the reconnect's SELECT of database 1 with BUSY, then selects it again",
      );
      expect(refused.call).toBe(`query: Redis refused database 1 after a reconnect: ${busy}`);
      expect(refused.delivered).toBe(0);
      expect(refused.next).toBe('ok {"result":"value"}');
      expect(refused.database).toBe("1");
      expect(refused.escaped).toEqual([]);
    }
  });

  test("a reset while an object read waits fails the read with the editor's named error, once", () => {
    for (const report of reports) {
      const read = find(report, "reset while an object read waits");
      expect(read.call).toBe("query: Redis error: Connection is closed.");
      expect(read.delivered).toBe(1);
      expect(read.escaped).toEqual([]);
    }
  });
});
