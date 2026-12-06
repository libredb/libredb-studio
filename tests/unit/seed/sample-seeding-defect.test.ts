/**
 * startSampleSeeding when a copy rejects with anything but a SampleCopyError: a defect, since copySampleAsset wraps
 * every failure it knows in one. The sample is set failed `copy-defect` and logged once, so nothing stays pending, and
 * the error itself is rethrown by the seeding promise once every copy has settled. register() does not wait for that
 * promise, so on the server the rethrow is the process's unhandled rejection; bun's test runner fails any test that
 * leaves one, so that last step is not exercised here.
 *
 * Also a copy that settles after its seeding was replaced, by a reset or by a later startSampleSeeding: its outcome
 * goes to the seeding it started with, never to the current one.
 *
 * Its own file because it replaces copySampleAsset with mock.module, which lasts for the whole process.
 */
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { logger } from "@/lib/logger";
import type { PackageSamples } from "@/lib/seed/samples";
import {
  PLANTED_FIRST_ORDER,
  PLANTED_SAMPLE_FILE,
  PLANTED_SAMPLE_PATH,
  PLANTED_SAMPLE_SEED_ID,
  PLANTED_SAMPLE_SWITCH,
  plantDeclaredSample,
  plantSecondDeclaredSample,
  SECOND_SAMPLE_ENGINE,
  SECOND_SAMPLE_FILE,
  SECOND_SAMPLE_PATH,
  SECOND_SAMPLE_SEED_ID,
} from "../../helpers/planted-declared-sample";

const realCopy = { ...(await import("@/lib/seed/sample-copy")) };
/** Each target's rejection, or its held copy, which settles when the test says; a target with neither is copied for real. */
const rejections = new Map<string, unknown>();
const held = new Map<string, Promise<"copied" | "present">>();
const copySampleAsset = mock((pinned: Parameters<typeof realCopy.copySampleAsset>[0], target: string) => {
  if (rejections.has(target)) return Promise.reject(rejections.get(target));
  return held.get(target) ?? realCopy.copySampleAsset(pinned, target);
});
mock.module("@/lib/seed/sample-copy", () => ({ ...realCopy, copySampleAsset }));

const { getPendingSeeds, getUnavailableSamples } = await import("@/lib/seed");
const { getSampleSeedState, resetSampleSeedStates, seededSampleAdmissions, startSampleSeeding, unavailableSentence } =
  await import("@/lib/seed/samples");

const ROOT = path.resolve(import.meta.dir, "../../..");
const ENV_KEYS = [
  PLANTED_SAMPLE_SWITCH,
  PLANTED_SAMPLE_PATH,
  SECOND_SAMPLE_PATH,
  "SEED_ASSETS_DIR",
  "STORAGE_SQLITE_PATH",
];
const saved: Record<string, string | undefined> = {};
let dir: string;
let plantedFile: string;
let secondFile: string;
/** Two samples bundled packages declare, in the planted order (tests/helpers/planted-declared-sample.ts). */
let packages: PackageSamples;

/** Seeds both samples, the first planted one first. */
function seed(): Promise<void> {
  return startSampleSeeding(packages, PLANTED_FIRST_ORDER);
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  dir = mkdtempSync(path.join(tmpdir(), "sample-seeding-defect-"));
  packages = {
    declared: [
      plantDeclaredSample(path.join(dir, "artifact")).declared,
      plantSecondDeclaredSample(path.join(dir, "second-artifact")).declared,
    ],
    refused: new Map(),
  };
  plantedFile = path.join(dir, PLANTED_SAMPLE_FILE);
  secondFile = path.join(dir, SECOND_SAMPLE_FILE);
  process.env.STORAGE_SQLITE_PATH = path.join(dir, "libredb-storage.db");
  process.env[PLANTED_SAMPLE_PATH] = plantedFile;
  process.env[SECOND_SAMPLE_PATH] = secondFile;
  process.env.SEED_ASSETS_DIR = path.join(ROOT, "seed-assets");
  rejections.clear();
  held.clear();
  copySampleAsset.mockClear();
  resetSampleSeedStates();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetSampleSeedStates();
  rmSync(dir, { recursive: true, force: true });
});

/** The seeding promise's rejection, or "resolved": settled with a plain await, never through a matcher. */
async function settle(seeding: Promise<void>): Promise<unknown> {
  return seeding.then(
    () => "resolved",
    (error: unknown) => error,
  );
}

