/**
 * No document states how many engines Studio serves.
 *
 * The engines are the type ids the bundled provider packages' manifests declare, and the one document that lists them
 * is docs/DATABASE_PROVIDERS.md, which `bun run providers:docs` writes from those manifests. A count written anywhere
 * else goes stale the day a package is added or removed, and nothing tells its reader, so a document names the list
 * instead of counting it.
 *
 * A document is a tracked Markdown or HTML file. The matcher reads English: a number of two or more digits, or an
 * English number word from ten up, before "engines", "database engines" or "drivers", across a line break too. The
 * translated READMEs are held by the deletion of their count sentences and by their translation-lag banner, which says
 * README.md wins, not by this matcher.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { trackedFiles } from "../helpers/repo-text-scope";

const ROOT = resolve(import.meta.dir, "../..");

/** The generated provider list states the count it computes from the manifests, so it is the one place one may stand. */
const GENERATED_LIST = "docs/DATABASE_PROVIDERS.md";

/**
 * Documents that still state a count and are corrected by a later change of the documents pass, each with that
 * change's subject. The list only shrinks: an entry whose document states no count any more fails the second test.
 */
const NOT_YET_CORRECTED: Readonly<Record<string, string>> = {
  "docs/AGENT_DATA_FLOW.md": "the agent documents",
  "docs/AGENT_DEMO.md": "the agent documents",
  "docs/AGENT_GUIDE.md": "the agent documents",
  "charts/libredb-studio/README.md": "the chart README and its operator copy",
  "operator/helm-charts/libredb-studio/README.md": "the chart README and its operator copy",
  "deploy/aws/listing/description.md": "the store listings",
  "deploy/aws/listing/listing-fields.md": "the store listings",
  "deploy/azure/listing/description.html": "the store listings",
  "deploy/azure/listing/listing-fields.md": "the store listings",
  "deploy/digitalocean/assets/description-long.md": "the store listings",
  "deploy/railway/TEMPLATE_OVERVIEW.md": "the store listings",
  "deploy/rancher/CATALOG_LISTING.md": "the store listings",
  "deploy/rancher/E2E_VALIDATION_TASK.md": "the store listings",
  "deploy/rancher/app-readme.md": "the store listings",
  "deploy/rancher/pcsc-listing.html": "the store listings",
  "packaging/aur/README.md": "the packaging documents",
};

const NUMBER_WORD =
  "(?:ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:-(?:one|two|three|four|five|six|seven|eight|nine))?|hundred)";
const ENGINE_COUNT = new RegExp(`\\b(?:\\d{2,}\\+?|${NUMBER_WORD})\\s+(?:database\\s+)?(?:engines|drivers)\\b`, "gi");

/** Every engine count a text states. */
function engineCounts(text: string): string[] {
  return [...text.matchAll(ENGINE_COUNT)].map((match) => match[0].replace(/\s+/g, " "));
}

const documents = trackedFiles(ROOT).filter((path) => /\.(md|html)$/.test(path) && path !== GENERATED_LIST);
const counted = new Map(documents.map((path) => [path, engineCounts(readFileSync(resolve(ROOT, path), "utf8"))]));

describe("no engine count in documents", () => {
  test("the matcher reads a count in digits or words, across a line break, and nothing else", () => {
    expect(engineCounts("Forty-two engines share one interface.")).toEqual(["Forty-two engines"]);
    expect(engineCounts("one of 44\ndatabase engines, 40+ drivers")).toEqual(["44 database engines", "40+ drivers"]);
    expect(engineCounts("the engines, nine engines, 2 drivers, 42 tests, forty-two")).toEqual([]);
  });

  test("no tracked document outside the generated list states a number of engines", () => {
    const found = [...counted]
      .filter(([path, counts]) => counts.length > 0 && !(path in NOT_YET_CORRECTED))
      .map(([path, counts]) => `${path}: ${counts.join(", ")}`);
    expect(found, `name ${GENERATED_LIST} instead of counting the engines`).toEqual([]);
  });

  test("every document not yet corrected still states a count", () => {
    const stale = Object.keys(NOT_YET_CORRECTED).filter((path) => (counted.get(path) ?? []).length === 0);
    expect(stale, "remove these entries from NOT_YET_CORRECTED").toEqual([]);
  });
});
