import assert from "node:assert/strict";
import { once } from "node:events";
import { type BackendSession, openSession } from "../backend-session";
import { type BackendRuntime, backendRuntime, forkBackend, runtimeName } from "./runtime";
import { shippedEnabledEngines } from "./shipped-engines";

describe("LIBREDB_BACKEND_RUNTIME", () => {
  it("names node or vscode and nothing else", () => {
    assert.equal(runtimeName("node"), "node");
    assert.equal(runtimeName("vscode"), "vscode");
    assert.throws(() => runtimeName("bun"), { message: 'LIBREDB_BACKEND_RUNTIME is "bun"; set it to node or vscode.' });
    assert.throws(() => runtimeName(undefined), {
      message: 'LIBREDB_BACKEND_RUNTIME is "undefined"; set it to node or vscode.',
    });
  });
});

/** Closes the channel and resolves the child's exit code, with the milliseconds it took. */
async function disconnect(session: BackendSession): Promise<{ code: number | null; ms: number }> {
  const started = Date.now();
  const exited = once(session.child, "exit");
  session.connection.dispose();
  session.child.disconnect();
  const [code] = (await exited) as [number | null];
  return { code, ms: Date.now() - started };
}

describe("the backend child", () => {
  let runtime: BackendRuntime;
  const forked: BackendSession[] = [];
  /** A child forked with the supervisor's options, ended after the case if the case did not end it. */
  const forkChild = (): BackendSession => {
    const session = openSession(forkBackend(runtime));
    forked.push(session);
    return session;
  };

  before(async () => {
    runtime = await backendRuntime();
  });

  // A case that fails before it closes the channel leaves its child running, and the child's IPC channel keeps Mocha's
  // process alive after its summary: end every child a case left.
  afterEach(async () => {
    for (const session of forked.splice(0)) {
      if (session.child.exitCode === null && session.child.signalCode === null) {
        const exited = once(session.child, "exit");
        session.child.kill("SIGKILL");
        await exited;
      }
      session.connection.dispose();
    }
  });

  it("answers initialize with the runtime it was forked on and the enabled providers", async () => {
    const session = forkChild();
    const answer = await session.initialize();
    const { node, electron, modules } = answer.runtime;
    console.log(
      `${runtime.name}: ${runtime.execPath}, node ${node}, electron ${electron ?? "none"}, modules ${modules}`,
    );
    if (runtime.name === "vscode") {
      assert.match(electron ?? "", /^\d+\.\d+\.\d+$/);
      assert.match(node, /^24\./);
    } else {
      assert.equal(electron, null);
      assert.equal(node, process.versions.node);
    }
    assert.deepEqual(answer.enabledProviders, shippedEnabledEngines());
    assert.equal((await disconnect(session)).code, 0);
  });

  it("exits 0 within 3 s once its host closes the channel", async () => {
    const session = forkChild();
    await session.initialize();
    const { code, ms } = await disconnect(session);
    assert.equal(code, 0);
    assert.ok(ms < 3000, `the child took ${ms} ms to exit`);
  });
});
