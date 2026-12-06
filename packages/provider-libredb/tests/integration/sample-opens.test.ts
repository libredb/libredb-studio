/**
 * The package's built-in sample as Studio publishes it and the record opens it: a copy of the asset the manifest's
 * `sample` member names, as Studio's sample service copies it into the data directory (a plain copy of the bytes,
 * verified against the pin, opening nothing), then opened through the served record.
 *
 * Ported by title from Studio's tests/integration/seed/libredb-sample.test.ts at 1689df5c3, which copied the legacy
 * sample row's asset with Studio's sample service. Its five enablement cases (on by default, governance, the access
 * review, governance over an explicit true, the enabled providers) are rules of Studio's sample service, which hold for
 * a package's declared sample as for a row: Studio's tests/unit/seed/package-samples.test.ts holds every one of them on
 * a declared sample ("every rule of a table row runs on a declared sample ..."), so they have no case here.
 *
 * The asset is copied, never opened in place, so an open never writes a `.lock` sidecar into the tree.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { callContext, opened, query } from "../helpers/served";

const PACKAGE = path.resolve(import.meta.dir, "../..");
const sample = (manifestJson as unknown as ProviderManifest).engines[0]?.sample;
if (sample === undefined) throw new Error("The manifest states no sample.");
const ASSET = path.join(PACKAGE, ...sample.asset.split("/"));

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** The sample as Studio publishes it: the asset copied to its file name in a data directory of its own. */
function seededSample(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "libredb-sample-opens-"));
  temporaryDirectories.push(directory);
  const file = path.join(directory, sample?.fileName ?? "");
  copyFileSync(ASSET, file);
  return file;
}

describe("the LibreDB sample", () => {
  test("the copy opens with all three lenses, and leaves no lock beside it once closed", async () => {
    const file = seededSample();
    const bytes = readFileSync(file);
    expect(bytes.length).toBe(sample.bytes);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(sample.sha256);
    expect(readdirSync(path.dirname(file))).toEqual([sample.fileName]);

    const { provider, handle } = await opened(file);
    try {
      const tree = provider.objects?.tree;
      if (tree === undefined) throw new Error("the record serves no tree");
      const listed = async (kind: string) => {
        const answer = await tree(handle, { action: "list", container: [], kind }, callContext());
        if (!("objects" in answer)) throw new Error("the tree's list answered no objects");
        return answer.objects.map(({ name }) => name);
      };
      // The relational lens's table and the document lens's collection, from the file's catalog.
      expect(await listed("table")).toContain("users:*");
      expect(await listed("collection")).toContain("articles:*");
      // The raw key-value lens.
      expect((await query(provider, handle, "prefix config:")).rows.map((row) => row.key)).toEqual([
        "config:locale",
        "config:theme",
      ]);
    } finally {
      await provider.close(handle, callContext());
    }
    expect(existsSync(`${file}.lock`)).toBe(false);
  });
});
