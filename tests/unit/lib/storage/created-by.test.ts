import { expect, test } from "bun:test";
import { creatingVersion } from "@/lib/storage/created-by";
import { withStudioVersion } from "../../../helpers/studio-version";

test.each([
  ["the version of the build", "9.8.7", "9.8.7"],
  ["unknown outside a build", undefined, "unknown"],
])("a new store is created by %s", async (_name, version, written) => {
  expect(await withStudioVersion(version, creatingVersion)).toBe(written);
});
