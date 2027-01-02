/** A bundled providers directory of two packages a real start can admit, for a test that starts one over a saved choice. */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { rawManifest } from "./package-catalog";
import { lockEntryOf, writeArtifact, writeLock } from "./provider-artifacts";

/** Writes a providers directory of two packages under `scratch`, each of which leaves a file as its code runs. */
export function twoPackages(scratch: string) {
  const directory = path.join(scratch, `providers-${randomUUID()}`);
  fs.mkdirSync(directory);
  const packages = ["chosen", "left"].map((word) => {
    const id = `acme${word}${randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const manifest = rawManifest(id);
    const entry = "dist/index.mjs";
    (manifest.runtime as Record<string, unknown>).entry = entry;
    const mark = path.join(scratch, `ran-${id}`);
    const source = [
      `process.getBuiltinModule("node:fs").writeFileSync(${JSON.stringify(mark)}, "");`,
      "const f = () => {};",
      `export default { contract: "0.1", manifest: ${JSON.stringify(manifest)}, impl: { open: f, close: f, health: f, console: { execute: f }, monitoring: { panel: f } } };`,
    ].join("\n");
    const files = { "libredb-provider.json": JSON.stringify(manifest), [entry]: source };
    const pkg = { name: `@acme/provider-${id}`, version: "1.0.0", engines: [id], entry, files };
    writeArtifact(directory, pkg);
    return { id, name: pkg.name, entry: lockEntryOf(directory, pkg), ran: () => fs.existsSync(mark) };
  });
  writeLock(
    directory,
    packages.map(({ entry }) => entry),
  );
  const [chosen, left] = packages as [(typeof packages)[number], (typeof packages)[number]];
  return { directory, chosen, left };
}
