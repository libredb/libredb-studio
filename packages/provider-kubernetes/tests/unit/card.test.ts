/**
 * kubectl's recommendation card as the manifest states it (`statementLanguageData.agent.card`), the resources card the
 * usage reading's workflow offers, and the package's check of it (`kubectlResourcesCardCheck`), held by the SDK kit's
 * `checkAgentCard`, which reads the card's values and calls the check as Studio's host does.
 *
 * The titles of Studio's legacy kubectl-tools test that state a fact of the card keep their titles: a container under a
 * custom resource's owner kind is accepted, an empty owner kind and a value that is not a quantity are refused, and an
 * index card is not kubectl's. Recording the card, its evidence check against the run's ledger and the words Studio
 * shows stay Studio's agent mode (the case table names each home).
 *
 * tests/fixtures/legacy-readings.json holds the legacy card's tool description and its recorded sentence, written by
 * the lane's generator from Studio's tree (readings.test.ts says how); the resume sentence and the timeline's words
 * were private functions of Studio's agent and timeline, so they are written out here as those functions wrote them.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { compileManifestValidator, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import { checkAgentCard } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import record from "../../src/index";
import legacy from "../fixtures/legacy-readings.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const card = manifest.engines[0]?.statementLanguageData?.agent?.card;

/** A resources card as the legacy card tests wrote one, less change, rationale and evidence, which Studio holds. */
const RESOURCES = {
  namespace: "shop",
  ownerKind: "Deployment",
  ownerName: "web",
  container: "web",
  current: { requests: { cpu: "500m", memory: "256Mi" }, limits: { cpu: "1", memory: "512Mi" } },
  proposed: { requests: { cpu: "150m", memory: "128Mi" }, limits: { cpu: "500m", memory: "256Mi" } },
};

const check = (candidate: unknown) => checkAgentCard(record, { engine: "kubernetes", candidate });

describe("the resources card", () => {
  test("the card passes the SDK kit's check", () => {
    expect(card).toMatchObject({ change: "resources", reading: "usage", check: "kubectlResourcesCardCheck" });
    expect(check(RESOURCES)).toEqual({ kind: "checked", check: { accepted: true } });
    // A container that sets neither request nor limit writes none.
    const unset = { ...RESOURCES, current: { requests: {}, limits: {} } };
    expect(check(unset)).toEqual({ kind: "checked", check: { accepted: true } });
  });

  test("a quantity the package cannot read is refused by its code", () => {
    const sentence = "That value is not a Kubernetes quantity, such as 250m, 0.5, 512Mi or 1Gi.";
    const refused = check({
      ...RESOURCES,
      current: { requests: { cpu: "1.5.0", memory: "256Mi" }, limits: { cpu: "1" } },
      proposed: { requests: { cpu: "150m" }, limits: { memory: "lots" } },
    });
    expect(refused).toEqual({
      kind: "checked",
      check: {
        accepted: false,
        refusals: [
          { refusal: { code: "not-a-quantity", sentence }, field: "current.requests.cpu" },
          { refusal: { code: "not-a-quantity", sentence }, field: "proposed.limits.memory" },
        ],
      },
    });
  });

  test("the card's words are the legacy card's, filled as legacy filled them", () => {
    if (card === undefined) throw new Error("The language data states no card.");
    const values: Readonly<Record<string, string>> = {
      ...legacy.card.values,
      // Studio's one rule writes a group of leaves: each leaf as its name and its value, an unwritten one as unset.
      "current.requests": "cpu 500m, memory unset",
      "proposed.requests": "cpu 150m, memory unset",
      "current.limits": "unset",
      "proposed.limits": "unset",
    };
    const filled = (parts: string | readonly (string | { readonly fill: string })[]) =>
      typeof parts === "string"
        ? parts
        : parts.map((part) => (typeof part === "string" ? part : values[part.fill])).join("");
    expect(filled(card.tool.description)).toBe(legacy.card.tool as string);
    expect(filled(card.text.recorded)).toBe(legacy.card.recorded as string);
    // describePriorRecommendation in Studio's src/lib/agent/investigation.ts at be78fb0d1.
    expect(filled(card.text.priorProgress)).toBe(
      "New requests and limits for container app of Deployment/web were already recommended and are recorded. Do not propose them a second time.",
    );
    // describeRecommendation in Studio's src/components/agent/timeline.ts at be78fb0d1: its headline, the caveat its
    // detail wrote after the rationale, and the quoted change.
    expect([filled(card.timeline.headline), filled(card.timeline.caveat), filled(card.timeline.quoted)]).toEqual([
      "Resources recommended",
      "Not applied: nothing here changes the cluster.",
      "Deployment/web, container app: requests cpu 500m, memory unset to cpu 150m, memory unset; limits unset to unset",
    ]);
  });

  test("a card naming no stated reading is refused by the validator", () => {
    const schema = readFileSync(Bun.resolveSync("@libredb/provider-sdk/manifest.schema.json", import.meta.dir));
    const draft = structuredClone(manifestJson) as unknown as { engines: { statementLanguageData: Json }[] };
    draft.engines[0].statementLanguageData.agent.card.reading = "pods";
    const verdict = compileManifestValidator(schema).validate(draft);
    expect(verdict.admitted).toBe(false);
    expect(
      verdict.admitted ? [] : verdict.refusals.map((refusal) => ("rule" in refusal ? refusal.rule : "")),
    ).toContain("agent-card-reading-not-stated");
  });

  test("a container under a custom resource's owner kind, as inspect_usage reports it, is recorded", () => {
    expect(check({ ...RESOURCES, ownerKind: "Cluster", ownerName: "pg" })).toEqual({
      kind: "checked",
      check: { accepted: true },
    });
  });

  test("an empty owner kind is invalid input", () => {
    expect(check({ ...RESOURCES, ownerKind: "" })).toMatchObject({ kind: "values-refused" });
  });

  test.each(["250 millicores", "1.5.0", "", "-"])("a quantity that is not one (%s) is invalid input", (quantity) => {
    const proposed = { requests: { cpu: quantity, memory: "128Mi" }, limits: { cpu: "500m", memory: "256Mi" } };
    const read = check({ ...RESOURCES, proposed });
    // The empty text is no value of the card's fields, which Studio refuses before the check.
    if (quantity === "") expect(read).toMatchObject({ kind: "values-refused" });
    else expect(read).toMatchObject({ kind: "checked", check: { accepted: false } });
  });

  test("an index card is not offered on kubectl: change index is invalid input", () => {
    // The card's change word is resources, and a call's change is Studio's to hold to it; an index statement is no
    // field of the card.
    expect(card?.change).toBe("resources");
    expect(check({ ...RESOURCES, statement: "CREATE INDEX ix ON orders (customer_id)" })).toMatchObject({
      kind: "values-refused",
    });
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest a case bends before it is validated.
type Json = Record<string, any>;
