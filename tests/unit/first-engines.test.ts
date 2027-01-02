/** The list a new server begins with, distribution/first-engines.json, held against the packages that come with Studio. */
import { expect, test } from "bun:test";
import firstEngines from "../../distribution/first-engines.json";
import { bundledPackages } from "../../scripts/bundled-set.mjs";

test("names packages that come with Studio, each once", () => {
  const shipped = bundledPackages(process.cwd()).map(({ name }) => name);
  const names = firstEngines.inUse.map((name) => `${firstEngines.prefix}${name}`);
  expect(names.filter((name) => !shipped.includes(name))).toEqual([]);
  expect(new Set(firstEngines.inUse).size).toBe(firstEngines.inUse.length);
  expect(firstEngines.inUse.length).toBeGreaterThan(0);
});
