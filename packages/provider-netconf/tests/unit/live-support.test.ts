/**
 * The pure parts of the live check's support module (tests/live/live-support.ts): how a check reads its environment,
 * how it prints an outcome without a credential it was given, and how it compares the served panels with the
 * manifest's. The check itself runs against a built Studio and a live NETCONF device, by hand or in CI's NETCONF live
 * check, so these rules, which decide whether a run starts, what it prints and what it compares, are held here.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { Outcomes, requireEnvironment, samePanels } from "../live/live-support";

describe("the live checks' environment", () => {
  test("a live check refuses to start without each environment variable it needs, naming every missing one, before any request", () => {
    const set = crypto.randomUUID();
    let fetched = false;
    const refusal = (() => {
      try {
        requireEnvironment(["LIVE_A", "LIVE_B", "LIVE_C"], { LIVE_A: set, LIVE_B: "" });
        fetched = true;
        return undefined;
      } catch (error) {
        return error as Error;
      }
    })();
    expect(fetched).toBe(false);
    expect(refusal?.message).toBe("This live check needs LIVE_B, LIVE_C in its environment, and nothing was sent");
    // No value is named, only the variables.
    expect(refusal?.message).not.toContain(set);
    expect(requireEnvironment(["LIVE_A"], { LIVE_A: set })).toEqual({ LIVE_A: set });
  });
});

describe("an outcome line", () => {
  let printed: string[] = [];
  let log: ReturnType<typeof spyOn>;
  const exitCode = process.exitCode;

  beforeEach(() => {
    printed = [];
    log = spyOn(console, "log").mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
  });

  afterEach(() => {
    log.mockRestore();
    // `finish` set the exit code of this very process; an undefined one does not clear it, so the run's own is put back.
    process.exitCode = exitCode ?? 0;
  });

  test("a check whose line would carry a credential the run was given fails, and the credential is never printed", async () => {
    const credential = crypto.randomUUID();
    const outcomes = new Outcomes([credential]);
    await outcomes.check("a passing check that echoes the credential", () => `answered ${credential}`);
    await outcomes.check("a failing check whose error echoes the credential", () => {
      throw new Error(`refused ${credential}`);
    });
    await outcomes.check("a check that names no credential", () => "answered");
    outcomes.finish("a server");
    expect(printed.join("\n")).not.toContain(credential);
    expect(printed).toEqual([
      "FAIL a passing check that echoes the credential: its line carried a credential the run was given, and is not printed",
      "FAIL a failing check whose error echoes the credential: its line carried a credential the run was given, and is not printed",
      "PASS a check that names no credential: answered",
      "\n1 of 3 checks passed against a server",
      "FAILED a passing check that echoes the credential: its line carried a credential the run was given, and is not printed",
      "FAILED a failing check whose error echoes the credential: its line carried a credential the run was given, and is not printed",
    ]);
    expect(process.exitCode).toBe(1);
  });

  test("an empty credential withholds nothing, since every line would contain it", async () => {
    const outcomes = new Outcomes([""]);
    await outcomes.check("a check", () => "answered");
    expect(printed).toEqual(["PASS a check: answered"]);
  });
});

describe("the served panels", () => {
  test("the served panels match the manifest's whatever the order of their members, and a value or member that differs does not", () => {
    const manifest = { overview: "offered", storage: "offered", tables: "not-offered" };
    expect(samePanels({ tables: "not-offered", overview: "offered", storage: "offered" }, manifest)).toBe(true);
    expect(samePanels({ overview: "offered", storage: "not-offered", tables: "not-offered" }, manifest)).toBe(false);
    expect(samePanels({ overview: "offered", storage: "offered" }, manifest)).toBe(false);
    expect(samePanels({ ...manifest, indexes: "not-offered" }, manifest)).toBe(false);
  });
});
