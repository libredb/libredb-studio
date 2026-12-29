import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFile, spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildSync } from "esbuild";
import {
  ADOPTION_LOCK,
  ADOPTION_MARKER,
  adoptionFailure,
  adoptPreviousData,
  backendDataDirectory,
  type DataPlace,
  prepareDataDirectory,
} from "../../src/host/data-directory";

const run = promisify(execFile);
const ID = "libredb.libredb-studio";
const CERTIFICATE = join("opcua-pki", "own", "certs", "client_certificate.pem");
const KEY = join("opcua-pki", "own", "private", "private_key.pem");

let root: string;
let extensions: string;
let globalStorage: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "libredb-data-directory-"));
  extensions = join(root, "extensions");
  globalStorage = join(root, "user-data", "User", "globalStorage", ID);
  mkdirSync(extensions, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** An installed folder of the extension at `name`, with `files` under its data directory when given. */
function installed(name: string, files?: Record<string, string>): string {
  const folder = join(extensions, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "package.json"), "{}");
  for (const [file, text] of Object.entries(files ?? {})) {
    mkdirSync(join(folder, "data", file, ".."), { recursive: true });
    writeFileSync(join(folder, "data", file), text);
  }
  return folder;
}

/** The running version's place: its own folder installed beside the others. */
function place(version = "0.6.0", folderName = `${ID}-${version}`): DataPlace {
  return { extensionPath: installed(folderName), extensionId: ID, version, globalStoragePath: globalStorage };
}

const data = () => backendDataDirectory(globalStorage);
const marker = () => JSON.parse(readFileSync(join(globalStorage, ADOPTION_MARKER), "utf8"));

describe("backendDataDirectory", () => {
  it("is data under the extension's global storage", () => {
    assert.equal(backendDataDirectory(join("g", "s")), join("g", "s", "data"));
  });
});

