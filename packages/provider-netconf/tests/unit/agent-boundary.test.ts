/**
 * The NETCONF agent's boundary, held against the capture the package's writer (`tests/live/netconf-agent-boundary.ts`)
 * wrote against its Netopeer2 2.8.7 fixture (`tests/fixtures/2.8.7/agent-boundary/boundary.json`, account ro-pass under
 * the fixture's read-only NACM rules).
 *
 * What the capture recorded, and what the package's modules must still say about it: the withheld kinds it measured
 * are the policy's kinds; the raw edit-config was sent by the recording script on its own channel, never by Studio, and
 * the device refused it and stayed unchanged; every statement the agent answered is one the package's reader admits,
 * every one refused before anything was sent is refused by the package's reader with the same sentence, and the one
 * refused after the library was read is admitted by the reader and left to the withheld policy; and every answer that
 * warned a withheld node carries the marker in its place, its warning worded as the package words it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { readNetconfAgentStatement } from "../../src/agent-statement";
import { NETCONF_WITHHELD_REASONS, type NetconfWithheldKind, withheldWarning } from "../../src/agent-withheld";

interface CapturedRead {
  readonly statement: Readonly<Record<string, unknown>>;
  readonly fields?: readonly string[];
  readonly rows?: number;
  readonly warnings?: readonly string[];
  readonly holdsWithheldMarker?: boolean;
  /** The refusal's kind, as the record answered it: before any reading, or after the device's own modules were read. */
  readonly refused?: "refused-before-send" | "query";
  readonly message?: string;
}

interface Capture {
  readonly withheldKinds: readonly string[];
  readonly rawEditConfig: { readonly sentBy: string; readonly errorTag: string; readonly unchanged: boolean };
  readonly agent: readonly CapturedRead[];
}

const CAPTURE = JSON.parse(
  readFileSync(path.resolve(import.meta.dir, "../fixtures/2.8.7/agent-boundary/boundary.json"), "utf8"),
) as Capture;

describe("the boundary capture of the Netopeer2 2.8.7 fixture", () => {
  test("the capture's withheld kinds are the kinds the policy withholds, in its order", () => {
    expect(CAPTURE.withheldKinds).toEqual(Object.keys(NETCONF_WITHHELD_REASONS));
  });

  test("the capture's raw edit-config was the recording script's own, refused by the device and leaving it unchanged", () => {
    expect(CAPTURE.rawEditConfig.sentBy).toContain("never by Studio");
    expect(CAPTURE.rawEditConfig.errorTag).toBe("access-denied");
    expect(CAPTURE.rawEditConfig.unchanged).toBe(true);
  });

  test("every statement the capture answered is admitted by the package's reader, and every one refused before sending is refused by it with the same sentence", () => {
    const answered = CAPTURE.agent.filter((read) => read.refused === undefined);
    const refusedBeforeSend = CAPTURE.agent.filter((read) => read.refused === "refused-before-send");
    const refusedAfterLibrary = CAPTURE.agent.filter((read) => read.refused === "query");
    expect(answered.length).toBeGreaterThan(0);
    expect(refusedBeforeSend.length).toBeGreaterThan(0);
    expect(refusedAfterLibrary.length).toBeGreaterThan(0);
    for (const read of answered) expect(readNetconfAgentStatement(JSON.stringify(read.statement)).ok).toBe(true);
    for (const read of refusedBeforeSend) {
      const reading = readNetconfAgentStatement(JSON.stringify(read.statement));
      expect(reading.ok).toBe(false);
      if (!reading.ok) expect(reading.message).toBe(read.message as string);
    }
    // Refused after the device's own modules were read: the reader admits it, and the withheld policy refuses it.
    for (const read of refusedAfterLibrary)
      expect(readNetconfAgentStatement(JSON.stringify(read.statement)).ok).toBe(true);
  });

  test("every answer of the capture that warned a withheld node carries the marker, and its warning reads as the package words it", () => {
    const warned = CAPTURE.agent.filter((read) => (read.warnings ?? []).length > 0);
    expect(warned.length).toBeGreaterThan(0);
    for (const read of CAPTURE.agent.filter((entry) => entry.refused === undefined)) {
      expect(read.holdsWithheldMarker).toBe((read.warnings ?? []).length > 0);
    }
    const shape = /^(\S+) is withheld from agent mode \(([^)]+)\): /;
    for (const warning of warned.flatMap((read) => read.warnings ?? [])) {
      const match = shape.exec(warning);
      expect(match).not.toBeNull();
      const [, at, kind] = match as RegExpExecArray;
      expect(warning).toBe(withheldWarning({ path: at as string, kind: kind as NetconfWithheldKind, nodes: 1 }));
    }
  });
});
