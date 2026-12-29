import { describe, expect, test } from "bun:test";
import type { AgentLanguageClientPack } from "@/lib/agent/languages/pack";

/**
 * What a language pack may say of the agent on its engines, held by the compiler: `bun run typecheck` reads this
 * file, and each `@ts-expect-error` below fails it the day its line compiles, so every case is proven both ways.
 *
 * A pack supplies the qualifier, the title and the body, and no tone or headline that would rank its own claim, so no
 * form of writing either one compiles: not an arrow checked by `satisfies`, not a named function with no return
 * annotation, and not inside `Object.freeze`. The runtime assertions only keep the fixtures from being unused.
 */

type PostureFacet = AgentLanguageClientPack["posture"];

const COPY = { qualifier: "q", title: "t", body: "b" } as const;

function namedReadsWithTone() {
  return { ...COPY, tone: "reads" as const };
}

describe("the posture facet's types", () => {
  test("refuse a pack that writes a tone or a headline, in every arm and every form", () => {
    const fixtures: readonly unknown[] = [
      {
        // @ts-expect-error: the reads arm carries no tone.
        reads: () => ({ ...COPY, tone: "reads" as const }),
      } satisfies PostureFacet,
      {
        // @ts-expect-error: the reads arm carries no headline.
        reads: () => ({ ...COPY, headline: "Reads only" }),
      } satisfies PostureFacet,
      {
        reads: () => COPY,
        // @ts-expect-error: the plan arm carries no tone either.
        plan: () => ({ ...COPY, tone: "safe" as const }),
      } satisfies PostureFacet,
      {
        // @ts-expect-error: a named function with no return annotation is held as well as an arrow.
        reads: namedReadsWithTone,
      } satisfies PostureFacet,
      Object.freeze({
        reads: () => ({ ...COPY, headline: "Reads only" }),
        // @ts-expect-error: and so is a facet frozen before it is checked.
      }) satisfies PostureFacet,
    ];
    expect(fixtures).toHaveLength(5);
  });

  test("admit a pack that supplies the qualifier, the title and the body alone", () => {
    const facet = Object.freeze({ reads: () => COPY }) satisfies PostureFacet;
    expect(Object.keys(facet.reads()).sort()).toEqual(["body", "qualifier", "title"]);
  });
});
