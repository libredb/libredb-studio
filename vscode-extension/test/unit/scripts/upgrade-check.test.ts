import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  admissionFailures,
  candidatePackArgs,
  candidateVerdicts,
  candidateVersion,
  controlVerdicts,
  globalStorageDataDirectory,
  ignoredEntries,
  inheritedVariableVerdicts,
  lastTrailLine,
  listing,
  marketplaceVsixUrl,
  newestRelease,
  nextReleaseVersion,
  PHASE_TIMEOUT_MS,
  phaseArgs,
  phaseOutcome,
  profileArgs,
  profileSettings,
  readyProviders,
  refuseUnlessPublished,
  screenshotNote,
  startToReadyMs,
  stateIdentityVerdict,
  stubManifest,
  unchangedFilesVerdict,
  upgradeFromRefusal,
} from "../../../scripts/upgrade-check.mjs";
import { STATE_DIRECTORY_IDENTITY } from "../../upgrade/seeds.mjs";
import upgradeFrom from "../../upgrade-from.json";

const READY =
  "The LibreDB backend is ready: Node 22.22.1, Electron 39.8.0, modules 140, linux/x64; enabled providers: alpha, beta, gamma.";
const STARTING =
  "Starting the LibreDB backend (generation 1) from /opt/code/code; ELECTRON_RUN_AS_NODE in the host: unset.";
const BAD_PORT = "The connection Bad port has a port that is not a whole number from 1 to 65535.";
const CONNECT_REFUSED = "connect ECONNREFUSED 127.0.0.1:9";

/** A candidate phase's record on which every check passes. */
function passingRecord() {
  return {
    phase: "candidate",
    log: [
      { at: 1000, line: "LibreDB activated." },
      { at: 1200, line: STARTING },
      { at: 2400, line: READY },
      { at: 2500, line: `Ignoring the libredb.connections entry bad-port: ${BAD_PORT}` },
    ],
    walks: [{ type: "gamma", name: "Gamma", enginePick: ["gamma", "alpha", "beta"], dialogs: [] }],
    root: [
      { id: "c/one", connectionId: "one", label: "One", contextValue: "libredb;node=connection" },
      { id: "i/1", connectionId: "bad-port", label: "Bad port", contextValue: "libredb;node=invalid" },
      { id: "c/moved", connectionId: "moved", label: "Moved", contextValue: "libredb;node=connection" },
    ],
    opens: [
      { connectionId: "one", boxes: 0, children: [{ kind: "container", label: "main" }] },
      {
        connectionId: "moved",
        boxes: 0,
        children: [{ kind: "error", label: CONNECT_REFUSED, message: CONNECT_REFUSED }],
      },
    ],
    selectRows: { rows: 25, hasMore: true },
    boundDocuments: ["untitled:Untitled-1"],
    commands: ["libredb.addConnection", "libredb.refresh"],
    backendChildren: 1,
    headers: { "search-key": ["ApiKey a2V5"] },
  };
}

const expectations = {
  entries: [
    { id: "one", name: "One" },
    { id: "bad-port", name: "Bad port" },
    { id: "moved", name: "Moved" },
  ],
  invalid: { "bad-port": BAD_PORT },
  rowLimit: 25,
  commands: ["libredb.addConnection", "libredb.refresh"],
  headers: { "search-key": ["ApiKey a2V5"] },
  startBudgetMs: 5000,
  pickerEngines: undefined as readonly string[] | undefined,
  publishedEngines: ["alpha", "gamma"] as readonly string[],
  declaredFieldEntries: ["moved"] as readonly string[],
};

/** The checks that failed, by name. */
const failed = (verdicts: { check: string; pass: boolean }[]) =>
  verdicts.filter((verdict) => !verdict.pass).map((verdict) => verdict.check);

