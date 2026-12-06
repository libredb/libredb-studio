/**
 * The guard over `dns.lookupService`, measured against the throw it exists for (#1677).
 *
 * THIS IS NOT A STYLE FIX. `node-opcua-hostname` resolves this host's name at import time, does not
 * await it, and calls `dns.lookupService` with whatever `dns.lookup` answered. An address carrying
 * a zone index makes `lookupService` THROW rather than call back, inside a callback where the
 * library's own try/catch cannot see it - and Node's default for an uncaught exception is to exit.
 * Measured: Node 24.14.0 on the development host resolved the name to `::1` and nothing happened;
 * Bun 1.4.2 resolved it to a zone-indexed link-local address and the error arrived uncaught.
 */
import { afterAll, describe, expect, test } from "bun:test";
import dns from "node:dns";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { lookupServiceIsGuarded } from "../../src/hostname-guard";
import { howItFailed } from "../helpers/spawn-outcome";

/** The address that throws: a link-local IPv6 with the zone index the kernel reports with it. */
const ZONED = "fe80::18aa:2794:76e0:ef24%15";

describe("the dns.lookupService guard", () => {
  // The wire, the driver chunk's entry, is what imports the guard before the library bridge now (wire.ts).
  test("is installed by importing the module, which is what `library.ts` relies on", () => {
    expect(lookupServiceIsGuarded()).toBe(true);
  });

  /**
   * The control AND the fix in one measurement: the raw call throws, the guarded one does not, and
   * the error arrives where the library already handles it.
   */
  test("a zone-indexed address answers as an error instead of throwing", async () => {
    const answer = await new Promise<{
      threw: unknown;
      error: unknown;
      called: boolean;
    }>((resolve) => {
      let called = false;
      try {
        dns.lookupService(ZONED, 0, (error) => {
          called = true;
          resolve({ threw: undefined, error, called });
        });
      } catch (threw) {
        resolve({ threw, error: undefined, called });
      }
    });

    expect(answer.threw).toBeUndefined();
    expect(answer.called).toBe(true);
    expect((answer.error as { code?: string } | undefined)?.code).toBe("ERR_INVALID_ARG_VALUE");
  });

  /** A valid address is untouched: the callback is reached, whatever the host's reverse DNS says. */
  test("a valid address still answers through the callback", async () => {
    const reached = await new Promise<boolean>((resolve) => {
      try {
        dns.lookupService("127.0.0.1", 0, () => resolve(true));
      } catch {
        resolve(false);
      }
    });
    expect(reached).toBe(true);
  });

  /**
   * Wrapping the wrapper would make every lookup one frame deeper per import, and an installer that
   * cannot tell its own work from the platform's would do exactly that.
   */
  test("a second import does not wrap the wrapper", async () => {
    const before = dns.lookupService;
    await import("../../src/hostname-guard");
    expect(dns.lookupService).toBe(before);
    expect(lookupServiceIsGuarded()).toBe(true);
  });
});

const scratch: string[] = [];
afterAll(() => {
  for (const directory of scratch) rmSync(directory, { recursive: true, force: true });
});

/** The child's resident memory bound, in bytes: measured, importing the wire stays under 120 MB on Bun 1.4.4. */
const CHILD_MEMORY_BOUND = 512 * 1024 * 1024;

/**
 * A child that answers every `dns.lookup` with the zone-indexed address, as the measured host answered its own name,
 * then imports `module` and waits for the library's unawaited name resolution to finish. An uncaught exception exits
 * 3 naming its code; a clean run exits 0.
 *
 * BOUNDED IN TIME AND IN MEMORY, in the child itself. The child runs the package's TypeScript source, which only Bun
 * runs, and Bun takes no heap limit flag as Node's `--max-old-space-size`, so the child watches its own resident memory
 * and exits 4 naming it past `CHILD_MEMORY_BOUND`; the spawn's timeout bounds its time.
 */
function importOnZonedHost(module: string): { exitCode: number | null; stderr: string; failure: string } {
  const directory = mkdtempSync(path.join(tmpdir(), "opcua-guard-"));
  scratch.push(directory);
  const script = path.join(directory, "child.mjs");
  writeFileSync(
    script,
    [
      'import dns from "node:dns";',
      `dns.lookup = (_name, options, callback) => {`,
      '  const answer = typeof options === "function" ? options : callback;',
      `  queueMicrotask(() => answer(null, ${JSON.stringify(ZONED)}, 6));`,
      "};",
      "const watch = setInterval(() => {",
      "  const rss = process.memoryUsage().rss;",
      `  if (rss > ${CHILD_MEMORY_BOUND}) {`,
      "    console.error(`over the memory bound: ${rss} bytes`);",
      "    process.exit(4);",
      "  }",
      "}, 20);",
      "watch.unref();",
      'process.on("uncaughtException", (error) => {',
      '  console.error(`uncaught ${error.code ?? ""} ${error.message}`);',
      "  process.exit(3);",
      "});",
      `await import(${JSON.stringify(module)});`,
      "setTimeout(() => process.exit(0), 500);",
      "",
    ].join("\n"),
  );
  const run = Bun.spawnSync([process.execPath, script], { stdout: "pipe", stderr: "pipe", timeout: 60_000 });
  const stderr = run.stderr.toString();
  return { exitCode: run.exitCode, stderr, failure: `the child ${howItFailed(run)}: ${stderr}` };
}

/**
 * The guard as the package installs it: inside the driver chunk, by the wire's first import, before the library is
 * evaluated. On Linux and macOS the library resolves this host's name through `dns.lookup` and `dns.lookupService`; on
 * Windows it reads COMPUTERNAME and resolves nothing, so there the child exits 0 either way and the control below is
 * skipped, while the order itself is held on every platform by the seam guard (seam-guard.test.ts).
 */
describe("the guard inside the driver chunk", () => {
  test("importing the wire on a host whose name resolves to a zone-indexed address raises nothing uncaught", () => {
    const outcome = importOnZonedHost(path.resolve(import.meta.dir, "../../src/wire.ts"));
    if (outcome.exitCode !== 0) throw new Error(outcome.failure);
    expect(outcome.stderr).not.toContain("uncaught");
  }, 90_000);

  test.skipIf(process.platform === "win32")(
    "the library imported without the guard raises ERR_INVALID_ARG_VALUE uncaught on such a host, the control (POSIX only: Windows resolves no name)",
    () => {
      const outcome = importOnZonedHost(Bun.resolveSync("node-opcua-client", import.meta.dir));
      expect(outcome.exitCode).toBe(3);
      expect(outcome.stderr).toContain("uncaught ERR_INVALID_ARG_VALUE");
    },
    90_000,
  );
});
