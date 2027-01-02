/**
 * Unit test for the provider packages of the desktop AppImage: they ship with the bytes their lock pins.
 *
 * linuxdeploy writes a run path into the ELF files it finds in the AppDir, the native files of the bundled provider
 * packages included, and providers.lock.json pins every byte of a package. Measured on the released 2.9.0 x64 AppImage
 * under Xvfb: the server refused 3 of its 79 packages at start with PROVIDER_DIGEST_MISMATCH, the three whose native
 * files linuxdeploy had changed, so their engines could not be used there. The .deb of the same release, which
 * linuxdeploy never touches, holds them as they were staged.
 *
 * Asserted as text, as `desktop-appimage-host-libs.test.ts` does, because a real AppImage build is out of reach in a
 * unit test; the runtime proof is the smoke step itself, which the Flatpak Smoke workflow runs on every change to the
 * script.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRefusal } from "@/lib/provider-host/lock-refusals";
import { PROVIDER_REFUSAL_CODES } from "@/lib/provider-host/provider-refusals";

const script = readFileSync(join(import.meta.dir, "../../scripts/build-desktop-appimage.sh"), "utf8");
const EXTRACT = '(cd "$PERM_DIR" && "$BUILT" --appimage-extract > /dev/null)';
const RESTORE = 'cp -R "$STAGE_PAYLOAD/providers" "$APPDIR_PROVIDERS"';

describe("the AppImage ships the provider packages as they were staged", () => {
  test("the staged directory replaces the bundler's copy whole, so no changed file is left in it", () => {
    expect(script).toContain(`\n  rm -rf "$APPDIR_PROVIDERS"\n  ${RESTORE}\n`);
  });

  test("it is put back after the bundler's image is extracted, and before its modes are read and it is repacked", () => {
    const restored = script.indexOf(RESTORE);
    expect(restored).toBeGreaterThan(script.indexOf(EXTRACT));
    expect(restored).toBeLessThan(script.indexOf('check-appimage-perms.mjs" "$PERM_DIR/squashfs-root"'));
    expect(restored).toBeLessThan(script.indexOf("mksquashfs"));
  });
});

describe("the smoke step fails on a provider package the server refuses", () => {
  const check =
    /if grep -E '([^']+)' "\$WORK_DIR\/server\.log" >&2; then\n {4}echo "Smoke test FAILED: [^"]+" >&2\n {4}exit 1\n {2}fi/.exec(
      script,
    );

  test("the server's log is read once the server is ready", () => {
    expect(check).not.toBeNull();
    expect(check!.index).toBeGreaterThan(script.indexOf('echo "==> Smoke: /api/db/health returned 200"'));
  });

  test("its pattern finds the sentence of every refusal, and no line of a start without one", () => {
    const refused = new RegExp(check![1]!);
    const pkg = { name: "@acme/provider-native", version: "1.0.0" };
    const { sentence } = packageRefusal(pkg, { code: "PROVIDER_DIGEST_MISMATCH", rule: "digest-differs" });
    expect(`[WARN ] [2027-01-02T06:56:47.652Z] {route=provider-boot} ${sentence}`).toMatch(refused);
    for (const code of PROVIDER_REFUSAL_CODES) expect(`${code}: @acme/provider-native 1.0.0: why`).toMatch(refused);
    for (const line of [
      "[INFO ] {route=provider-boot, package=@acme/provider-native 1.0.0, engines=acme} A provider package was admitted",
      "[INFO ] {route=providers-directory} No operator providers directory is set for this process",
      "[INFO ] {variable=STORAGE_PROVIDER, source=env} The store is sqlite",
    ]) {
      expect(line).not.toMatch(refused);
    }
  });
});