describe("a copy that rejects with anything but a SampleCopyError", () => {
  test("sets its sample failed copy-defect, logs it once, and is rethrown once every copy has settled", async () => {
    const defect = new TypeError("a defect in the copy");
    rejections.set(plantedFile, defect);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect(await settle(seed())).toBe(defect);

      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({
        phase: "failed",
        reason: "copy-defect",
        sentence: unavailableSentence("copy-defect"),
      });
      // The other copy settled before the rejection: it is done, not left in flight.
      expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
      expect(getPendingSeeds()).toEqual([]);
      expect(getUnavailableSamples(["admin"]).map(({ seedId, reason }) => [seedId, reason])).toEqual([
        [PLANTED_SAMPLE_SEED_ID, "copy-defect"],
      ]);
      expect(warn.mock.calls.map(([message, context]) => [message, context?.seedId, context?.reason])).toEqual([
        ["Embedded sample unavailable", PLANTED_SAMPLE_SEED_ID, "copy-defect"],
      ]);
      expect(warn.mock.calls[0]?.[1]?.error).toBe("a defect in the copy");
      expect(warn.mock.calls[0]?.[1]?.target).toBe(plantedFile);
    } finally {
      warn.mockRestore();
    }
  });

  test("two defects reject with an AggregateError holding both, in table order", async () => {
    const first = new TypeError("the first defect");
    const second = new RangeError("the second defect");
    rejections.set(plantedFile, first);
    rejections.set(secondFile, second);
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const outcome = await settle(seed());
      expect(outcome).toBeInstanceOf(AggregateError);
      expect((outcome as AggregateError).errors).toEqual([first, second]);
      expect(getPendingSeeds()).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  test("a SampleCopyError is still read for its reason and never rethrown", async () => {
    rejections.set(plantedFile, new realCopy.SampleCopyError("asset-missing", "The sample asset is gone."));
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    try {
      expect(await settle(seed())).toBe("resolved");
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toEqual({
        phase: "failed",
        reason: "asset-missing",
        sentence: unavailableSentence("asset-missing", undefined, "package"),
      });
    } finally {
      warn.mockRestore();
    }
  });
});

/** A copy held until the test settles it, with no timer. */
function holdCopy(target: string): { resolve: (outcome: "copied") => void; reject: (error: unknown) => void } {
  let settle: { resolve: (outcome: "copied") => void; reject: (error: unknown) => void } | undefined;
  held.set(
    target,
    new Promise<"copied" | "present">((resolve, reject) => {
      settle = { resolve, reject };
    }),
  );
  if (settle === undefined) throw new Error("the held copy's executor did not run");
  return settle;
}

describe("a copy that settles after its seeding was replaced", () => {
  test("after a reset, its outcome reaches no seeding", async () => {
    const copy = holdCopy(plantedFile);
    const info = spyOn(logger, "info").mockImplementation(() => {});
    try {
      const first = seed();
      resetSampleSeedStates();
      copy.resolve("copied");
      expect(await settle(first)).toBe("resolved");
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
      expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toBeUndefined();
      expect(seededSampleAdmissions()).toEqual([]);
    } finally {
      info.mockRestore();
    }
  });

  test("after a later seeding, its failure reaches only the seeding it started with", async () => {
    const copy = holdCopy(plantedFile);
    const info = spyOn(logger, "info").mockImplementation(() => {});
    const warn = spyOn(logger, "warn").mockImplementation(() => {});
    // Already present, so the two seedings' copies of the second sample both answer "present" and never race to publish.
    writeFileSync(secondFile, "");
    try {
      const first = seed();
      // The second seeding has the declared sample off, so it keeps no state for it.
      process.env[PLANTED_SAMPLE_SWITCH] = "false";
      const second = seed();
      copy.reject(new realCopy.SampleCopyError("copy-failed", "The data directory is full.", { code: "ENOSPC" }));
      expect(await settle(first)).toBe("resolved");
      expect(await settle(second)).toBe("resolved");
      expect(seededSampleAdmissions().map(({ type }) => type)).toEqual([SECOND_SAMPLE_ENGINE]);
      expect(getSampleSeedState(PLANTED_SAMPLE_SEED_ID)).toBeUndefined();
      expect(getSampleSeedState(SECOND_SAMPLE_SEED_ID)).toEqual({ phase: "done" });
    } finally {
      info.mockRestore();
      warn.mockRestore();
    }
  });
});