describe("upgrade-check", () => {
  describe("the version the candidate is packed at", () => {
    it("is the next even minor above the published release, since an odd minor is a pre-release", () => {
      assert.equal(nextReleaseVersion("0.4.1"), "0.6.0");
      assert.equal(nextReleaseVersion("0.6.0"), "0.8.0");
      assert.equal(nextReleaseVersion("0.5.2"), "0.6.0");
      assert.equal(nextReleaseVersion("1.10.3"), "1.12.0");
    });

    it("refuses a version that is not major.minor.patch", () => {
      assert.throws(() => nextReleaseVersion("0.4"), /The version "0.4" is not major.minor.patch./);
    });

    it("is the manifest's own once a version step put it above the published one, else the next release", () => {
      assert.equal(candidateVersion("0.6.0", "0.4.1"), "0.6.0");
      assert.equal(candidateVersion("0.4.10", "0.4.9"), "0.4.10");
      assert.equal(candidateVersion("0.4.1", "0.4.1"), "0.6.0");
      assert.equal(candidateVersion("0.4.0", "0.4.1"), "0.6.0");
    });

    it("packs with vsce at that version without touching package.json or git, into the scratch path", () => {
      assert.deepEqual(candidatePackArgs("0.6.0", "/scratch/libredb-studio-0.6.0.vsix"), [
        "package",
        "0.6.0",
        "--no-update-package-json",
        "--no-git-tag-version",
        "--no-dependencies",
        "--out",
        "/scratch/libredb-studio-0.6.0.vsix",
      ]);
      assert.deepEqual(candidatePackArgs("0.7.0", "/s/x.vsix").at(-1), "--pre-release");
    });
  });

  describe("the profile every VS Code start uses", () => {
    it("names the scratch user data and extensions directories and the basic password store", () => {
      assert.deepEqual(profileArgs({ userData: "/s/user-data", extensions: "/s/extensions" }), [
        "--user-data-dir=/s/user-data",
        "--extensions-dir=/s/extensions",
        "--password-store=basic",
      ]);
    });

    it("writes the person's settings, never asks before closing the window, and keeps no hot exit backup", () => {
      const connections = [{ id: "one", name: "One" }];
      assert.deepEqual(profileSettings(connections), {
        "libredb.query.rowLimit": 25,
        "libredb.connections": connections,
        "window.confirmBeforeClose": "never",
        "files.hotExit": "off",
      });
    });
  });

  describe("a phase's start", () => {
    const dirs = { userData: "/s/user-data", extensions: "/s/extensions" };

    it("carries no --extensionTestsPath, since VS Code keeps all storage in memory for a start that does", () => {
      const args = phaseArgs(dirs, "/s/stub", "/s/report/seed-logs");
      assert.deepEqual(
        args.filter((arg) => arg.startsWith("--extensionTestsPath")),
        [],
      );
      assert.ok(args.includes("--extensionDevelopmentPath=/s/stub"));
      for (const arg of profileArgs(dirs)) assert.ok(args.includes(arg), `${arg} is missing`);
    });

    it("writes VS Code's own logs at trace level under the report directory, which the workflow uploads", () => {
      const args = phaseArgs(dirs, "/s/stub", "/s/report/seed-logs");
      assert.deepEqual(
        args.filter((arg) => arg.startsWith("--log")),
        ["--logsPath=/s/report/seed-logs", "--log=trace"],
      );
    });

    it("loads a stub that activates at the extension host's start and runs its main, under an id of its own", () => {
      const manifest = stubManifest("^1.123.0");
      assert.deepEqual(manifest.activationEvents, ["*"]);
      assert.equal(manifest.main, "./extension.js");
      assert.notEqual(`${manifest.publisher}.${manifest.name}`, "libredb.libredb-studio");
    });

    it("declares the VS Code range it is given, since VS Code refuses to load a stub whose engines.vscode is *", () => {
      assert.deepEqual(stubManifest("^1.123.0").engines, { vscode: "^1.123.0" });
      for (const range of ["*", "", " ", undefined]) {
        assert.throws(() => stubManifest(range), /engines\.vscode/);
      }
    });
  });

  describe("a phase's end", () => {
    const file = "/s/report/seed.json";
    const record = { phase: "seed", walks: [], opens: [] };

    it("answers the record when VS Code quit with code 0 and the driver recorded no error", () => {
      assert.equal(phaseOutcome("seed", file, { code: 0, signal: null, timedOut: false }, record), record);
    });

    const trailFile = "/s/report/seed.trail.log";
    const timedOut = (
      lastLine: string | undefined,
      screenshot = "the screen at the timeout: /s/report/seed-timeout.png",
    ) => ({
      code: null,
      signal: "SIGKILL",
      timedOut: true,
      atTimeout: { trailFile, lastLine, screenshot },
    });

    it("names the phase, the timeout, the trail's last line and the screen when VS Code did not quit in time", () => {
      const line = "2026-12-09T10:09:01.000Z stub workbench.action.quit: issued";
      assert.throws(() => phaseOutcome("seed", file, timedOut(line), record), {
        message: `The seed phase did not end within ${PHASE_TIMEOUT_MS} ms, so VS Code was stopped; its trail's last line: "${line}" (${trailFile}); the screen at the timeout: /s/report/seed-timeout.png; its record: ${file}.`,
      });
      assert.throws(() => phaseOutcome("control", file, timedOut(line), undefined), {
        message: `The control phase did not end within ${PHASE_TIMEOUT_MS} ms, so VS Code was stopped; its trail's last line: "${line}" (${trailFile}); the screen at the timeout: /s/report/seed-timeout.png; it wrote no record at ${file}.`,
      });
    });

    it("says so when the trail is empty or missing at the timeout, since then the stub never wrote a step", () => {
      assert.throws(() => phaseOutcome("seed", file, timedOut(""), undefined), {
        message: `The seed phase did not end within ${PHASE_TIMEOUT_MS} ms, so VS Code was stopped; its trail ${trailFile} is empty; the screen at the timeout: /s/report/seed-timeout.png; it wrote no record at ${file}.`,
      });
      assert.throws(() => phaseOutcome("seed", file, timedOut(undefined), undefined), {
        message: `The seed phase did not end within ${PHASE_TIMEOUT_MS} ms, so VS Code was stopped; it wrote no trail at ${trailFile}, so the stub never activated; the screen at the timeout: /s/report/seed-timeout.png; it wrote no record at ${file}.`,
      });
    });

    it("reads the trail's last written line, empty for a trail with none, and undefined for no trail", () => {
      assert.equal(lastTrailLine("t1 stub activated\nt2 driver walk mysql starts\n"), "t2 driver walk mysql starts");
      assert.equal(lastTrailLine("\n"), "");
      assert.equal(lastTrailLine(""), "");
      assert.equal(lastTrailLine(undefined), undefined);
    });

    it("names why no screenshot was taken at the timeout, and where one was", () => {
      const png = "/s/report/seed-timeout.png";
      const missing = Object.assign(new Error("spawnSync import ENOENT"), { code: "ENOENT" });
      assert.equal(
        screenshotNote({ error: missing, status: null, stderr: "" }, png),
        "no screenshot: ImageMagick's import is not on PATH",
      );
      assert.equal(
        screenshotNote({ error: new Error("spawnSync import ETIMEDOUT"), status: null, stderr: "" }, png),
        "no screenshot: import failed: spawnSync import ETIMEDOUT",
      );
      assert.equal(
        screenshotNote({ status: 1, stderr: "import: unable to open X server `'.\nmore" }, png),
        "no screenshot: import exited with 1: import: unable to open X server `'.",
      );
      assert.equal(screenshotNote({ status: 0, stderr: "" }, png), `the screen at the timeout: ${png}`);
    });

    it("names the phase when it wrote no record, so the driver never ran", () => {
      assert.throws(() => phaseOutcome("candidate", file, { code: 0, signal: null, timedOut: false }, undefined), {
        message: `The candidate phase ended with exit code 0 and wrote no record at ${file}: the driver did not run.`,
      });
    });

    it("names the phase and the driver's error", () => {
      assert.throws(
        () =>
          phaseOutcome(
            "control",
            file,
            { code: 0, signal: null, timedOut: false },
            { ...record, error: "Error: Waited 60000 ms for the tree's children\n    at until (driver.js:1:1)" },
          ),
        {
          message: `The control phase's driver failed: Error: Waited 60000 ms for the tree's children; its record: ${file}.`,
        },
      );
    });

    it("names the phase and the steps the stub could not take before the quit", () => {
      assert.throws(
        () =>
          phaseOutcome(
            "candidate",
            file,
            { code: 0, signal: null, timedOut: false },
            {
              ...record,
              beforeQuitFailures: ["1 editor still open after workbench.action.revertAndCloseActiveEditor"],
            },
          ),
        {
          message: `The candidate phase's stub could not prepare the quit: 1 editor still open after workbench.action.revertAndCloseActiveEditor; its record: ${file}.`,
        },
      );
    });

    it("names the phase and how VS Code exited when it did not quit cleanly, since its storage may be unwritten", () => {
      assert.throws(() => phaseOutcome("seed", file, { code: 1, signal: null, timedOut: false }, record), {
        message: `The seed phase's VS Code exited with code 1 instead of quitting cleanly, so the profile's storage may be unwritten; its record: ${file}.`,
      });
      assert.throws(() => phaseOutcome("seed", file, { code: null, signal: "SIGSEGV", timedOut: false }, record), {
        message: `The seed phase's VS Code exited with signal SIGSEGV instead of quitting cleanly, so the profile's storage may be unwritten; its record: ${file}.`,
      });
    });
  });

  describe("the published VSIX", () => {
    const bytes = new TextEncoder().encode("a published package");
    const named = { ...upgradeFrom, sha256: createHash("sha256").update(bytes).digest("hex") };

    it("names a released version, its SHA-256 and where it came from", () => {
      assert.match(upgradeFrom.version, /^\d+\.\d+\.\d+$/);
      assert.match(upgradeFrom.sha256, /^[0-9a-f]{64}$/);
      assert.ok(upgradeFrom.source.length > 0);
    });

    it("is downloaded from the Marketplace's package URL of that version", () => {
      assert.equal(
        marketplaceVsixUrl("libredb.libredb-studio", "0.4.1"),
        "https://marketplace.visualstudio.com/_apis/public/gallery/publishers/libredb/vsextensions/libredb-studio/0.4.1/vspackage",
      );
    });

    it("passes a file whose SHA-256 is the one upgrade-from.json names", () => {
      assert.equal(refuseUnlessPublished(bytes, named, "the Marketplace"), bytes);
    });

    it("refuses any other file by its SHA-256", () => {
      const other = new TextEncoder().encode("another package");
      const actual = createHash("sha256").update(other).digest("hex");
      assert.throws(
        () => refuseUnlessPublished(other, named, "the Marketplace"),
        new Error(
          `The VSIX from the Marketplace has SHA-256 ${actual}, not ${named.sha256}, which test/upgrade-from.json names for ${named.version}; it is refused.`,
        ),
      );
    });
  });

  describe("the Marketplace's newest release", () => {
    const property = (key: string, value: string) => ({ key, value });
    const answer = (versions: unknown[]) => ({ results: [{ extensions: [{ versions }] }] });

    it("is the highest version not marked pre-release", () => {
      const versions = [
        { version: "0.5.0", properties: [property("Microsoft.VisualStudio.Code.PreRelease", "true")] },
        { version: "0.4.1", properties: [property("Microsoft.VisualStudio.Code.Engine", "^1.123.0")] },
        { version: "0.10.0", properties: [] },
        { version: "0.1.1", properties: [property("Microsoft.VisualStudio.Code.PreRelease", "true")] },
      ];
      assert.equal(newestRelease(answer(versions)), "0.10.0");
    });

    it("refuses an answer that lists no release", () => {
      assert.throws(
        () => newestRelease(answer([])),
        /The Marketplace lists no release of the extension; its answer was /,
      );
      assert.throws(() => newestRelease({ results: [] }), /The Marketplace lists no release of the extension/);
    });

    it("must be the version upgrade-from.json names, so a forgotten move fails the daily run", () => {
      assert.equal(upgradeFromRefusal({ version: "0.4.1" }, "0.4.1"), undefined);
      assert.equal(
        upgradeFromRefusal({ version: "0.4.1" }, "0.6.0"),
        "The Marketplace's newest release is 0.6.0, and test/upgrade-from.json names 0.4.1: move it to 0.6.0 and that VSIX's SHA-256.",
      );
    });
  });

  describe("the log checks", () => {
    const lines = passingRecord().log.map((entry) => entry.line);

    it("read the providers the last ready line names", () => {
      assert.deepEqual(readyProviders(lines), ["alpha", "beta", "gamma"]);
      assert.equal(readyProviders(["LibreDB activated."]), undefined);
    });

    it("measure the interval from the first start to the ready line after it", () => {
      assert.equal(startToReadyMs(passingRecord().log), 1200);
      assert.equal(startToReadyMs([{ at: 1, line: STARTING }]), undefined);
    });

    it("read each ignored entry's id and reason", () => {
      assert.deepEqual(ignoredEntries(lines), { "bad-port": BAD_PORT });
    });

    it("find the child's admission failure among the lines it wrote to stderr", () => {
      assert.deepEqual(admissionFailures(lines), []);
      const failure = "The LibreDB backend could not admit its bundled provider packages: the lock does not match";
      assert.deepEqual(admissionFailures([...lines, failure]), [failure]);
    });
  });

  describe("the candidate's verdicts", () => {
    it("pass a record on which every stored item reads as 0.4.1 left it", () => {
      const verdicts = candidateVerdicts(passingRecord(), expectations);
      assert.deepEqual(failed(verdicts), [], JSON.stringify(verdicts, null, 2));
    });

    it("fail every entry lists when a seeded entry is missing or renamed", () => {
      const record = passingRecord();
      record.root = [{ id: "c/one", connectionId: "one", label: "One (2)", contextValue: "libredb;node=connection" }];
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), ["every entry lists"]);
    });

    it("fail the ignored entries when one more entry is ignored than the hand-written invalid ones", () => {
      const record = passingRecord();
      record.log.push({
        at: 2600,
        line: "Ignoring the libredb.connections entry one: The connection One has no type.",
      });
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), [
        "only the hand-written invalid entries are ignored",
      ]);
    });

    it("fail the secrets when an open asked for one, and the headers when the listener saw another", () => {
      const record = passingRecord();
      record.opens[0].boxes = 1;
      record.headers = { "search-key": ["Basic dXNlcjo="] };
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), [
        "every secret is read, not asked",
        "the listeners see the headers 0.4.1 sent",
      ]);
    });

    it("fail the seeded table's open on a page that is not the seeded row limit with more to load", () => {
      const record = passingRecord();
      record.selectRows = { rows: 60, hasMore: false };
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), ["the seeded table opens"]);
    });

    it("judge no view state, since neither 0.4.1 phase opens the Results view and so 0.4.1 saves none", () => {
      const record = passingRecord();
      record.log.push({ at: 2700, line: "Ignored the saved view state: v is 3" });
      const verdicts = candidateVerdicts(record, expectations);
      assert.deepEqual(failed(verdicts), []);
      assert.deepEqual(
        verdicts.filter((verdict) => verdict.check.includes("view state")),
        [],
      );
    });

    it("fail the commands on a missing command or binding", () => {
      const record = passingRecord();
      record.commands = ["libredb.addConnection"];
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), ["the commands and keys are there"]);
      const unbound = { ...passingRecord(), boundDocuments: [] };
      assert.deepEqual(failed(candidateVerdicts(unbound, expectations)), ["the commands and keys are there"]);
    });

    it("fail the engines 0.4.1 offered when the candidate's pick lacks one, though its ready line agrees", () => {
      const record = passingRecord();
      record.walks[0].enginePick = ["alpha", "beta"];
      record.log[2].line = READY.replace("alpha, beta, gamma", "alpha, beta");
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), ["every engine 0.4.1 offered is served"]);
      assert.deepEqual(failed(candidateVerdicts(passingRecord(), { ...expectations, publishedEngines: [] })), [
        "every engine 0.4.1 offered is served",
      ]);
      const again = { ...record, walks: [] };
      assert.deepEqual(failed(candidateVerdicts(again, { ...expectations, pickerEngines: ["alpha", "beta"] })), [
        "every engine 0.4.1 offered is served",
      ]);
    });

    it("fail an entry of an engine's declared fields when its open stops at the host's refusal of a field", () => {
      const refusals = [
        "Remove serviceName from this connection in your user settings: LibreDB keeps secrets in VS Code's secret storage and asks for them when it connects.",
        "The connection Moved lists serviceName in secretFields, which Engine does not store as a secret: remove the connection and add it again.",
      ];
      for (const refusal of refusals) {
        const record = passingRecord();
        record.opens[1].children = [{ kind: "error", label: refusal, message: refusal }];
        assert.deepEqual(failed(candidateVerdicts(record, expectations)), [
          "the entries of declared fields open past the host's checks",
        ]);
      }
    });

    it("fail an entry of an engine's declared fields that opens to nothing, as an engine the backend no longer lists does", () => {
      const record = passingRecord();
      record.opens[1].children = [];
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), [
        "the entries of declared fields open past the host's checks",
      ]);
      const unopened = passingRecord();
      unopened.opens = [unopened.opens[0]];
      assert.deepEqual(failed(candidateVerdicts(unopened, expectations)), [
        "the entries of declared fields open past the host's checks",
      ]);
    });

    it("fail the packed VSIX when the ready line and the picker disagree, or the child could not admit its packages", () => {
      const record = passingRecord();
      record.walks[0].enginePick = ["alpha", "gamma"];
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), ["the packed VSIX serves its packages"]);
      const refused = passingRecord();
      refused.log.push({ at: 2800, line: "The LibreDB backend could not admit its bundled provider packages:" });
      assert.deepEqual(failed(candidateVerdicts(refused, expectations)), ["the packed VSIX serves its packages"]);
    });

    it("compare a second start's ready line with the picker the first start recorded", () => {
      const again = { ...passingRecord(), walks: [] };
      assert.deepEqual(failed(candidateVerdicts(again, { ...expectations, pickerEngines: ["alpha", "gamma"] })), [
        "the packed VSIX serves its packages",
      ]);
      assert.deepEqual(
        failed(candidateVerdicts(again, { ...expectations, pickerEngines: ["gamma", "beta", "alpha"] })),
        [],
      );
    });

    it("fail the start budget when the backend took longer than it", () => {
      const record = passingRecord();
      record.log[2].at = 6300;
      assert.deepEqual(failed(candidateVerdicts(record, expectations)), ["the backend starts within the budget"]);
    });
  });

  describe("the control phase", () => {
    it("passes when 0.4.1 opens its own connections again with no box and the same headers", () => {
      const control = { opens: [{ connectionId: "one", boxes: 0, children: [] }], headers: expectations.headers };
      assert.deepEqual(failed(controlVerdicts(control, expectations.headers)), []);
    });

    it("fails on a box or another header, which is the profile's fault and stops the run", () => {
      const control = { opens: [{ connectionId: "one", boxes: 2, children: [] }], headers: { "search-key": [] } };
      assert.deepEqual(failed(controlVerdicts(control, expectations.headers)), [
        "0.4.1 reads its own secrets again",
        "0.4.1 sends its own headers again",
      ]);
    });
  });

  describe("the start with LIBREDB_BUNDLED_PROVIDERS_DIR inherited", () => {
    const refusal =
      "The LibreDB backend cannot start: LIBREDB_BUNDLED_PROVIDERS_DIR is set in VS Code's environment, and the extension sets it for its backend to the providers directory it ships; unset it and restart VS Code.";

    it("passes when the log and the opened node carry the refusal and no child runs", () => {
      const record = {
        log: [{ at: 1, line: refusal }],
        opens: [{ connectionId: "one", boxes: 0, children: [{ kind: "error", label: refusal, message: refusal }] }],
        backendChildren: 0,
      };
      assert.deepEqual(failed(inheritedVariableVerdicts(record)), []);
    });

    it("fails when a child runs or the node does not say why", () => {
      const record = {
        log: [{ at: 1, line: refusal }],
        opens: [{ connectionId: "one", boxes: 0, children: [{ kind: "container", label: "main" }] }],
        backendChildren: 1,
      };
      assert.deepEqual(failed(inheritedVariableVerdicts(record)), [
        "the opened node names the variable",
        "no backend child runs",
      ]);
    });
  });

  describe("nothing is rewritten", () => {
    let scratch = "";
    beforeEach(() => {
      scratch = mkdtempSync(join(tmpdir(), "libredb-upgrade-listing-"));
    });
    afterEach(() => {
      rmSync(scratch, { recursive: true, force: true });
    });

    it("lists every file under the folder with its SHA-256, and names an entry that is not a regular file", () => {
      const sha = (text: string) => createHash("sha256").update(text).digest("hex");
      writeFileSync(join(scratch, "settings.json"), "{}");
      mkdirSync(join(scratch, "nested"));
      writeFileSync(join(scratch, "nested", "state.db"), "rows");
      symlinkSync(join(scratch, "settings.json"), join(scratch, "linked.json"));
      assert.deepEqual(listing(scratch), {
        "settings.json": sha("{}"),
        [join("nested", "state.db")]: sha("rows"),
        "linked.json": "not a file",
      });
    });

    it("lists nothing for a folder that does not exist", () => {
      assert.deepEqual(listing(join(scratch, "absent")), {});
    });

    it("passes when every file keeps the SHA-256 captured before the update, and names each that changed", () => {
      const before = { "settings.json": "aa", "keybindings.json": "bb" };
      assert.equal(unchangedFilesVerdict(before, { ...before }).pass, true);
      const verdict = unchangedFilesVerdict(before, { "settings.json": "cc", "keybindings.json": "bb" });
      assert.equal(verdict.pass, false);
      assert.equal(verdict.detail, "settings.json changed: aa before the update, cc now");
    });

    describe("the state directory's identity files (S1)", () => {
      const [certificate, key] = STATE_DIRECTORY_IDENTITY;
      const before = { [certificate]: "c1", [key]: "k1", [join("opcua-pki", "mutex")]: "m" };

      it("reads both versions' identity in data under the extension's global storage, named by the lower-case id", () => {
        assert.equal(
          globalStorageDataDirectory(
            { userData: "/run/user-data", extensions: "/run/extensions" },
            "LibreDB.libredb-studio",
          ),
          join("/run/user-data", "User", "globalStorage", "libredb.libredb-studio", "data"),
        );
      });

      it("names the client certificate and key the OPC UA library generates under the state directory", () => {
        assert.deepEqual(STATE_DIRECTORY_IDENTITY, [
          join("opcua-pki", "own", "certs", "client_certificate.pem"),
          join("opcua-pki", "own", "private", "private_key.pem"),
        ]);
      });

      it("passes when the candidate's data directory holds the same certificate and key, by SHA-256", () => {
        const verdict = stateIdentityVerdict(STATE_DIRECTORY_IDENTITY, before, { [certificate]: "c1", [key]: "k1" });
        assert.equal(verdict.pass, true);
        assert.equal(verdict.check, "the state directory's identity files are kept");
        assert.equal(verdict.detail, `${certificate} c1; ${key} k1`);
      });

      it("fails naming each file whose SHA-256 changed or that is gone", () => {
        const verdict = stateIdentityVerdict(STATE_DIRECTORY_IDENTITY, before, { [certificate]: "c2" });
        assert.equal(verdict.pass, false);
        assert.equal(
          verdict.detail,
          `${certificate}: c1 before the update, c2 now; ${key}: k1 before the update, absent now`,
        );
      });

      it("fails when the published version wrote no identity, which leaves nothing to compare", () => {
        const verdict = stateIdentityVerdict(
          STATE_DIRECTORY_IDENTITY,
          { [certificate]: "c1" },
          { [certificate]: "c1" },
        );
        assert.equal(verdict.pass, false);
        assert.equal(verdict.detail, `the published version wrote no ${key}`);
      });
    });
  });
});
