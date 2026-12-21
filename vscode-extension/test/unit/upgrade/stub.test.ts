import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drive, recordFailures } from "../../upgrade/stub";
import { TRAIL_VARIABLE } from "../../upgrade/trail";

describe("the upgrade leg's stub", () => {
  let scratch = "";
  let savedTrail: string | undefined;
  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "libredb-upgrade-stub-"));
    savedTrail = process.env[TRAIL_VARIABLE];
    process.env[TRAIL_VARIABLE] = join(scratch, "trail.log");
  });
  afterEach(() => {
    if (savedTrail === undefined) delete process.env[TRAIL_VARIABLE];
    else process.env[TRAIL_VARIABLE] = savedTrail;
    rmSync(scratch, { recursive: true, force: true });
  });

  /** A phase's plan whose driver is the given CommonJS source. */
  function plan(driverSource: string) {
    const driver = join(scratch, "driver.cjs");
    writeFileSync(driver, driverSource);
    return { phase: "published", resultFile: join(scratch, "result.json"), driver };
  }

  const record = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

  describe("the driver's run", () => {
    it("writes no record when the driver settles", async () => {
      const p = plan("module.exports = { run: async () => {} };");
      await drive(p);
      assert.equal(existsSync(p.resultFile), false);
    });

    it("writes the failure as the record when the driver failed before writing one", async () => {
      const p = plan('module.exports = { run: async () => { throw new Error("the driver broke"); } };');
      await drive(p);
      const written = record(p.resultFile);
      assert.equal(written.phase, "published");
      assert.match(String(written.error), /^Error: the driver broke/);
    });

    it("keeps the record the driver wrote before it failed", async () => {
      const p = plan("");
      writeFileSync(
        p.driver,
        `module.exports = { run: async () => {
          require("node:fs").writeFileSync(${JSON.stringify(p.resultFile)}, JSON.stringify({ phase: "published", own: true }));
          throw new Error("failed after its record");
        } };`,
      );
      await drive(p);
      assert.deepEqual(record(p.resultFile), { phase: "published", own: true });
    });
  });

  describe("the failed steps before the quit", () => {
    it("are added to the record the driver wrote", () => {
      const p = plan("");
      writeFileSync(p.resultFile, JSON.stringify({ phase: "published", checks: 3 }));
      recordFailures(p, ["workbench.action.closePanel failed: no panel"]);
      assert.deepEqual(record(p.resultFile), {
        phase: "published",
        checks: 3,
        beforeQuitFailures: ["workbench.action.closePanel failed: no panel"],
      });
    });

    it("start a record that names the phase when the driver wrote none", () => {
      const p = plan("");
      recordFailures(p, ["1 editor still open"]);
      assert.deepEqual(record(p.resultFile), { phase: "published", beforeQuitFailures: ["1 editor still open"] });
    });
  });
});
