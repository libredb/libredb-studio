/**
 * Every link to a file or directory of the plugins repository (https://github.com/libredb/libredb-studio-plugins) in a
 * tracked file names its `main` branch and no version, so a pin bump rewrites no link. The links named the release tag
 * of Studio's pin before, and each bump then changed comments and pages that went on saying the same.
 *
 * A tag a script computes from the pin passes, since nobody has to move it: `SDK_EVIDENCE` of
 * scripts/security-check.mjs names the SDK's tests at the version Studio runs. A written release tag, a commit and
 * every other branch are refused, naming the file and the line. Whether the cited path is still on `main` is not read
 * here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { trackedFiles } from "../helpers/repo-text-scope";

const ROOT = resolve(import.meta.dir, "../..");

/**
 * A URL of a file or directory of the plugins repository, with or without its scheme; the first group is the ref and
 * everything after it. A release page is not read: it tells what one version brought, which no bump changes.
 */
const PLUGINS_URL =
  /(?:https?:\/\/)?(?:github\.com\/libredb\/libredb-studio-plugins\/(?:blob|tree|raw|blame)|raw\.githubusercontent\.com\/libredb\/libredb-studio-plugins)\/([^\s)`"'<>\]]+)/gi;

/** A ref no bump has to rewrite: `main`, or a release tag a template computes, the whole of it or its version. */
const LASTING_REF = /^(?:main(?:[/?#]|[.,;:]?$)|(?:@libredb\/provider-[a-z0-9-]+@)?\$\{)/;

/** The refused links of `text`, read from `path`, each as `<path>:<line> <link>`. */
function refusedLinks(path: string, text: string): string[] {
  return text
    .split("\n")
    .flatMap((content, index) =>
      [...content.matchAll(PLUGINS_URL)]
        .filter(([, rest]) => !LASTING_REF.test(rest))
        .map(([link]) => `${path}:${index + 1} ${link}`),
    );
}

describe("plugins repository links name no version", () => {
  const BASE = "https://github.com/libredb/libredb-studio-plugins";

  test("a link at main passes, blob or tree, and so does a tag computed from the pin", () => {
    const text = [
      `See [the contract](${BASE}/blob/main/sdk/CONTRACT.md#9-errors).`,
      `The SDK's source (${BASE}/tree/main/sdk) and the branch itself ${BASE}/tree/main`,
      `The branch at the end of a sentence, ${BASE}/tree/main, and its readme: ${BASE}/tree/main#readme.`,
      `\`${BASE}/blob/@libredb/provider-sdk@\${SDK_PIN}/sdk/tests\``,
      `\`${BASE}/blob/\${TAG}/sdk/tests/net/tls.test.ts\``,
    ].join("\n");
    expect(refusedLinks("planted.md", text)).toEqual([]);
  });

  test("a release tag, a commit and another branch are each refused by file and line", () => {
    const refused = [
      `${BASE}/blob/@libredb/provider-quokka@1.2.3/providers/quokka/README.md`,
      `${BASE}/tree/@libredb/provider-sdk@9.8.7/sdk`,
      `${BASE}/blob/3b19c8c1d3eddca958fbb396153101f1a6a1d76c/sdk/CONTRACT.md`,
      `${BASE}/blob/maintenance/sdk/README.md`,
      `${BASE}/raw/@libredb/provider-quokka@1.2.3/providers/quokka/README.md`,
      `${BASE.replace("github.com", "raw.githubusercontent.com")}/@libredb/provider-quokka@1.2.3/README.md`,
      `${BASE.replace("https://", "")}/blob/@libredb/provider-quokka@1.2.3/providers/quokka/README.md`,
    ];
    expect(refusedLinks("planted.md", ["nothing here", ...refused].join("\n"))).toEqual(
      refused.map((link, index) => `planted.md:${index + 2} ${link}`),
    );
  });

  test("no tracked file links the plugins repository at a ref a bump would have to rewrite", () => {
    const refused = trackedFiles(ROOT)
      .filter((path) => !path.startsWith("distribution/bundled/node_modules/"))
      .flatMap((path) => refusedLinks(path, readFileSync(resolve(ROOT, path), "utf8")));
    expect(refused, "link the file on `main`, or compute the tag from the pin").toEqual([]);
  }, 120_000);
});
