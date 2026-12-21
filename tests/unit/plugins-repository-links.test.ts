/**
 * Every link to a file or directory of the plugins repository (https://github.com/libredb/libredb-studio-plugins) in a
 * tracked file names the release tag of the version Studio pins of that package, so a reader sees the code Studio
 * runs, and a pin bump fails here until the links move with it.
 *
 * The plugins repository tags each release `<package name>@<version>`. A `blob` or `tree` URL's ref must be such a
 * tag, its package one Studio pins (the SDK in the root package.json, a provider in the bundled list
 * `distribution/bundled/package.json`, read through `bundledPackages`), and its version that pin. A branch, a commit or
 * any other ref is refused, naming the file and the line. Where the cited path sits at that tag is not read here: the
 * lane that moves a pin checks each cited path at the new tag.
 *
 * One closed list holds the files that plant refused links as the inputs of what they test, each with its reason, and
 * a test fails on an entry that no longer holds a finding, so the list only shrinks.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bundledPackages } from "../../scripts/bundled-set.mjs";
import { trackedFiles } from "../helpers/repo-text-scope";

const ROOT = resolve(import.meta.dir, "../..");

/** The SDK's npm name, pinned in the root package.json. */
const SDK_NAME = "@libredb/provider-sdk";

/** A `blob` or `tree` URL of the plugins repository; the first group is everything after `blob/` or `tree/`. */
const PLUGINS_URL = /https:\/\/github\.com\/libredb\/libredb-studio-plugins\/(?:blob|tree)\/([^\s)`"'<>\]]+)/g;

/** A release tag at the start of a ref and path: the package name, then its version up to the next `/` or the end. */
const RELEASE_TAG = /^(@libredb\/provider-[a-z0-9][a-z0-9-]*)@([^/]+)(?:\/|$)/;

/** Files that plant refused links as the inputs of what they test. */
const PLANTED: Readonly<Record<string, string>> = {
  "tests/unit/security-check.test.ts":
    "plants a branch name and a commit as the SDK links the posture check must refuse",
};

/** One refused link. */
interface Finding {
  readonly path: string;
  readonly line: number;
  readonly reason: string;
}

/** The refused plugins repository links of `text`, read from `path`, against Studio's pins by package name. */
function pluginsLinkFindings(path: string, text: string, pins: ReadonlyMap<string, string>): Finding[] {
  const findings: Finding[] = [];
  text.split("\n").forEach((content, index) => {
    for (const match of content.matchAll(PLUGINS_URL)) {
      const rest = match[1];
      const tag = RELEASE_TAG.exec(rest);
      const line = index + 1;
      if (tag === null) {
        findings.push({ path, line, reason: `${match[0]} names the ref ${rest.split("/")[0]}, not a release tag` });
        continue;
      }
      const [, name, version] = tag;
      const pin = pins.get(name);
      if (pin === undefined)
        findings.push({ path, line, reason: `${match[0]} names ${name}, which Studio pins nowhere` });
      else if (pin !== version)
        findings.push({ path, line, reason: `${match[0]} names ${name}@${version}, and Studio pins ${name}@${pin}` });
    }
  });
  return findings;
}

/** Studio's pins: the SDK from the root package.json, each provider from the bundled list. */
function studioPins(): Map<string, string> {
  const manifest: { dependencies: Record<string, string> } = JSON.parse(
    readFileSync(resolve(ROOT, "package.json"), "utf8"),
  );
  const sdk = manifest.dependencies[SDK_NAME];
  if (sdk === undefined) throw new Error(`package.json pins no ${SDK_NAME}`);
  return new Map([
    [SDK_NAME, sdk],
    ...bundledPackages(ROOT).map(({ name, version }): [string, string] => [name, version]),
  ]);
}

let cached: Finding[] | undefined;
function allFindings(): Finding[] {
  if (cached === undefined) {
    const pins = studioPins();
    cached = trackedFiles(ROOT)
      .filter((path) => !path.startsWith("distribution/bundled/node_modules/"))
      .flatMap((path) => {
        const text = readFileSync(resolve(ROOT, path), "utf8");
        return text.includes("libredb-studio-plugins/") ? pluginsLinkFindings(path, text, pins) : [];
      });
  }
  return cached;
}

describe("plugins repository links follow Studio's pins", () => {
  const PINS = new Map([
    [SDK_NAME, "9.8.7"],
    ["@libredb/provider-quokka", "1.2.3"],
  ]);
  const BASE = "https://github.com/libredb/libredb-studio-plugins";

  test("a link at the release tag of the pinned version passes, blob or tree", () => {
    const text = [
      `See [the contract](${BASE}/blob/@libredb/provider-sdk@9.8.7/sdk/CONTRACT.md#9-errors).`,
      `The SDK's source (${BASE}/tree/@libredb/provider-sdk@9.8.7/sdk) and the bare tag ${BASE}/tree/@libredb/provider-quokka@1.2.3`,
      `\`${BASE}/blob/@libredb/provider-quokka@1.2.3/providers/quokka/docs/quokka.md\``,
    ].join("\n");
    expect(pluginsLinkFindings("planted.md", text, PINS)).toEqual([]);
  });

  test("a branch, a commit, another version and an unpinned package are each refused by file and line", () => {
    const text = [
      `${BASE}/blob/main/sdk/README.md`,
      "nothing here",
      `${BASE}/blob/3b19c8c1d3eddca958fbb396153101f1a6a1d76c/sdk/CONTRACT.md`,
      `${BASE}/blob/@libredb/provider-quokka@1.2.2/providers/quokka/README.md`,
      `${BASE}/tree/@libredb/provider-dingo@1.0.0/providers/dingo`,
    ].join("\n");
    expect(pluginsLinkFindings("planted.md", text, PINS)).toEqual([
      { path: "planted.md", line: 1, reason: `${BASE}/blob/main/sdk/README.md names the ref main, not a release tag` },
      {
        path: "planted.md",
        line: 3,
        reason: `${BASE}/blob/3b19c8c1d3eddca958fbb396153101f1a6a1d76c/sdk/CONTRACT.md names the ref 3b19c8c1d3eddca958fbb396153101f1a6a1d76c, not a release tag`,
      },
      {
        path: "planted.md",
        line: 4,
        reason: `${BASE}/blob/@libredb/provider-quokka@1.2.2/providers/quokka/README.md names @libredb/provider-quokka@1.2.2, and Studio pins @libredb/provider-quokka@1.2.3`,
      },
      {
        path: "planted.md",
        line: 5,
        reason: `${BASE}/tree/@libredb/provider-dingo@1.0.0/providers/dingo names @libredb/provider-dingo, which Studio pins nowhere`,
      },
    ]);
  });

  test("no tracked file links the plugins repository at a ref other than the release tag Studio pins", () => {
    const refused = allFindings()
      .filter((finding) => !Object.hasOwn(PLANTED, finding.path))
      .map((finding) => `${finding.path}:${finding.line} ${finding.reason}`);
    expect(refused, "cite the release tag `<package>@<pin>` and check the path exists at that tag").toEqual([]);
  }, 120_000);

  test("every entry of PLANTED still holds a finding", () => {
    const all = allFindings();
    const stale = Object.keys(PLANTED).filter((path) => !all.some((finding) => finding.path === path));
    expect(stale, "remove each entry that no longer holds a finding").toEqual([]);
  }, 120_000);
});
