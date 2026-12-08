/**
 * Holds what `VisualExplain` draws for each of four planted plans (tests/fixtures/plan-view/planted-plans.json: neutral
 * plans written by hand, naming no engine) to the markup golden written once from the view as it was before its
 * comments were edited (planted-plans.dom.json beside it), and what it draws for every case of every explain format to
 * the markup golden written from the view as it was before the plan's drawing became one neutral tree (#3255): a
 * characterisation test, so a change to any tab of any case, or to the plan the AI tab sends, fails here. Each format's
 * case is drawn from the neutral plan its golden holds, the plan its format's strategy answers for the case (held to the
 * strategy by tests/unit/lib/explain/plan-goldens.test.ts), so the view draws every format from that plan alone. The
 * goldens and how they are rewritten are described in tests/helpers/plan-goldens.ts.
 */
import "../setup-dom";
import "../helpers/mock-sonner";
import "../helpers/mock-navigation";

import path from "node:path";
import React from "react";
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { VisualExplain } from "@/components/VisualExplain";
import type { Plan } from "@libredb/provider-sdk/plan";
import { EXPLAIN_FORMATS } from "@/lib/explain";
import {
  type DrawnCase,
  domGoldenPath,
  type FormatDomGolden,
  type FormatGolden,
  goldenPath,
  readGoldenFile,
  WRITING_GOLDENS,
  writeGoldenFile,
} from "../helpers/plan-goldens";

/** The folder of the plan view's planted plans and their markup golden. */
const PLAN_VIEW_FIXTURES = path.resolve(import.meta.dir, "..", "fixtures", "plan-view");

/** The planted plans: four neutral plans written by hand, naming no engine, each a case of the view's drawing. */
const PLANTED_PLANS = path.join(PLAN_VIEW_FIXTURES, "planted-plans.json");

/** Each planted plan's drawing, written by `PLAN_GOLDENS=write` from the view as it is and compared otherwise. */
const PLANTED_PLANS_DOM = path.join(PLAN_VIEW_FIXTURES, "planted-plans.dom.json");

/** The labels the view's tab strip can show; a case's drawing records the ones its strip holds. */
const TAB_LABELS = ["insights", "AI Explain", "tree", "raw"] as const;

/** The sentence the AI request's stand-in answers with, so the tab settles on its error and the next case starts clean. */
const AI_REFUSAL = "golden stand-in refusal";

let originalFetch: typeof globalThis.fetch;
let aiBodies: string[] = [];

beforeAll(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = mock((_url: unknown, init?: { body?: string }) => {
    aiBodies.push(init?.body ?? "");
    return Promise.resolve({ ok: false, body: null, json: () => Promise.resolve({ error: AI_REFUSAL }) });
  }) as unknown as typeof globalThis.fetch;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

/**
 * `markup` with each icon held by its classes alone: an icon's paths are the icon library's drawing, and its classes
 * name the icon and its tint, which is what the view chooses.
 */
function heldMarkup(markup: string): string {
  return markup.replace(/<svg\b[^>]*?\bclass="([^"]*)"[^>]*>[\s\S]*?<\/svg>/g, '<svg class="$1"></svg>');
}

/**
 * One case's neutral plan, drawn: the label of the tab the view opens on (its markup where the view shows no tab strip),
 * each tab's markup by its label, and the plan the AI tab sends.
 */
async function draw(plan: Plan | null): Promise<Omit<DrawnCase, "name">> {
  aiBodies = [];
  const view = render(<VisualExplain plan={plan} query="SELECT 1" />);
  try {
    const initial = heldMarkup(view.container.innerHTML);
    const tabs: Record<string, string> = {};
    let aiPlan: unknown;
    for (const label of TAB_LABELS) {
      const tab = view.queryByRole("button", { name: label });
      if (tab === null) continue;
      fireEvent.click(tab);
      tabs[label] = heldMarkup(view.container.innerHTML);
      if (label !== "AI Explain") continue;
      fireEvent.click(view.getByRole("button", { name: "Analyze with AI" }));
      await waitFor(() => expect(view.queryByText(AI_REFUSAL)).not.toBeNull());
      expect(aiBodies).toHaveLength(1);
      aiPlan = (JSON.parse(aiBodies[0]) as { explainPlan?: unknown }).explainPlan;
    }
    const opens = Object.keys(tabs).find((label) => tabs[label] === initial) ?? initial;
    return aiPlan === undefined ? { opens, tabs } : { opens, tabs, aiPlan };
  } finally {
    view.unmount();
    cleanup();
  }
}

describe("the plan view goldens", () => {
  test("the view draws each planted plan as its markup golden holds", async () => {
    const planted = readGoldenFile<{ cases: readonly { name: string; plan: Plan }[] }>(PLANTED_PLANS);
    const drawn: DrawnCase[] = [];
    for (const plantedCase of planted.cases) drawn.push({ name: plantedCase.name, ...(await draw(plantedCase.plan)) });
    const answered = JSON.parse(JSON.stringify({ cases: drawn })) as { cases: DrawnCase[] };
    if (WRITING_GOLDENS) writeGoldenFile(PLANTED_PLANS_DOM, answered);
    expect(answered).toEqual(readGoldenFile<{ cases: DrawnCase[] }>(PLANTED_PLANS_DOM));
  }, 120_000);

  test.each([...EXPLAIN_FORMATS])(
    "%s draws each case as its markup golden holds",
    async (format) => {
      const golden = readGoldenFile<FormatGolden>(goldenPath(format));
      const drawn: DrawnCase[] = [];
      for (const planCase of golden.plans) {
        if (planCase.plan === undefined) throw new Error(`${format}: the case "${planCase.name}" holds no plan`);
        drawn.push({ name: planCase.name, ...(await draw(planCase.plan as Plan | null)) });
      }
      const answered = JSON.parse(JSON.stringify({ format, cases: drawn })) as FormatDomGolden;
      if (WRITING_GOLDENS) writeGoldenFile(domGoldenPath(format), answered);
      const held = readGoldenFile<FormatDomGolden>(domGoldenPath(format));
      expect(answered).toEqual(held);
    },
    120_000,
  );
});
