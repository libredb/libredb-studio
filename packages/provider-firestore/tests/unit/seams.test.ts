import { describe, expect, test } from "bun:test";
import { homedir, platform } from "node:os";
import { envReader } from "@libredb/provider-sdk/calls";
import type { EnvDeclaration } from "@libredb/provider-sdk/manifest";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { resolveSeams } from "../../src/seams";
import { FIRESTORE_FAILURES } from "../../src/transport-failures";
import { fakeSeams } from "../helpers/firestore-seams";

const LANE_OPTIONS = {
  origin: { scheme: "http", host: "127.0.0.1", port: 9 },
  tls: null,
  maxSockets: 1,
  headers: {},
  lookup: () => null,
  failures: FIRESTORE_FAILURES,
} as const;

/** The call's declared environment over `values`, as the host builds `ctx.env` from the manifest's runtime.env. */
const callEnv = (values: Readonly<Record<string, string>> = {}) =>
  envReader(manifest.runtime.env as readonly EnvDeclaration[], (name) =>
    Object.hasOwn(values, name) ? values[name] : undefined,
  );

describe("firestore resolveSeams environment", () => {
  test("the environment is the call's declared reader, by identity, and a name the manifest does not declare is refused", () => {
    const env = callEnv({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" });
    const seams = resolveSeams(env);
    expect(seams.env).toBe(env);
    expect(seams.env.get("FIRESTORE_EMULATOR_HOST")).toBe("127.0.0.1:8080");
    expect(() => seams.env.get("PATH")).toThrow("which its manifest does not declare in runtime.env");
  });
});

describe("firestore resolveSeams real defaults", () => {
  const seams = resolveSeams(callEnv());

  test("is frozen", () => {
    expect(Object.isFrozen(seams)).toBe(true);
  });

  test("clock, platform, home directory and file read are the runtime's", () => {
    const before = Date.now();
    const now = seams.now();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
    expect(seams.platform).toBe(platform());
    expect(seams.homeDir()).toBe(homedir());
    expect(seams.readFile(import.meta.path)).toContain("firestore resolveSeams real defaults");
    expect(() => seams.readFile(`${import.meta.path}.missing`)).toThrow();
  });

  test("sleep resolves, and rejects with the signal's reason when aborted before or during the wait", async () => {
    const started = Date.now();
    await seams.sleep(5);
    expect(Date.now() - started).toBeGreaterThanOrEqual(4);
    const finished = new AbortController();
    await seams.sleep(0, finished.signal);
    finished.abort(new Error("after the wait"));
    await seams.sleep(1);
    const reason = new Error("stop");
    await expect(seams.sleep(60_000, AbortSignal.abort(reason))).rejects.toBe(reason);
    const controller = new AbortController();
    const pending = seams.sleep(60_000, controller.signal);
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  test("timeoutSignal hands back a live signal that aborts with a TimeoutError DOMException", async () => {
    const signal = seams.timeoutSignal(60_000);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    const short = seams.timeoutSignal(1);
    await new Promise((resolve) => short.addEventListener("abort", resolve, { once: true }));
    expect(short.reason).toBeInstanceOf(DOMException);
    expect((short.reason as DOMException).name).toBe("TimeoutError");
  });

  test("createTransport builds the SDK's text transport without opening a socket", () => {
    const transport = seams.createTransport(LANE_OPTIONS, "emulator");
    expect(typeof transport.request).toBe("function");
    transport.close();
  });
});

describe("firestore resolveSeams overrides", () => {
  test("a partial record replaces only the members it names", () => {
    const fake = fakeSeams({
      env: { FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" },
      now: 42,
      platform: "win32",
      home: "C:\\Users\\ana",
    });
    const seams = resolveSeams(fake.env, {
      createTransport: fake.createTransport,
      now: fake.now,
      homeDir: fake.homeDir,
      platform: fake.platform,
      timeoutSignal: fake.timeoutSignal,
    });
    expect(seams.now()).toBe(42);
    expect(seams.env.get("FIRESTORE_EMULATOR_HOST")).toBe("127.0.0.1:8080");
    expect(seams.platform).toBe("win32");
    expect(seams.homeDir()).toBe("C:\\Users\\ana");
    seams.timeoutSignal(5);
    expect(fake.deadlines.map((deadline) => deadline.ms)).toEqual([5]);
    seams.createTransport(LANE_OPTIONS, "api");
    expect(fake.lanes.map((lane) => lane.lane)).toEqual(["api"]);
    expect(seams.readFile(import.meta.path)).toContain("a partial record replaces only the members it names");
  });

  test("sleep and readFile are replaced too", async () => {
    const fake = fakeSeams({ files: { "/x": "fake text" } });
    const seams = resolveSeams(fake.env, { sleep: fake.sleep, readFile: fake.readFile });
    await seams.sleep(7);
    expect(fake.sleeps).toEqual([7]);
    expect(seams.readFile("/x")).toBe("fake text");
    expect(fake.fileReads).toEqual(["/x"]);
  });
});

describe("firestore fake seams", () => {
  test("the fake sleep records its wait and rejects with the reason of a signal already aborted", async () => {
    const fake = fakeSeams();
    const reason = new Error("stop");
    await expect(fake.sleep(3, AbortSignal.abort(reason))).rejects.toBe(reason);
    await fake.sleep(4, new AbortController().signal);
    expect(fake.sleeps).toEqual([3, 4]);
  });
});
