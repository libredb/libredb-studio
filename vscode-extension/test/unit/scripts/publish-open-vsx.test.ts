import assert from "node:assert/strict";
import { ovsxPublishArgs } from "../../../scripts/publish-open-vsx.mjs";

describe("ovsxPublishArgs", () => {
  it("publishes the tested VSIX as a pre-release on an odd minor, with GitHub's OIDC token", () => {
    assert.deepEqual(ovsxPublishArgs("0.1.1"), [
      "publish",
      "--packagePath",
      "dist-vsix/libredb-studio-0.1.1.vsix",
      "--trusted-publishing",
      "--pre-release",
    ]);
  });

  it("publishes a release on an even minor", () => {
    assert.deepEqual(ovsxPublishArgs("0.2.0"), [
      "publish",
      "--packagePath",
      "dist-vsix/libredb-studio-0.2.0.vsix",
      "--trusted-publishing",
    ]);
  });

  it("publishes the file vsce packed, so nothing is rebuilt for the upload", async () => {
    const { vscePackageArgs } = await import("../../../scripts/package.mjs");
    for (const version of ["0.1.1", "0.2.0"]) {
      assert.equal(ovsxPublishArgs(version)[2], vscePackageArgs(version)[3]);
    }
  });

  it("sends the same file to both registries, so one version is one build", async () => {
    const { vscePublishArgs } = await import("../../../scripts/publish.mjs");
    for (const version of ["0.1.1", "0.2.0"]) {
      assert.equal(ovsxPublishArgs(version)[2], vscePublishArgs(version)[3]);
    }
  });

  it("marks a pre-release in both registries or in neither", async () => {
    const { vscePublishArgs } = await import("../../../scripts/publish.mjs");
    for (const version of ["0.1.1", "0.2.0", "0.3.4", "0.6.0"]) {
      assert.equal(
        ovsxPublishArgs(version).includes("--pre-release"),
        vscePublishArgs(version).includes("--pre-release"),
      );
    }
  });

  it("stores no token: it never passes one on the command line", () => {
    assert.ok(!ovsxPublishArgs("0.2.0").some((arg) => /^-p$|^--pat$|^--token$/.test(arg)));
  });

  it("refuses a version that is not major.minor.patch, naming it", () => {
    assert.throws(() => ovsxPublishArgs("0.2.0-rc.1"), /"0\.2\.0-rc\.1"/);
  });
});
