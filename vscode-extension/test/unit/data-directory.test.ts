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
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ADOPTION_MARKER,
  adoptionFailure,
  adoptPreviousData,
  backendDataDirectory,
  type DataPlace,
  prepareDataDirectory,
} from "../../src/host/data-directory";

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
      message: `LibreDB found two folders of version 0.5.0 holding data, ${join(extensions, `${ID}-0.5.0-linux-arm64`)} and ${join(extensions, `${ID}-0.5.0-linux-x64`)}, and cannot tell which to copy to ${data()}; copy the right one's data folder there yourself, then restart the backend.`,
    });
    assert.equal(existsSync(join(globalStorage, ADOPTION_MARKER)), false);
  });

  it("copies nothing into a data directory that already holds something, and records that it ran", () => {
    const old = installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1", [KEY]: "key 0.4.1" });
    mkdirSync(join(data(), "opcua-pki", "own", "certs"), { recursive: true });
    writeFileSync(join(data(), CERTIFICATE), "certificate now");
    const outcome = adoptPreviousData(place());
    assert.deepEqual(outcome, { kind: "kept", from: join(old, "data") });
    assert.equal(readFileSync(join(data(), CERTIFICATE), "utf8"), "certificate now");
    // A key of one identity beside a certificate of another would break every secured channel.
    assert.equal(existsSync(join(data(), KEY)), false);
    assert.deepEqual(marker(), { outcome: "kept", from: join(old, "data") });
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

  it("raises a failed copy naming both folders, leaves no part of it and records nothing, so the next start tries again", () => {
    const old = installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    // A regular file where the global storage's parent should be: no directory can be made under it, on every platform.
    writeFileSync(join(root, "blocked"), "");
    const blocked = { ...place(), globalStoragePath: join(root, "blocked", "storage") };
    assert.throws(
      () => adoptPreviousData(blocked),
      (error: Error) => {
        assert.ok(
          error.message.startsWith(
            `LibreDB could not copy the previous version's data from ${join(old, "data")} to ${join(root, "blocked", "storage", "data")}: `,
          ),
          error.message,
        );
        assert.ok(error.message.endsWith("; copy that folder there yourself, then restart the backend."));
        return true;
      },
    );
    assert.equal(readFileSync(join(old, "data", CERTIFICATE), "utf8"), "certificate 0.4.1");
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
    const old = installed(`${ID}-0.4.1`, { [CERTIFICATE]: "certificate 0.4.1" });
    mkdirSync(data(), { recursive: true });
    writeFileSync(join(data(), "anything"), "");
    const { lines, log } = recorder();
    prepareDataDirectory(place(), log);
    assert.deepEqual(lines, [`Copied nothing from ${join(old, "data")}: ${data()} already holds the backend's data.`]);
  });

  it("makes the data directory and logs nothing when there is nothing to adopt, or adoption ran", () => {
    const { lines, log } = recorder();
    prepareDataDirectory(place(), log);
    assert.equal(statSync(data()).isDirectory(), true);
    prepareDataDirectory(place(), log);
    assert.deepEqual(lines, []);
  });
});
