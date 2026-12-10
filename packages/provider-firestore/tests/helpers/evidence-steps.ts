/**
 * One step of the evidence plan (tests/live/firestore-evidence-plan.ts) against the served record, as Studio's
 * tests/live/firestore-evidence.ts ran it against the legacy provider when the captures were recorded: each step makes
 * the same reads in the same order, so a replay of a capture answers every request a step sends. A step whose answer is
 * not what the plan expects throws a sentence naming it.
 *
 * A statement runs as the console runs it for a package engine: the manifest honours no page, so the text is sent as
 * written, and the legacy query route's probe past the page wrote nothing on Firestore either, whose statement carries
 * its own bound.
 */
import { encodeLevelCursor } from "../../src/cursor";
import { type EvidenceStep, FIRESTORE_CONFORMANCE, gridShows } from "../live/firestore-evidence-plan";
import { assertObjectSurface } from "./object-surface";
import type { ServedProvider } from "./served";

/** Pages a `follow` scan reads at most. */
const FOLLOW_PAGES = 20;

const same = (a: readonly string[] | undefined, b: readonly string[]) => JSON.stringify(a ?? []) === JSON.stringify(b);

/** Runs `body`; when the step expects a refusal, the refusal must come and must hold the step's fragment. */
async function refusable(refused: string | undefined, fail: (what: string) => never, body: () => Promise<void>) {
  try {
    await body();
  } catch (error) {
    if (refused === undefined) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes(refused)) fail(`it was refused with "${message}", not with "${refused}"`);
    return;
  }
  if (refused !== undefined) fail("it was not refused");
}

/** One step against the served record; a step whose answer is not what the plan expects throws a sentence naming it. */
export async function runStep(provider: ServedProvider, step: EvidenceStep): Promise<void> {
  const fail = (what: string): never => {
    throw new Error(`step ${JSON.stringify(step)}: ${what}`);
  };
  switch (step.op) {
    case "connect":
      return refusable(step.refused, fail, async () => {
        await provider.connect();
        const warnings = (await provider.connectWarnings()).map((warning) => warning.message).join("\n");
        for (const words of step.warns ?? []) if (!warnings.includes(words)) fail(`no warning holds "${words}"`);
      });
    case "collections": {
      const ids = (await provider.listObjects([], "collection")).map((object) => object.path.at(-1) ?? "");
      if (!same(ids, step.ids)) fail(`the tree lists ${JSON.stringify(ids)}`);
      return;
    }
    case "count": {
      const counts = await provider.countObjects([]);
      if (JSON.stringify(counts.collection) !== JSON.stringify({ count: step.collections })) {
        fail(`the count is ${JSON.stringify(counts.collection)}`);
      }
      return;
    }
    case "describe": {
      const detail = await provider.describeObject([step.collection], "collection");
      const names = detail.columns.map((column) => column.name);
      for (const name of step.columns) if (!names.includes(name)) fail(`no column ${name} in ${JSON.stringify(names)}`);
      for (const [name, type] of Object.entries(step.types ?? {})) {
        const found = detail.columns.find((column) => column.name === name)?.type;
        if (found !== type) fail(`column ${name} is typed ${String(found)}, not ${type}`);
      }
      return;
    }
    case "describeAll": {
      const batch = await provider.describeObjects([], "collection", step.limit);
      if ((batch.truncated !== undefined) !== step.truncated) fail(`truncated is ${JSON.stringify(batch.truncated)}`);
      return;
    }
    case "scan":
      return refusable(step.refused, fail, async () => {
        let cursor = step.cursor === undefined ? "0" : encodeLevelCursor({ v: 1, p: step.pattern, t: step.cursor.t });
        const keys: string[] = [];
        const prefixes: string[] = [];
        let outcome: string | undefined;
        // The root level names no pattern: Studio's host sends none rather than an empty one.
        const pattern = step.pattern === "" ? {} : { pattern: step.pattern };
        for (let page = 0; page < (step.follow === true ? FOLLOW_PAGES : 1); page += 1) {
          // oxlint-disable-next-line no-await-in-loop -- each page's cursor comes from the page before it.
          const answer = await provider.scanKeysPage({ cursor, ...pattern, count: step.count, level: true });
          keys.push(...answer.keys);
          prefixes.push(...(answer.prefixes ?? []));
          outcome = answer.readOutcome?.scope ?? outcome;
          cursor = answer.cursor;
          if (cursor === "0") break;
        }
        if (step.follow === true && cursor !== "0") fail(`the level did not end within ${FOLLOW_PAGES} pages`);
        if (step.keys !== undefined && !same(keys, step.keys)) fail(`the keys are ${JSON.stringify(keys)}`);
        if (step.prefixes !== undefined && !same(prefixes, step.prefixes)) {
          fail(`the folders are ${JSON.stringify(prefixes)}`);
        }
        if (outcome !== step.outcome) fail(`the read outcome is ${String(outcome)}`);
      });
    case "source":
      return refusable(step.refused, fail, async () => {
        const text = JSON.stringify(await provider.readObjectSource([step.path], "document"));
        for (const words of step.holds ?? []) if (!text.includes(words)) fail(`the source holds no "${words}"`);
      });
    case "statement":
      return refusable(step.refused, fail, async () => {
        const result = await provider.query(step.text);
        if (step.shows !== undefined && !gridShows(result.rows, step.shows)) {
          fail(`the grid shows no ${JSON.stringify(step.shows)}`);
        }
        const warnings = (result.warnings ?? []).map((warning) => warning.message).join("\n");
        if (step.warns !== undefined && !warnings.includes(step.warns)) fail(`no warning holds "${step.warns}"`);
      });
    case "surface":
      await assertObjectSurface(provider, FIRESTORE_CONFORMANCE);
      return;
  }
}
