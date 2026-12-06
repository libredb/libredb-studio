/**
 * What a resumed run is told of a stored card of a word an earlier Studio's own card recorded, `resources` or
 * `document-index` (`declaredCardPriorProgress` in src/lib/agent/languages/declared-card.ts): Studio's own cards are the
 * statement card's two words, so such a card is read as any stored card is, by the card an installed package declares
 * for its word, and in Studio's sentence naming the word where no installed card reads it.
 *
 * One planted package, `acme-stored-card`, is written into a scratch providers directory and admitted by Studio's boot
 * admission (tests/helpers/package-session-fixture.ts), as declared-card.test.ts admits its own: its engine states the
 * planted language `acmestoredcard` of `acmereadCardData` (tests/helpers/declared-agent-language.ts) with a card of the
 * word `resources` reading the members a stored resources card holds. Paths are built with `path.join` and no file
 * mode, link or line ending is read, so every platform takes the same steps; no case awaits a timer.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AgentRecommendationCard } from "@libredb/provider-sdk/manifest";
import { declaredCardPriorProgress } from "@/lib/agent/languages/declared-card";
import type { AgentRunEvent } from "@/lib/agent/types";
import { clearProviderCache } from "@/lib/db/factory";
import { createHostCore } from "@/lib/provider-host/core/host-core";
import { forgetHostCore, installHostCore } from "@/lib/provider-host/instance";
import { acmereadCard, acmereadCardData } from "../../../helpers/declared-agent-language";
import { admittedManifest, declaredLanguageSha256, withStatementLanguageData } from "../../../helpers/package-catalog";
import { admitSessionPackages } from "../../../helpers/package-session-fixture";
import { removeScratch, scratchDirectory } from "../../../helpers/provider-artifacts";

beforeAll(() => installHostCore(createHostCore(), "test"));
afterAll(forgetHostCore);

const text = (name: string, required: boolean, maxLength: number) =>
  ({ name, kind: "text", required, maxLength }) as const;
const quantities = (name: string) =>
  ({ name, kind: "group", fields: [text("cpu", false, 32), text("memory", false, 32)] }) as const;
const side = (name: string) =>
  ({ name, kind: "group", fields: [quantities("requests"), quantities("limits")] }) as const;

/** A planted card of the word `resources` reading the members a stored resources card holds. */
const CARD: AgentRecommendationCard = {
  ...acmereadCard(),
  change: "resources",
  fields: [
    text("namespace", true, 1024),
    text("ownerKind", true, 1024),
    text("ownerName", true, 1024),
    text("container", true, 1024),
    side("current"),
    side("proposed"),
  ],
  text: {
    recorded: ["Recorded new sizes for ", { fill: "container" }, "."],
    priorProgress: [
      "New sizes for ",
      { fill: "container" },
      " of ",
      { fill: "ownerKind" },
      "/",
      { fill: "ownerName" },
      " in ",
      { fill: "namespace" },
      " were already recommended.",
    ],
  },
  timeline: {
    headline: "Planted sizes recommended",
    caveat: "Not applied: nothing here changes the planted server.",
    quoted: [{ fill: "ownerKind" }, "/", { fill: "ownerName" }, ", container ", { fill: "container" }],
  },
};

/** The planted language, its engine, and the data it states: the gauge reading and the resources card. */
const LANGUAGE = "acmestoredcard";
const ENGINE = "acmestoredengine";
const DATA = acmereadCardData(LANGUAGE, "run_acmestoredcard_read", CARD);

/** The engine edit that states `DATA` and requests its language. */
const statesLanguage = (engine: Record<string, Record<string, unknown>>) => {
  engine.agent = { statementLanguage: DATA.name, overlay: { dialect: null, grounding: null } };
  withStatementLanguageData(engine as never, DATA);
};

const providers = scratchDirectory("studio-declared-card-stored-words-");
beforeAll(async () => {
  await admitSessionPackages(
    providers,
    [
      {
        name: "acme-stored-card",
        engine: ENGINE,
        honours: ["readOnly"],
        offered: ["agent.reading"],
        edit: statesLanguage,
      },
    ],
    {
      [ENGINE]: {
        agentExecution: true,
        readRootsRequired: false,
        deniedFileAccessRefusal: null,
        statementLanguage: DATA.name,
        languageSha256: declaredLanguageSha256(
          admittedManifest(ENGINE, statesLanguage, ["readOnly"], (manifest) => {
            (manifest.calls as Record<string, unknown>).agent = { reading: "offered" };
          }),
        ),
      },
    },
  );
});
afterAll(async () => {
  await clearProviderCache();
  removeScratch(providers);
});

type Recommendation = Extract<AgentRunEvent, { kind: "recommendation" }>;
const evidence = [{ source: "artifact" as const, correlationId: "corr-1" }] as const;

/** A resources card as an earlier Studio's own arm stored it. */
const LEGACY_RESOURCES = {
  kind: "recommendation",
  atMs: 1,
  change: "resources",
  namespace: "shop",
  ownerKind: "Deployment",
  ownerName: "web",
  container: "app",
  current: { requests: { cpu: "250m" }, limits: {} },
  proposed: { requests: { cpu: "100m", memory: "128Mi" }, limits: { memory: "256Mi" } },
  rationale: "The container uses a third of its request.",
  evidence,
} as unknown as Recommendation;

/** A document-index card as an earlier Studio's own arm stored it: its keys an object, its rationale optional. */
const LEGACY_DOCUMENT_INDEX = {
  kind: "recommendation",
  atMs: 2,
  change: "document-index",
  collection: "orders",
  database: "app",
  keys: { customer: 1, status: -1 },
  evidence,
} as unknown as Recommendation;

/** Studio's sentence for a stored card of the word `word` no installed card reads. */
const undeclared = (word: string) =>
  `A change was already recommended under the card ${word}, which its provider package no longer declares; it is recorded, so do not propose it a second time.`;

describe("a stored card of a word Studio's own cards no longer hold, told to a resumed run", () => {
  test("a stored resources card is told by the card an installed package declares for its word", () => {
    expect(declaredCardPriorProgress(LANGUAGE, LEGACY_RESOURCES)).toBe(
      "New sizes for app of Deployment/web in shop were already recommended.",
    );
  });

  test("a stored resources or document-index card no installed card reads is told in Studio's sentence naming the word", () => {
    expect(declaredCardPriorProgress(undefined, LEGACY_RESOURCES)).toBe(undeclared("resources"));
    expect(declaredCardPriorProgress(undefined, LEGACY_DOCUMENT_INDEX)).toBe(undeclared("document-index"));
    expect(declaredCardPriorProgress(LANGUAGE, LEGACY_DOCUMENT_INDEX)).toBe(undeclared("document-index"));

    // Studio's own statement card is read by its own arm, never by a declared card's.
    const index = {
      kind: "recommendation",
      atMs: 3,
      change: "index",
      statement: "CREATE INDEX ix ON orders (customer)",
      rationale: "The filtered column has no index.",
      evidence,
    } as unknown as Recommendation;
    expect(declaredCardPriorProgress(undefined, index)).toBeUndefined();
    expect(declaredCardPriorProgress(LANGUAGE, index)).toBeUndefined();
  });
});
