/**
 * The payload builder's bundled providers directory (scripts/build-standalone-payload.sh): every payload holds
 * `providers/` beside `server.js` and `seed-assets/`, written by the bundled step (scripts/bundled-providers.ts) from
 * the list `distribution/bundled-providers.json`, and the payload's `--smoke` boot names it with
 * `LIBREDB_BUNDLED_PROVIDERS_DIR`, so a release smoke boots through the shipped bundled lock.
 *
 * Asserted as text because a real payload build is out of reach in a unit test; the bundled step's behaviour is
 * tests/unit/scripts/bundled-providers.test.ts, and the runtime proof is the required "Engine Smoke - Build Payload"
 * job, which runs the builder. On win32 the builder runs under Git Bash, whose POSIX paths bun.exe and node.exe cannot
 * resolve, so each path handed to them goes through cygpath.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = readFileSync(join(ROOT, "scripts", "build-standalone-payload.sh"), "utf8");

/** The line index of the first line of the script holding `text`; -1 when none does. */
function lineOf(text: string): number {
  return SCRIPT.split("\n").findIndex((line) => line.includes(text));
}

describe("the payload builder's bundled providers directory", () => {
  test("the payload builder packs and locks the listed packages into the payload's providers/, and its smoke boots with it", () => {
    // The header lists the payload's providers/.
    expect(SCRIPT).toContain("#   - providers/");

    // The step writes into the payload's providers/, made empty, after the seed assets are copied and before packing.
    expect(SCRIPT).toContain('BUNDLED_PROVIDERS_DIR="$PAYLOAD_DIR/providers"');
    expect(SCRIPT).toContain('mkdir "$BUNDLED_PROVIDERS_DIR"');
    expect(SCRIPT).toContain('BUN_BUNDLED_PROVIDERS_DIR="$(cygpath -w "$BUNDLED_PROVIDERS_DIR")"');
    expect(SCRIPT).toContain('bun scripts/bundled-providers.ts --out "$BUN_BUNDLED_PROVIDERS_DIR"');
    const step = lineOf("bun scripts/bundled-providers.ts --out");
    expect(lineOf('cp -R seed-assets "$PAYLOAD_DIR/seed-assets"')).toBeLessThan(step);
    expect(step).toBeLessThan(lineOf('echo "==> Packing $ARCHIVE"'));

    // The smoke boot names the extracted payload's providers/.
    expect(SCRIPT).toContain('NODE_BUNDLED_PROVIDERS_DIR="$SMOKE_DIR/providers"');
    expect(SCRIPT).toContain('NODE_BUNDLED_PROVIDERS_DIR="$(cygpath -w "$SMOKE_DIR/providers")"');
    expect(SCRIPT).toContain('LIBREDB_BUNDLED_PROVIDERS_DIR="$NODE_BUNDLED_PROVIDERS_DIR" \\');
    expect(lineOf('LIBREDB_BUNDLED_PROVIDERS_DIR="$NODE_BUNDLED_PROVIDERS_DIR"')).toBeLessThan(
      lineOf("      node server.js"),
    );
  });

  test("the payload script names no driver a bundled provider package declares, since that package's build carries its driver", () => {
    // The bundled step packs each listed package's build, its driver inside, into providers/; a hand copy into the
    // payload's node_modules would ship a second copy no code loads.
    const listed = JSON.parse(readFileSync(join(ROOT, "distribution", "bundled-providers.json"), "utf8")) as {
      packages: string[];
    };
    const drivers = listed.packages.flatMap((directory) =>
      Object.keys(
        (
          JSON.parse(readFileSync(join(ROOT, directory, "package.json"), "utf8")) as {
            dependencies?: Record<string, string>;
          }
        ).dependencies ?? {},
      ),
    );
    expect(drivers.length).toBeGreaterThan(0);

    expect(drivers.filter((name) => SCRIPT.includes(`node_modules/${name}`))).toEqual([]);
  });

  test("the payload script checks every file the repository tracks under seed-assets and names no sample asset", () => {
    // No asset is named: a sample that moves into its provider package leaves the script as it is.
    expect(SCRIPT.match(/seed-assets\/[^\s"'/]+\/[^\s"']+/g) ?? []).toEqual([]);

    // The tracked files are listed by git, an empty listing and a missing file each stop the build by name, and the
    // check runs before seed-assets is copied.
    expect(SCRIPT).toContain('TRACKED_SEED_ASSETS="$(git ls-files seed-assets)"');
    expect(SCRIPT).toContain('if [ -z "$TRACKED_SEED_ASSETS" ]; then');
    expect(SCRIPT).toContain(
      'echo "git lists no tracked file under seed-assets - the repo checkout is incomplete" >&2',
    );
    expect(SCRIPT).toContain('echo "$asset not found - the repo checkout is incomplete" >&2');
    const listing = lineOf('TRACKED_SEED_ASSETS="$(git ls-files seed-assets)"');
    expect(listing).toBeGreaterThan(-1);
    expect(listing).toBeLessThan(lineOf('echo "$asset not found - the repo checkout is incomplete" >&2'));
    expect(lineOf('echo "$asset not found - the repo checkout is incomplete" >&2')).toBeLessThan(
      lineOf('cp -R seed-assets "$PAYLOAD_DIR/seed-assets"'),
    );
  });
});
