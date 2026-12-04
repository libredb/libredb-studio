/**
 * The package's build, `node build.mjs`: the refusal of a bundle that would carry a dependency, which this package has
 * none of, since BigQuery's REST API and Google's token endpoint are reached through the SDK's own request and the
 * service account's assertion is signed with node:crypto.
 */
import { describe, expect, test } from "bun:test";
import { refuseDependencies } from "../../build-steps.mjs";

describe("the build", () => {
  test("a metafile holding a package from under node_modules is refused by name, the SDK's own code excepted", () => {
    const sdk = "../../node_modules/@libredb/provider-sdk/src/calls/index.ts";
    const dependency = "../../node_modules/jose/dist/webapi/index.js";

    expect(() => refuseDependencies({ inputs: { "src/index.ts": {}, [sdk]: {} } })).not.toThrow();
    expect(() => refuseDependencies({ inputs: { "src/index.ts": {}, [sdk]: {}, [dependency]: {} } })).toThrow(
      `The bundle would carry a dependency, which this package has none of: ${dependency}.`,
    );
  });
});
