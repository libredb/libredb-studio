/**
 * The payload builder's bundled providers directory (scripts/build-standalone-payload.sh): every payload holds
 * `providers/` beside `server.js`, written by the bundled step (scripts/bundled-providers.ts) from
 * the list `distribution/bundled/package.json`, and the payload's `--smoke` boot names it with
 * `LIBREDB_BUNDLED_PROVIDERS_DIR`, so a release smoke boots through the shipped bundled lock, after the load probe
 * (scripts/lib/probe-native-addons.mjs) has held the extracted directory to the targets the payload states.
 *
 * Asserted as text because a real payload build is out of reach in a unit test; the bundled step's behaviour is
 * tests/unit/scripts/bundled-providers.test.ts, and the runtime proof is the required "Engine Smoke - Build Payload"
 * job, which runs the builder. On win32 the builder runs under Git Bash, whose POSIX paths bun.exe and node.exe cannot
 * resolve, so each path handed to them goes through cygpath.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bundledPackages } from "../../scripts/bundled-set.mjs";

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

    // The step writes into the payload's providers/, made empty, before packing.
    expect(SCRIPT).toContain('BUNDLED_PROVIDERS_DIR="$PAYLOAD_DIR/providers"');
    expect(SCRIPT).toContain('mkdir "$BUNDLED_PROVIDERS_DIR"');
    expect(SCRIPT).toContain('BUN_BUNDLED_PROVIDERS_DIR="$(cygpath -w "$BUNDLED_PROVIDERS_DIR")"');
    expect(SCRIPT).toContain('bun scripts/bundled-providers.ts --out "$BUN_BUNDLED_PROVIDERS_DIR"');
    const step = lineOf("bun scripts/bundled-providers.ts --out");
    expect(step).toBeLessThan(lineOf('echo "==> Packing $ARCHIVE"'));

    // The smoke boot names the extracted payload's providers/.
    expect(SCRIPT).toContain('NODE_BUNDLED_PROVIDERS_DIR="$SMOKE_DIR/providers"');
    expect(SCRIPT).toContain('NODE_BUNDLED_PROVIDERS_DIR="$(cygpath -w "$SMOKE_DIR/providers")"');
    expect(SCRIPT).toContain('LIBREDB_BUNDLED_PROVIDERS_DIR="$NODE_BUNDLED_PROVIDERS_DIR" \\');
    expect(lineOf('LIBREDB_BUNDLED_PROVIDERS_DIR="$NODE_BUNDLED_PROVIDERS_DIR"')).toBeLessThan(
      lineOf("      node server.js"),
    );
  });

  test("the payload smoke runs the load probe on the extracted archive with the targets it packed", () => {
    // The probe reads every fact from the extracted packages' manifests: each stated target must hold its files, and
    // each addon of the running platform must load, so an archive step that dropped a native file fails here.
    expect(SCRIPT).toContain('NODE_PROBE="$ROOT_DIR/scripts/lib/probe-native-addons.mjs"');
    expect(SCRIPT).toContain('NODE_PROBE="$(cygpath -w "$ROOT_DIR/scripts/lib/probe-native-addons.mjs")"');
    expect(SCRIPT).toContain('node "$NODE_PROBE" "$NODE_BUNDLED_PROVIDERS_DIR" "${NATIVE_TARGETS[@]}"');
    const smoke = lineOf('if [ "$RUN_SMOKE" = "true" ]');
    const probe = lineOf('node "$NODE_PROBE"');
    expect(probe).toBeGreaterThan(lineOf('tar -xzf "$OUT_DIR/$ARCHIVE" -C "$SMOKE_DIR" --strip-components=1'));
    expect(probe).toBeGreaterThan(smoke);
    expect(probe).toBeLessThan(lineOf("      node server.js"));
  });

  test("the payload script names no driver a bundled provider package declares, since the bundled step places each with its package", () => {
    // A published package declares no `dependencies`: its build carries its pure JavaScript drivers, and its native
    // drivers are `optionalDependencies` the bundled step installs beside it under providers/. A hand copy into the
    // payload's node_modules would ship a second copy no code loads.
    const drivers = bundledPackages(ROOT).flatMap(({ directory }) => {
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      return [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})];
    });
    expect(drivers.length).toBeGreaterThan(0);

    expect(drivers.filter((name) => SCRIPT.includes(`node_modules/${name}`))).toEqual([]);
  });
});
