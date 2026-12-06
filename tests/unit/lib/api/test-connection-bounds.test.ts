/**
 * Test connection's deadline with a real timer, in a bounded Node child (src/lib/api/test-connection.ts;
 * docs/providers/CONTRACT.md, clauses C-56 and C-75): an open that never settles, and a health read through the host
 * core that never settles, are each cut at the test's deadline, its engine's connect budget, and answered as the
 * test's `ConnectionError`, so the child answers within its spawn timeout. Without
 * the deadline the child waits until the spawn timeout kills it, and the case fails within seconds; the child holds a
 * referenced interval, so Node cannot exit early on the unsettled wait (tests/helpers/bounded-node-child.ts).
 *
 * The provider factory reaches ssh2's native addon, which the child's bundle cannot load, so the child takes a stub of
 * it: a one-shot open that never settles, or, for the health case, answers a provider package's session whose health
 * read never settles, no open single-writer handle, and a tunnel scope that runs its function on the connection as it
 * is. The engine is a package record holding only what Test Connection reads. The case reaches the stub through one
 * global the case sets before the test starts, `__testConnectionBoundsCase`, since the stub is bundled in place of the
 * factory and the case imports nothing from it. The child installs a host core, as the extension's child and the
 * server's instrumentation do. Before LibreDB, the last legacy engine, moved into its provider package (#3182), the stub
 * answered a legacy provider whose connect never settled, and a stub of the one open function stood in for the legacy
 * adapter's provider modules.
 *
 * `test-connection.test.ts` holds the same rule with a mocked factory in the test process.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { testConnection } from "@/lib/api/test-connection";
import type { packageConnectBudget } from "@/lib/provider-host/open-context";

import type { createHostCore } from "@/lib/provider-host/core/host-core";
import type { installHostCore } from "@/lib/provider-host/instance";
import { boundedChild } from "../../../helpers/bounded-node-child";

interface ChildDeps {
  readonly testConnection: typeof testConnection;
  readonly packageConnectBudget: typeof packageConnectBudget;
  readonly createHostCore: typeof createHostCore;
  readonly installHostCore: typeof installHostCore;
}

const SOURCE = path.join(import.meta.dir, "..", "..", "..", "..", "src");

/**
 * The factory the child bundles in place of the real one: its one-shot open never settles, or, for the health case,
 * answers a package's session whose health read never settles and that offers no other call.
 */
const FACTORY_STUB = `
const never = () => new Promise(() => {});
const healthCase = () => globalThis.__testConnectionBoundsCase === "never-answers-health";
const session = {
  calls: {
    console: { execute: { honours: [] }, cancel: "not-offered", endScope: "not-offered", transaction: "not-offered" },
    objects: { tree: "not-offered", source: "not-offered" },
    maintenance: { run: "not-offered", preview: "not-offered" },
    monitoring: { panel: "not-offered", poolStats: "not-offered" },
    testConnection: { check: "not-offered" },
  },
  health: never,
  close: async () => {},
};
const env = { get: () => undefined };
export const findOpenSingleWriterProvider = () => null;
export const isSingleWriterFileOpen = () => false;
export const withEngineOneShotTunnel = async (connection, _engine, _scrub, run) => run(connection);
export const openEngineOnce = async () => (healthCase() ? { form: "session", session, env, socketEgress: {} } : never());
`;

const child = boundedChild({
  label: "test-connection-bounds",
  imports: [
    { from: path.join(SOURCE, "lib", "api", "test-connection.ts"), names: ["testConnection"] },
    { from: path.join(SOURCE, "lib", "provider-host", "open-context.ts"), names: ["packageConnectBudget"] },
    { from: path.join(SOURCE, "lib", "provider-host", "core", "host-core.ts"), names: ["createHostCore"] },
    { from: path.join(SOURCE, "lib", "provider-host", "instance.ts"), names: ["installHostCore"] },
  ],
  stubs: [{ specifier: "@/lib/db/factory", source: FACTORY_STUB }],
  runCase: async (deps: ChildDeps, name: string) => {
    (globalThis as { __testConnectionBoundsCase?: string }).__testConnectionBoundsCase = name;
    deps.installHostCore(deps.createHostCore(), "test");
    // A provider package's record holding only what Test Connection reads of it: no tunnel, no cautions, no
    // single-writer file, no field rule, and the host's default connect budget. The child read LibreDB's legacy record
    // before LibreDB, the last legacy engine, moved into its provider package (#3182); a package's record holds its
    // package's functions, which a bundled child built from the test's sources cannot compose.
    const engine = {
      id: "acmebounds",
      offers: { legacyProvider: false, sshTunnel: false, testCautions: false },
      grants: { singleWriterFile: false, ownWords: "code-only" },
      fieldRules: { connectionFields: [], fieldRules: {} },
      catalog: {},
    } as never;
    const connection = { id: "bounds", name: "bounds", type: "acmebounds", host: "127.0.0.1", port: 5432 };
    try {
      await deps.testConnection(
        connection as never,
        engine,
        { allowExternalFileAccess: false },
        "bounds",
        { logged: false },
        // The test's deadline, the engine's connect budget, ends 50 ms from now.
        Date.now() - deps.packageConnectBudget(engine) + 50,
      );
      return "answered";
    } catch (error) {
      return (error as Error).name;
    }
  },
  heapLimitMiB: 256,
  timeoutMs: 3_000,
});

beforeAll(async () => {
  await child.build();
});

afterAll(() => {
  child.remove();
});

describe("Test connection's deadline in a bounded child", () => {
  test("an open that never settles is cut at the test's deadline", async () => {
    expect(await child.run<string>("never-connects")).toBe("ConnectionError");
  });

  test("a health read that never settles is cut at the test's deadline", async () => {
    expect(await child.run<string>("never-answers-health")).toBe("ConnectionError");
  });
});
