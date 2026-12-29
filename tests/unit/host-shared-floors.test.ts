import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The floors of the packages a host of the published library shares with it.
 *
 * The library dist imports react, react/jsx-runtime, react-dom, next, next/navigation, next-themes and sonner, and each
 * holds state the host must own one copy of: React's hooks dispatcher, the app router's context, the theme context and
 * the toast store a host's `<Toaster />` renders. npm installs a nested second copy for a host whose version is below
 * the range `dependencies` declares, so raising one of these floors silently breaks every host between the old and the
 * new floor. A dependency sweep raises ranges to the newest release, so these floors are written down here, and a
 * change to one is a decision made in review, not a side effect of a sweep. bun.lock still resolves the newest release
 * for Studio's own build.
 *
 * A peer range states the same floor. The peer range does not protect a host: npm 12.2.3, given a host on react 19.2.0
 * and a library declaring react `^19.3.1` in `dependencies`, installs the host's copy and nests 19.3.1 under the
 * library without a warning, with a peer range of `^19` and of `^19.3.1` alike. It is what the package tells a host it
 * supports, so a peer range below the floor tells a host below the floor that it is supported while it gets a second
 * copy.
 */
const ROOT = join(import.meta.dir, "../..");
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};

/** The ranges `dependencies` declares for each host-shared package. */
const HOST_SHARED_FLOORS: Readonly<Record<string, string>> = {
  next: "^16.5.1",
  "next-themes": "^0.4.6",
  react: "^19.3.1",
  "react-dom": "^19.3.1",
  sonner: "^2.0.8",
};

describe("host-shared package floors", () => {
  test.each(Object.entries(HOST_SHARED_FLOORS))("dependencies declares %s at %s", (name, range) => {
    expect(manifest.dependencies[name]).toBe(range);
  });

  test.each(Object.entries(manifest.peerDependencies))(
    "peerDependencies states %s at the floor dependencies declares",
    (name, range) => {
      expect(range).toBe(manifest.dependencies[name]);
    },
  );
});