describe("adoptPreviousData", () => {
  it("adopts nothing when no earlier version's folder is there, and records that it ran", () => {
    const outcome = adoptPreviousData(place());
    assert.deepEqual(outcome, { kind: "nothing" });
    assert.equal(existsSync(data()), false);
    assert.deepEqual(marker(), { outcome: "nothing", from: null });
  });

  it("copies the previous version's data, never moving it, and records where it came from", () => {
    const old = installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1", [KEY]: "key 0.4.1" });
    const outcome = adoptPreviousData(place());
    assert.deepEqual(outcome, { kind: "adopted", from: join(old, "data") });
    assert.equal(readFileSync(join(data(), CERTIFICATE), "utf8"), "certificate 0.4.1");
    assert.equal(readFileSync(join(data(), KEY), "utf8"), "key 0.4.1");
    assert.equal(readFileSync(join(old, "data", CERTIFICATE), "utf8"), "certificate 0.4.1");
    assert.deepEqual(marker(), { outcome: "adopted", from: join(old, "data") });
    assert.deepEqual(readdirSync(globalStorage).sort(), ["data", ADOPTION_MARKER]);
  });

  it("takes, among several, the highest version below the running one that holds data", () => {
    installed(`${ID}-0.3.0`, { [CERTIFICATE]: "certificate 0.3.0" });
    installed(`${ID}-0.4.0`, { [CERTIFICATE]: "certificate 0.4.0" });
    // Held no data: never used OPC UA, so 0.4.0's is the newest state.
    installed(`${ID}-0.4.1`);
    // Newer than the running version: a downgrade never adopts from it.
    installed(`${ID}-0.7.0`, { [CERTIFICATE]: "certificate 0.7.0" });
    // A version compared as numbers, not text: 0.10.0 is above 0.6.0.
    installed(`${ID}-0.10.0`, { [CERTIFICATE]: "certificate 0.10.0" });
    // Another extension, and a name that is no installed version.
    installed("other.libredb-studio-0.5.0", { [CERTIFICATE]: "other" });
    installed(`${ID}-latest`, { [CERTIFICATE]: "latest" });
    const outcome = adoptPreviousData(place());
    assert.deepEqual(outcome, { kind: "adopted", from: join(extensions, `${ID}-0.4.0`, "data") });
    assert.equal(readFileSync(join(data(), CERTIFICATE), "utf8"), "certificate 0.4.0");
  });

  it("reads a folder with a platform target after its version, and a running folder that carries one", () => {
    installed(`${ID}-0.5.2-linux-x64`, { [CERTIFICATE]: "certificate 0.5.2" });
    const outcome = adoptPreviousData(place("0.6.0", `${ID}-0.6.0-linux-x64`));
    assert.deepEqual(outcome, { kind: "adopted", from: join(extensions, `${ID}-0.5.2-linux-x64`, "data") });
  });

  it("refuses to guess between two folders of the same version that both hold data", () => {
    installed(`${ID}-0.5.0-linux-x64`, { [CERTIFICATE]: "a" });
    installed(`${ID}-0.5.0-linux-arm64`, { [CERTIFICATE]: "b" });
    assert.throws(() => adoptPreviousData(place()), {
      message: `LibreDB found two folders of version 0.5.0 holding data, ${join(extensions, `${ID}-0.5.0-linux-arm64`)} and ${join(extensions, `${ID}-0.5.0-linux-x64`)}, and cannot tell which to copy to ${data()}; copy the files of the right one's data folder into ${data()} yourself, then restart the backend.`,
    });
    assert.equal(existsSync(join(globalStorage, ADOPTION_MARKER)), false);
    // Doing what the sentence says ends it: a data directory that holds something is kept, whatever folders are there.
    mkdirSync(data(), { recursive: true });
    writeFileSync(join(data(), "copied-by-hand"), "");
    assert.deepEqual(adoptPreviousData(place()), { kind: "kept" });
    assert.deepEqual(marker(), { outcome: "kept", from: null });
  });

  it("copies nothing into a data directory that already holds something, and records that it ran", () => {
    installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1", [KEY]: "key 0.4.1" });
    mkdirSync(join(data(), "opcua-pki", "own", "certs"), { recursive: true });
    writeFileSync(join(data(), CERTIFICATE), "certificate now");
    const outcome = adoptPreviousData(place());
    assert.deepEqual(outcome, { kind: "kept" });
    assert.equal(readFileSync(join(data(), CERTIFICATE), "utf8"), "certificate now");
    // A key of one identity beside a certificate of another would break every secured channel.
    assert.equal(existsSync(join(data(), KEY)), false);
    assert.deepEqual(marker(), { outcome: "kept", from: null });
  });

  it("adopts into an empty data directory, which holds nothing to keep", () => {
    installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    mkdirSync(data(), { recursive: true });
    assert.equal(adoptPreviousData(place()).kind, "adopted");
    assert.equal(readFileSync(join(data(), CERTIFICATE), "utf8"), "certificate 0.4.1");
  });

  it("refuses a running version that is not x.y.z, which no comparison can place", () => {
    assert.throws(() => adoptPreviousData(place("0.6.0-dev")), {
      message: "The extension's version 0.6.0-dev is not x.y.z.",
    });
  });

  it("reads nothing once adoption ran", () => {
    mkdirSync(globalStorage, { recursive: true });
    writeFileSync(join(globalStorage, ADOPTION_MARKER), JSON.stringify({ outcome: "nothing", from: null }));
    installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    assert.deepEqual(adoptPreviousData(place()), { kind: "ran-before" });
    assert.equal(existsSync(data()), false);
  });

  it("raises a global storage it cannot make, naming the data directory, and records nothing", () => {
    const old = installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    // A regular file where the global storage's parent should be: no directory can be made under it, on every platform.
    writeFileSync(join(root, "blocked"), "");
    const blocked = { ...place(), globalStoragePath: join(root, "blocked", "storage") };
    assert.throws(
      () => adoptPreviousData(blocked),
      (error: Error) => {
        assert.ok(
          error.message.startsWith(
            `LibreDB could not prepare the backend's data directory ${join(root, "blocked", "storage", "data")}: `,
          ),
          error.message,
        );
        return true;
      },
    );
    assert.equal(readFileSync(join(old, "data", CERTIFICATE), "utf8"), "certificate 0.4.1");
  });

  it("refuses a lock left by a start that no longer runs, naming the lock file, and copies nothing", () => {
    installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    const ended = spawnSync(process.execPath, ["-e", ""]);
    mkdirSync(globalStorage, { recursive: true });
    writeFileSync(join(globalStorage, ADOPTION_LOCK), String(ended.pid));
    assert.throws(() => adoptPreviousData(place()), {
      message: `LibreDB found ${join(globalStorage, ADOPTION_LOCK)} left by process ${ended.pid}, which no longer runs: a start stopped while it copied the previous version's data to ${data()}. Delete that file, then restart the backend.`,
    });
    assert.deepEqual(readdirSync(globalStorage), [ADOPTION_LOCK]);
  });

  it("waits a bounded time for a live start's lock, then fails naming the lock file", () => {
    installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    mkdirSync(globalStorage, { recursive: true });
    // This process runs, so its lock is a live start's.
    writeFileSync(join(globalStorage, ADOPTION_LOCK), String(process.pid));
    const started = Date.now();
    assert.throws(() => adoptPreviousData(place(), { waitMs: 200 }), {
      message: `LibreDB waited 0.2 s for process ${process.pid} to copy the previous version's data, and ${join(globalStorage, ADOPTION_LOCK)} is still held; restart the backend once that start is done, or delete that file if no VS Code window is starting LibreDB.`,
    });
    assert.ok(Date.now() - started >= 200);
    assert.equal(existsSync(data()), false);
  });

  it("ends its wait as soon as the start holding the lock has recorded adoption", () => {
    mkdirSync(globalStorage, { recursive: true });
    writeFileSync(join(globalStorage, ADOPTION_LOCK), String(process.pid));
    // Another process records adoption 100 ms from now, while this one waits on the lock.
    const writer = `setTimeout(() => require("node:fs").writeFileSync(process.argv[1], '{"outcome":"adopted","from":null}'), 100);`;
    spawn(process.execPath, ["-e", writer, join(globalStorage, ADOPTION_MARKER)], { stdio: "ignore" });
    const started = Date.now();
    assert.deepEqual(adoptPreviousData(place(), { waitMs: 10_000 }), { kind: "ran-before" });
    assert.ok(Date.now() - started < 5_000);
  });

  it("adopts exactly once and completely when two starts race, over 20 rounds of two processes", async function () {
    this.timeout(120_000);
    // The module bundled once, so each child loads it with plain Node, outside this test's root.
    const bundleDir = mkdtempSync(join(tmpdir(), "libredb-data-directory-bundle-"));
    const bundle = join(bundleDir, "data-directory.cjs");
    buildSync({
      entryPoints: [join(__dirname, "..", "..", "src", "host", "data-directory.ts")],
      bundle: true,
      platform: "node",
      format: "cjs",
      outfile: bundle,
      logLevel: "silent",
    });
    // Each child spins until a shared start time, so both reach the lock within a millisecond or two of each other.
    const child = [
      "const m = require(process.argv[1]);",
      "const place = JSON.parse(process.argv[2]);",
      "while (Date.now() < Number(process.argv[3])) {}",
      "try { console.log(JSON.stringify(m.adoptPreviousData(place))); }",
      "catch (e) { console.log(JSON.stringify({ error: e.message })); }",
    ].join("\n");
    const files: Record<string, string> = {};
    for (let n = 0; n < 10; n += 1) files[join("opcua-pki", "own", "certs", `file-${n}.pem`)] = `content ${n}`;
    try {
      for (let round = 0; round < 20; round += 1) {
        rmSync(root, { recursive: true, force: true });
        mkdirSync(extensions, { recursive: true });
        const old = installed(`${ID}-0.4.1`, files);
        const running = JSON.stringify(place());
        const startAt = String(Date.now() + 300);
        // A memory bound and a timeout each, so a runaway child fails the round instead of growing.
        // oxlint-disable-next-line no-await-in-loop -- the rounds run one after another, each on a fresh folder.
        const outputs = await Promise.all(
          [0, 1].map(() =>
            run(process.execPath, ["--max-old-space-size=256", "-e", child, bundle, running, startAt], {
              timeout: 20_000,
            }),
          ),
        );
        const outcomes = outputs.map(({ stdout }) => JSON.parse(stdout) as { kind?: string; error?: string });
        const label = `round ${round}: ${JSON.stringify(outcomes)}`;
        assert.deepEqual(outcomes.map((each) => each.kind ?? each.error).sort(), ["adopted", "ran-before"], label);
        assert.deepEqual(marker(), { outcome: "adopted", from: join(old, "data") }, label);
        for (const [file, text] of Object.entries(files)) {
          assert.equal(readFileSync(join(data(), file), "utf8"), text, label);
        }
        // Neither the lock nor any staging folder is left.
        assert.deepEqual(readdirSync(globalStorage).sort(), ["data", ADOPTION_MARKER], label);
      }
    } finally {
      rmSync(bundleDir, { recursive: true, force: true });
    }
  });

  it("removes a part copied before the copy failed", function () {
    // POSIX only: a file the process cannot read stops the copy midway; Windows has no such mode, and root reads all.
    if (process.platform === "win32" || process.getuid?.() === 0) this.skip();
    const old = installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1", [KEY]: "key 0.4.1" });
    chmodSync(join(old, "data", KEY), 0o000);
    try {
      assert.throws(() => adoptPreviousData(place()), /LibreDB could not copy the previous version's data/);
    } finally {
      chmodSync(join(old, "data", KEY), 0o600);
    }
    assert.deepEqual(readdirSync(globalStorage), []);
  });

  it("keeps the private key's and its folder's modes", function () {
    if (process.platform === "win32") this.skip();
    const old = installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate", [KEY]: "key" });
    chmodSync(join(old, "data", KEY), 0o600);
    chmodSync(join(old, "data", "opcua-pki", "own", "private"), 0o700);
    adoptPreviousData(place());
    assert.equal(statSync(join(data(), KEY)).mode & 0o777, 0o600);
    assert.equal(statSync(join(data(), "opcua-pki", "own", "private")).mode & 0o777, 0o700);
  });
});

describe("adoptionFailure", () => {
  it("names both folders, the reason and what to do", () => {
    assert.equal(
      adoptionFailure("/old/data", "/new/data", "EACCES: permission denied"),
      "LibreDB could not copy the previous version's data from /old/data to /new/data: EACCES: permission denied; copy that folder there yourself, then restart the backend.",
    );
  });
});

describe("prepareDataDirectory", () => {
  const recorder = () => {
    const lines: string[] = [];
    return { lines, log: { info: (line: string) => lines.push(line) } };
  };

  it("answers the data directory, made, and logs an adoption", () => {
    const old = installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    const { lines, log } = recorder();
    assert.equal(prepareDataDirectory(place(), log), data());
    assert.deepEqual(lines, [
      `Copied the previous version's data from ${join(old, "data")} to ${data()}, so the provider packages' state, such as a client certificate a server trusts, is kept.`,
    ]);
  });

  it("logs a data directory kept as it was", () => {
    installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    mkdirSync(data(), { recursive: true });
    writeFileSync(join(data(), "anything"), "");
    const { lines, log } = recorder();
    prepareDataDirectory(place(), log);
    assert.deepEqual(lines, [`Copied no earlier version's data: ${data()} already holds the backend's data.`]);
  });

  it("makes the data directory and logs nothing when there is nothing to adopt, or adoption ran", () => {
    const { lines, log } = recorder();
    prepareDataDirectory(place(), log);
    assert.equal(statSync(data()).isDirectory(), true);
    prepareDataDirectory(place(), log);
    assert.deepEqual(lines, []);
  });
});
