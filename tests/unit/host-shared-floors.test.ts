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
 */
const ROOT = join(import.meta.dir, "../..");
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
};

/** The ranges `dependencies` declares for each host-shared package. */
const HOST_SHARED_FLOORS: Readonly<Record<string, string>> = {
  next: "^16.3.6",
  "next-themes": "^0.4.6",
  react: "^19.2.8",
  "react-dom": "^19.2.8",
  sonner: "^2.0.8",
};

/** The lower bound of a caret range, as numbers. */
function caretFloor(range: string): readonly number[] {
  const match = /^\^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range);
  if (!match) throw new Error(`not a caret range: ${range}`);
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

/** Whether caret range `outer` admits the lower bound of caret range `inner` (same major, outer floor not above). */
function admitsFloor(outer: string, inner: string): boolean {
  const [a, b] = [caretFloor(outer), caretFloor(inner)];
  if (a[0] !== b[0]) return false;
  for (let i = 1; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return true;
}

describe("host-shared package floors", () => {
  test.each(Object.entries(HOST_SHARED_FLOORS))("dependencies declares %s at %s", (name, range) => {
    expect(manifest.dependencies[name]).toBe(range);
  });

  test("admitsFloor reads a caret range's lower bound", () => {
    expect(admitsFloor("^19", "^19.2.8")).toBe(true);
    expect(admitsFloor("^19.2.8", "^19.2.8")).toBe(true);
    expect(admitsFloor("^19.3.1", "^19.2.8")).toBe(false);
    expect(admitsFloor("^18", "^19.2.8")).toBe(false);
  });

  test("every peer dependency admits the floor dependencies declares for it", () => {
    for (const [name, peer] of Object.entries(manifest.peerDependencies)) {
      expect({ name, admits: admitsFloor(peer, manifest.dependencies[name]) }).toEqual({ name, admits: true });
    }
  });
});
