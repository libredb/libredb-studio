/** Whether the operator brings connections (src/lib/seed/seed-sources.ts), by the variables and the default seed file. */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import { hasSeedSource } from "@/lib/seed/seed-sources";
import { DEFAULT_SEED_CONFIG_PATH } from "@/lib/seed/sources/file";

const KEYS = ["SEED_CONFIG_PATH", "SEED_DISCOVERY_PATH", "SEED_KUBERNETES_DISCOVERY_PATH"] as const;
const saved = KEYS.map((key) => process.env[key]);

beforeEach(() => {
  for (const key of KEYS) delete process.env[key];
});

afterEach(() => {
  KEYS.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key];
    else process.env[key] = saved[index];
  });
});

test.each([
  ["none is set", {}, false],
  ["each is blank", { SEED_CONFIG_PATH: "", SEED_DISCOVERY_PATH: " ", SEED_KUBERNETES_DISCOVERY_PATH: "" }, false],
  ["a seed file is named, also one that is missing", { SEED_CONFIG_PATH: "/nowhere/seed.yaml" }, true],
  ["CapRover discovery is on", { SEED_DISCOVERY_PATH: "/nowhere/apps.json" }, true],
  ["Kubernetes discovery is on", { SEED_KUBERNETES_DISCOVERY_PATH: "/nowhere/k8s.json" }, true],
])("where %s", (_when, env, has) => {
  Object.assign(process.env, env);
  expect(hasSeedSource()).toBe(has);
});

test("where none is set and a seed file stands at the default path", () => {
  const exists = spyOn(fs, "existsSync").mockImplementation((path) => path === DEFAULT_SEED_CONFIG_PATH);
  try {
    expect(hasSeedSource()).toBe(true);
  } finally {
    exists.mockRestore();
  }
});
