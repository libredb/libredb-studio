import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  composite,
  contrast,
  deltaEOk,
  luminance,
  parseColor,
  tailwindPalette,
  tailwindStep,
  toHex,
} from "../helpers/contrast";

/**
 * #402: the accents kept dark-tuned values on light grounds.
 *
 * #384 moved every NEUTRAL colour behind a token and left accents out of scope, so
 * `bg-blue-500/15 text-blue-300` — a chip you can read on `#0a0a0a` at 9.5:1 — went
 * on rendering over `#fafafa`, where the same two class names measure 1.46:1. The
 * pair was never a colour choice; it was a question whose answer depends on what is
 * behind it, and only one of the two answers had ever been looked at.
 *
 * This file is the answer being looked at, every run. It is deliberately NOT a
 * snapshot of the values: it recomputes the ratios from the tokens as declared and
 * from the Tailwind palette as installed, so it fails when either moves.
 *
 * Three separate contracts, and they fail for different reasons:
 *
 *   1. LEGIBILITY — every accent that carries text clears WCAG AA (4.5:1) on every
 *      ground it can land on, in BOTH palettes. This is the acceptance criterion.
 *   2. NO-OP IN DARK — the dark value of each token is exactly the Tailwind step the
 *      components carried before the migration. #384's rule, and the one #384 itself
 *      broke once (the editor scrollbar). Resolved from `node_modules`, not
 *      transcribed, so a Tailwind upgrade that restyles `blue-400` reports itself as
 *      what it is: a dark-mode change.
 *   3. SEPARATION — the identity hues encode WHICH THING, not what state, so they
 *      have to stay tellable apart. Selected per mode like `charts/palette.ts`, and
 *      held to the shipped dark set's own minimum rather than to a number invented
 *      here.
 */

const ROOT = join(import.meta.dir, "..", "..");
const theme = readFileSync(join(ROOT, "src", "styles", "theme.css"), "utf8");

/**
 * Every component source, concatenated, for the scans that have to read the code.
 *
 * Sorted, because `readdirSync` returns filesystem order: an unsorted walk makes
 * every scan built on it machine-ordered, which is invisible on one machine and a
 * failing assertion on the next. This suite shipped that bug once.
 */
function sourceOfSrc(): string {
  const walk = (dir: string): string[] =>
    readdirSync(dir)
      .sort()
      .flatMap((entry) => {
        const path = join(dir, entry);
        return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(entry) ? [path] : [];
      });
  return walk(join(ROOT, "src"))
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
}
const palette = tailwindPalette(ROOT);

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

function declarations(selector: string): Map<string, string> {
  const css = stripComments(theme);
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThan(-1);
  const end = css.indexOf("\n}", start);
  expect(end).toBeGreaterThan(start);
  return new Map(
    Array.from(css.slice(start, end).matchAll(/(--studio-[a-z0-9-]+)\s*:\s*([^;]+);/g), (m) => [m[1], m[2].trim()]),
  );
}

const light = declarations(":root");
const dark = declarations(".dark");

const value = (palette: Map<string, string>, token: string): string => {
  const declared = palette.get(token);
  if (!declared) throw new Error(`theme.css declares no ${token}`);
  return declared;
};

const rgb = (palettes: Map<string, string>, token: string) => parseColor(value(palettes, token)).rgb;

/**
 * The grounds a coloured word can actually land on.
 *
 * Not a cartesian product of every colour against every other: measured that way,
 * the SHIPPED dark values fail, which would make the bar wrong rather than the
 * palette. This is the population as it exists in `src` — the five studio grounds,
 * a wash of the token's own hue (the #402 failure class), and the accent tile, the
 * one cross-hue ground that provably carries every identity hue at once (the
 * selected-engine tile in `ConnectionModal`, `bg-blue-600/10`).
 *
 * The alpha ladder runs to `/30`. An earlier draft stopped at `/20` on the claim
 * that nothing heavier carried text — which was wrong: `AgentRail` and
 * `ConsentCard` put `-bright` text on a `/25` hover wash, including the very pill
 * this issue is about. The ladder is now a round ceiling rather than a survey, so
 * it cannot go stale the next time a call site picks a heavier wash.
 */
// One list, not one per mode: the ground TOKENS are the same in both palettes —
// it is their values that differ, and `worstGround` reads those from whichever
// palette it is handed.
const GROUNDS = [
  "--studio-canvas",
  "--studio-sunken",
  "--studio-surface",
  "--studio-raised",
  "--studio-overlay",
] as const;
/**
 * Derived from `src`, not asserted about it.
 *
 * The first draft hard-coded a `/20` ceiling on the claim that nothing heavier
 * carried text. That was wrong — `AgentRail` and `ConsentCard` put `-bright` text
 * on a `/25` hover wash, including the very pill this issue is about — and it was
 * wrong in the way a comment is always wrong: silently, and only until someone
 * reads it. Scanning for the alphas that a wash is actually painted at means the
 * ladder cannot drift away from the code again.
 *
 * Alphas above `TEXT_CEILING` are fills — a progress bar, a pulsing dot, a resize
 * handle — never a ground under a word, and including them would force every token
 * two steps darker to satisfy a case that does not exist.
 */
const TEXT_CEILING = 0.25;
const TINT_ALPHAS = (() => {
  const src = sourceOfSrc();
  const found = new Set<number>();
  for (const [, alpha] of src.matchAll(
    /\bbg-(?:brand|warning|success|danger|hue-[a-z]+)(?:-tint|-solid)?\/(\d{1,3})\b/g,
  )) {
    const value = Number(alpha) / 100;
    if (value <= TEXT_CEILING) found.add(value);
  }
  return [...found].sort((a, b) => a - b);
})();
const ACCENT_TILE: ReadonlyArray<readonly [string, number]> = [
  ["--studio-brand-tint", 0.05],
  ["--studio-brand-tint", 0.1],
  ["--studio-brand-solid", 0.1],
];

const AA = 4.5;

/** The worst ratio `token` reaches anywhere it is allowed to be painted. */
function worstGround(palettes: Map<string, string>, token: string, ownTint: string): { ratio: number; where: string } {
  const foreground = rgb(palettes, token);
  let ratio = Number.POSITIVE_INFINITY;
  let where = "";
  const record = (candidate: number, label: string) => {
    if (candidate < ratio) {
      ratio = candidate;
      where = label;
    }
  };

  for (const groundToken of GROUNDS) {
    const ground = rgb(palettes, groundToken);
    record(contrast(foreground, ground), groundToken);
    for (const alpha of TINT_ALPHAS) {
      record(
        contrast(foreground, composite(rgb(palettes, ownTint), ground, alpha)),
        `${groundToken} + ${ownTint}/${alpha * 100}`,
      );
    }
    for (const [tile, alpha] of ACCENT_TILE) {
      record(
        contrast(foreground, composite(rgb(palettes, tile), ground, alpha)),
        `${groundToken} + ${tile}/${alpha * 100}`,
      );
    }
  }
  return { ratio, where };
}

/**
 * The contract, one row per token: which Tailwind step each palette reproduces, and
 * which tint the token is washed over when it sits on its own colour.
 *
 * The dark column is the whole of "dark does not move" — every one of these is the
 * literal a component carried before this migration.
 */
const TEXT_TOKENS: ReadonlyArray<{ token: string; light: string; dark: string; tint: string }> = [
  { token: "--studio-brand", light: "blue-700", dark: "blue-400", tint: "--studio-brand-tint" },
  { token: "--studio-brand-bright", light: "blue-800", dark: "blue-300", tint: "--studio-brand-tint" },
  { token: "--studio-warning", light: "amber-800", dark: "amber-400", tint: "--studio-warning-tint" },
  { token: "--studio-warning-bright", light: "amber-900", dark: "amber-300", tint: "--studio-warning-tint" },
  { token: "--studio-success", light: "emerald-800", dark: "emerald-400", tint: "--studio-success-tint" },
  { token: "--studio-success-bright", light: "emerald-900", dark: "emerald-300", tint: "--studio-success-tint" },
  { token: "--studio-danger", light: "red-800", dark: "red-400", tint: "--studio-danger-tint" },
  { token: "--studio-danger-bright", light: "red-900", dark: "red-300", tint: "--studio-danger-tint" },
];

/**
 * The identity palette. `-alt` is a second step of the same hue: sometimes a second
 * IDENTITY (db-ui-config has more engines than there are hues, and its own test
 * asserts all of them differ), sometimes just emphasis on one.
 */
const HUES: ReadonlyArray<{ hue: string; light: string; lightAlt: string }> = [
  { hue: "blue", light: "blue-700", lightAlt: "blue-800" },
  { hue: "sky", light: "sky-800", lightAlt: "sky-900" },
  { hue: "indigo", light: "indigo-700", lightAlt: "indigo-800" },
  { hue: "violet", light: "violet-700", lightAlt: "violet-800" },
  { hue: "purple", light: "purple-700", lightAlt: "purple-800" },
  { hue: "pink", light: "pink-800", lightAlt: "pink-900" },
  { hue: "rose", light: "rose-800", lightAlt: "rose-900" },
  { hue: "red", light: "red-800", lightAlt: "red-900" },
  { hue: "orange", light: "orange-900", lightAlt: "orange-950" },
  { hue: "amber", light: "amber-800", lightAlt: "amber-900" },
  { hue: "yellow", light: "yellow-800", lightAlt: "yellow-900" },
  { hue: "green", light: "green-800", lightAlt: "green-900" },
  { hue: "emerald", light: "emerald-800", lightAlt: "emerald-900" },
  { hue: "teal", light: "teal-800", lightAlt: "teal-950" },
  { hue: "cyan", light: "cyan-800", lightAlt: "cyan-900" },
  { hue: "fuchsia", light: "fuchsia-800", lightAlt: "fuchsia-900" },
  // Firestore's identity: every base hue and every `-alt` step was an engine's already, so a hue joined the palette.
  // Of the hues Tailwind ships, lime-800 clears AA in light (4.67) and leaves both closest identity pairs where
  // they were (0.0205 light, 0.0160 dark).
  { hue: "lime", light: "lime-800", lightAlt: "lime-900" },
  // Snowflake's identity: every chromatic hue Tailwind ships and every `-alt` step was an engine's once RabbitMQ took
  // `lime-alt`, so the blue-tinted neutral joined the palette. mist-700 clears AA in light and leaves both closest
  // identity pairs where they were (0.0205 light, 0.0160 dark).
  { hue: "mist", light: "mist-700", lightAlt: "mist-900" },
  // OPC UA's identity (#1677): by the time it registered every base hue and every `-alt` step was an
  // engine's - Firestore had taken `lime` and RabbitMQ its `-alt` - so the palette gains one more.
  // `slate-800` clears AA in light, and a steel grey is the one colour a plant's address space can
  // carry without borrowing the mark of an engine beside it.
  { hue: "slate", light: "slate-800", lightAlt: "slate-900" },
  // Apache Spark's identity: every chromatic hue and every `-alt` step was an engine's, `mist` Snowflake's and `slate`
  // OPC UA's, so the warm neutral joined the palette. taupe-700 reads 9.33:1 on the worst plain light ground and
  // taupe-400 7.41:1 on the worst dark one, its nearest shipped hue is mist (0.0331 light, 0.0296 dark), and both
  // closest identity pairs stay where they were (0.0205 light, 0.0160 dark).
  { hue: "taupe", light: "taupe-700", lightAlt: "taupe-900" },
  // Modbus's identity (#1723): every base hue and every `-alt` step was an engine's by the time it registered,
  // so the palette gains one more. Of the four greys Tailwind ships that no identity used, `stone`, `neutral` and
  // `zinc` all clear every test below at -700, -800 and -900, and `gray-800` does NOT clear AA in light while
  // gray-700 and gray-900 do - measured by running this file against all twelve. `stone-800` was chosen of the
  // three that pass: a warm grey stands furthest from `slate`, which is OPC UA's, and those two are the
  // industrial pair a reader is most likely to need to tell apart.
  { hue: "stone", light: "stone-800", lightAlt: "stone-900" },
  // Modbus's identity (#1723): every base hue and every `-alt` step was an engine's by the time it registered,
  // closest identity pair on record (0.0205). `neutral-600`'s nearest is `olive-600` at 0.0368.
  { hue: "neutral", light: "neutral-600", lightAlt: "neutral-800" },
  // SNMP's identity (#1721). Five greys were spoken for by the time it registered, and among the
  // families left, clearing AA no longer separates them: zinc, gray and taupe all clear it and
  // all sit closer to a neighbour. MEASURED against the declared identity set: `mauve-700` reads
  // 9.51 on the worst light ground and leaves the closest pair in BOTH palettes exactly where it
  // was, light 0.0166 and dark 0.0100, which none of the other three do. Putting `gray-800` in
  // this slot instead fails "the light set is no tighter than the dark set it is modelled on".
  { hue: "mauve", light: "mauve-700", lightAlt: "mauve-900" },
  // Weaviate's identity (#1566): every base hue, every `-alt` step and seven greys were an engine's, so the palette
  // gains `zinc`, which the Modbus note above measured as clearing every test. MEASURED against the declared set:
  // `zinc-900` in light and `zinc-400` in dark leave both closest identity pairs where they were (0.0205 light,
  // 0.0076 dark); `zinc-800` tightens the light set to 0.0110 against `stone`.
  { hue: "zinc", light: "zinc-900", lightAlt: "zinc-950" },
  // Sparkplug B's identity (#2779): its legacy row named `text-hue-olive` while no stylesheet declared it, so the mark
  // drew its surrounding text colour until the hue joined the palette. MEASURED against the declared set: `olive-600`,
  // `-700`, `-800` and `-900` in light with `olive-400` in dark each clear every test here and leave both closest
  // identity pairs where they were (0.0205 light, 0.0076 dark); `olive-600` stands furthest from its nearest identity
  // in light (0.0373, neutral), and `olive-400` sits 0.0305 from taupe in dark. No `-alt` step is declared.
  { hue: "olive", light: "olive-600", lightAlt: "olive-800" },
];

/**
 * The seventeen hues where two engines share a hue and are held apart only by step, so
 * the `-alt` is a distinct IDENTITY and has to join the separation set. No test holds two
 * engines' colours apart: an engine's colour is its manifest's `presentation.color`
 * (src/lib/engine-presentation.ts), and two bundled engines may state the same one.
 * `fuchsia` joined with Neo4j: of the hues with no identity `-alt` yet, only
 * violet's step stands further from its nearest identity in both palettes, and
 * violet is LibreDB's own; the closest pair of the set stays where it was.
 * `rose` joined with Qdrant, whose own mark is a crimson: `hue-rose` is Redis's, and
 * its `-alt` step, which theme.css already declared as an emphasis, clears every
 * test below as an identity too.
 * `indigo` joined with Milvus, whose own mark is a blue: `hue-blue` and `hue-sky` and
 * both their `-alt` steps are taken, `cyan-alt` fails the light-set test below, and
 * `indigo-alt` clears every test.
 * `purple` joined with InfluxDB (InfluxQL): `hue-purple` is Db2's, and its `-alt` step,
 * which theme.css already declared as an emphasis, clears every test below as an
 * identity too. `violet` joined with InfluxDB 3 (SQL), the second InfluxDB type: of the
 * hues with no identity `-alt` before it, tried in the order violet, pink, red, orange,
 * amber, green, violet's was the first to clear every test below (InfluxDB spec K-D4).
 * `orange` joined with Oxia: `hue-orange` is Couchbase's, and of the hues with no identity `-alt`, `orange-alt`
 * leaves both minima where they were next to InfluxDB's `purple-alt` and `violet-alt`.
 * `red` joined with Databend: `hue-red` is Oracle's, and of the hues with no identity `-alt`, tried in the order
 * pink, red, amber, green, `pink-alt` made the light set tighter than the dark one and `red-alt` cleared every test.
 * `cyan` joined with BigQuery, when every base hue was already an engine's: `cyan-alt`, which failed the light-set
 * test when Milvus chose, clears every test against today's set.
 * `green` joined with S3-compatible object storage: `hue-green` is Kafka's, and of the hues with no identity `-alt`
 * (amber, pink, green, cyan), `green-alt` moved the light set's closest pair least (0.0337 to 0.0331, emerald-alt vs
 * green-alt) and left the dark one where it was.
 * `amber` joined with Kubernetes: `hue-amber` is MySQL's, and of the hues with no identity `-alt` left (amber, pink,
 * cyan), `amber-alt` cleared every test below.
 * `pink` joined with MQTT (#1635): `hue-pink` is Prometheus's, and of the two hues with no identity `-alt` left
 * (pink, cyan), `pink-alt` was tried first and cleared every test below. It leaves both closest pairs exactly where
 * `amber-alt` left them - 0.0205 in light (orange vs amber-alt) against 0.0160 in dark (rose-alt vs red-alt) - so the
 * "pink-alt made the light set tighter than the dark one" reading recorded for Databend above no longer holds: that
 * was measured before Kubernetes's `amber-alt` moved the light minimum.
 * `lime` joined with Firestore as a base hue in HUES, not as an `-alt` here: every base hue and every `-alt` step was
 * already an engine's, and of the hues Tailwind ships, lime-800 clears AA in light (4.67) and leaves both closest
 * identity pairs where they were (0.0205 in light, 0.0160 in dark).
 * `lime` joined with RabbitMQ (#1656), the last hue with no identity `-alt`: every base hue and every other `-alt`
 * step was an engine's once Firestore took `lime`, and `lime-alt` clears every test below.
 * `mist` joined with Snowflake as a base hue in HUES, not as an `-alt` here: every chromatic hue and its `-alt` was
 * already an engine's once RabbitMQ took `lime-alt`.
 * `taupe` joined with Apache Spark as a base hue in HUES, not as an `-alt` here, for the reason `mist` did: every
 * chromatic hue, its `-alt`, `mist` and OPC UA's `slate` were already an engine's.
 */
const IDENTITY_ALTS = [
  "blue",
  "sky",
  "yellow",
  "emerald",
  "teal",
  "fuchsia",
  "rose",
  "indigo",
  "purple",
  "violet",
  "orange",
  "red",
  "cyan",
  "green",
  "amber",
  "pink",
  "lime",
  // `slate` joined with MTConnect (#1722): of the nineteen base hues declared before it, exactly two
  // carried no `-alt` step in either theme, `mist` and `slate`, so this is a step the palette was
  // missing rather than a colour added for a provider. No family is implied by sharing a hue: the
  // palette already pairs `trino` with `mqtt` and `mysql` with `kubernetes` across families.
  // `slate-900` clears AA in light and `slate-300` in dark, and it leaves both closest pairs exactly
  // where they were: 0.0205 in light (orange vs amber-alt) and 0.0160 in dark (rose-alt vs red-alt),
  // the same two pairs and the same two figures as before it was declared.
  "slate",
] as const;

/**
 * What theme.css actually declares, and what each declaration is supposed to be.
 *
 * Driven from the file rather than from the table above, in both directions: a
 * token the table does not know about fails, and a token the table needs but the
 * file no longer has fails too. A table alone would go quietly stale the first time
 * an unused token was pruned — which is exactly what happened while writing this.
 */
const declaredHue = new Set([...light.keys()].filter((token) => token.startsWith("--studio-hue-")));
const declaredHueText = [...declaredHue].filter((token) => !token.endsWith("-tint") && !/-solid(-hover)?$/.test(token));

const expectedSteps = new Map<string, { light: string; dark: string }>();
for (const { hue, light: base, lightAlt } of HUES) {
  expectedSteps.set(`--studio-hue-${hue}`, { light: base, dark: `${hue}-400` });
  expectedSteps.set(`--studio-hue-${hue}-alt`, { light: lightAlt, dark: `${hue}-300` });
  expectedSteps.set(`--studio-hue-${hue}-tint`, { light: `${hue}-500`, dark: `${hue}-500` });
  expectedSteps.set(`--studio-hue-${hue}-solid`, { light: `${hue}-600`, dark: `${hue}-600` });
  expectedSteps.set(`--studio-hue-${hue}-solid-hover`, { light: `${hue}-500`, dark: `${hue}-500` });
}

describe("accent text clears WCAG AA on every ground it can land on", () => {
  /**
   * The ladder is scanned out of `src`, so an empty or truncated scan would make
   * every test below measure plain grounds only — passing loudly while checking
   * nothing that matters.
   */
  test("the alpha ladder was actually found in the source", () => {
    expect(TINT_ALPHAS).toContain(0.25);
    expect(TINT_ALPHAS.length).toBeGreaterThanOrEqual(4);
  });

  for (const { token, tint } of TEXT_TOKENS) {
    test(`${token} in light`, () => {
      const { ratio, where } = worstGround(light, token, tint);
      // The ground is in the assertion, not beside it: a bare numeric comparison
      // fails with "4.21 is not >= 4.5" and says nothing about WHERE.
      expect([token, where, ratio >= AA]).toEqual([token, where, true]);
    });

    test(`${token} in dark`, () => {
      expect(worstGround(dark, token, tint).ratio).toBeGreaterThanOrEqual(AA);
    });
  }

  for (const token of declaredHueText) {
    const hue = /--studio-hue-([a-z]+)/.exec(token)![1];
    test(`${token} in both palettes`, () => {
      // A hue with no wash of its own is only ever painted on a studio ground or
      // the accent tile; `worstGround` falls back to the accent tint for it.
      const ownTint = light.has(`--studio-hue-${hue}-tint`) ? `--studio-hue-${hue}-tint` : "--studio-brand-tint";
      expect(worstGround(light, token, ownTint).ratio).toBeGreaterThanOrEqual(AA);
      expect(worstGround(dark, token, ownTint).ratio).toBeGreaterThanOrEqual(AA);
    });
  }
});

/**
 * The regression #402 is about, stated as itself rather than as a floor: the pairing
 * from the issue's own table. If someone reverts the accent to a -300/-400 step,
 * every "clears AA" test above fails too — but this one names the defect.
 */
describe("the pairing from the issue", () => {
  test("an accent word on an accent chip is readable in light, not just in dark", () => {
    for (const palettes of [light, dark]) {
      const chip = composite(rgb(palettes, "--studio-brand-tint"), rgb(palettes, "--studio-surface"), 0.15);
      expect(contrast(rgb(palettes, "--studio-brand-bright"), chip)).toBeGreaterThanOrEqual(AA);
    }
  });

  test("the value that failed is gone from the light palette", () => {
    // blue-300 over blue-500/15 over #fafafa measured 1.46:1. Not a floor test —
    // this asserts the specific value is no longer what light mode paints.
    expect(value(light, "--studio-brand-bright")).not.toBe(toHex(tailwindStep(palette, "blue-300")));
  });
});

describe("the dark palette reproduces the literals the components carried", () => {
  for (const { token, dark: step } of TEXT_TOKENS) {
    test(`${token} is still ${step}`, () => {
      expect(value(dark, token)).toBe(toHex(tailwindStep(palette, step)));
    });
  }

  test("every declared identity hue is the step it claims, in both palettes", () => {
    const wrong = [...declaredHue].filter((token) => {
      const expected = expectedSteps.get(token);
      if (!expected) return true;
      return (
        value(light, token) !== toHex(tailwindStep(palette, expected.light)) ||
        value(dark, token) !== toHex(tailwindStep(palette, expected.dark))
      );
    });
    expect(wrong).toEqual([]);
  });

  /**
   * The reverse direction. Without it, deleting `--studio-hue-teal-alt` would leave
   * every remaining assertion green — the suite would simply stop checking the
   * token that keeps Elasticsearch from looking like Druid.
   */
  test("every hue the identity palette is built on is declared", () => {
    const missing = HUES.flatMap(({ hue }) => (light.has(`--studio-hue-${hue}`) ? [] : [hue]));
    expect(missing).toEqual([]);
    for (const hue of IDENTITY_ALTS) expect(light.has(`--studio-hue-${hue}-alt`)).toBe(true);
  });

  /**
   * A wash is the -500 step at some alpha in both palettes — the value the
   * components already carried as `bg-<hue>-500/10`. Transcribing thirty of these
   * by hand got `green-500` wrong by one digit on the first attempt; resolving them
   * against the installed palette is what caught it.
   */
  test("every declared hue wash is that hue's -500 step, in both palettes", () => {
    const tints = [...declaredHue].filter((token) => token.endsWith("-tint"));
    expect(tints.length).toBeGreaterThan(5);
    for (const token of tints) {
      const hue = /--studio-hue-([a-z]+)-tint/.exec(token)![1];
      const step = toHex(tailwindStep(palette, `${hue}-500`));
      expect(value(dark, token)).toBe(step);
      expect(value(light, token)).toBe(step);
    }
  });

  /**
   * The tints and the solid grounds are the same value in both palettes on purpose:
   * a wash is alpha over whatever is behind it, so it already adapts, and a filled
   * button's label contrast does not depend on the page. Declaring them twice is
   * what the palette-parity test requires; declaring them DIFFERENTLY would be a
   * silent dark-mode change.
   */
  /**
   * Every declared ground, not a hand-listed set of suffixes. The first version
   * enumerated `tint`/`solid`/`solid-hover` and so silently skipped
   * `brand-solid-active` — which was added later and is the one most likely to be
   * tuned in a single palette, because only three pages use it.
   */
  const grounds = [...light.keys()].filter((token) => /-(?:tint|solid|solid-hover|solid-active)$/.test(token));

  test("the ground sweep found them (guard against a filter that matches nothing)", () => {
    expect(grounds).toContain("--studio-brand-solid-active");
    expect(grounds.length).toBeGreaterThan(20);
  });

  test("every wash and every filled ground is mode-independent", () => {
    expect(grounds.filter((token) => value(light, token) !== value(dark, token))).toEqual([]);
  });
});

describe("the light values are the ones that were selected", () => {
  for (const { token, light: step } of TEXT_TOKENS) {
    test(`${token} is ${step}`, () => {
      expect(value(light, token)).toBe(toHex(tailwindStep(palette, step)));
    });
  }

  test("the identity table covers every declared hue token", () => {
    const unaccounted = [...declaredHue].filter((token) => !expectedSteps.has(token));
    expect(unaccounted).toEqual([]);
  });
});

/**
 * The filled controls. These are excluded from the AA text sweep above — they are
 * GROUNDS, not text — so without this block nothing measures the one thing that
 * matters about them: whether their label survives.
 *
 * The migration got this wrong once. Three standalone error pages hovered DOWN the
 * ramp (`bg-blue-600 hover:bg-blue-700`) where the rest of the app hovers up, and
 * flattening them onto `-solid-hover` inverted the direction and took white from
 * 6.8:1 to 3.8:1. Every gate stayed green.
 */
describe("a filled control keeps its label", () => {
  const WHITE = parseColor("#ffffff").rgb;
  const label = (token: string) => contrast(rgb(light, token), WHITE);

  test("the two roles that carry a white label clear AA, resting and on hover", () => {
    for (const token of ["--studio-brand-solid", "--studio-brand-solid-active", "--studio-danger-solid"]) {
      expect([token, label(token) >= AA]).toEqual([token, true]);
    }
  });

  /**
   * `-solid-active` exists ONLY to be darker than the ground it hovers from. If it
   * ever stops being darker it is not merely wrong, it is pointless — and the three
   * pages that use it would silently go back to the regression above.
   */
  test("the active step is darker than the ground it hovers from", () => {
    expect(luminance(rgb(light, "--studio-brand-solid-active"))).toBeLessThan(
      luminance(rgb(light, "--studio-brand-solid")),
    );
  });

  /**
   * Deferred, deliberately, and pinned so the deferral is a fact rather than a
   * sentence. `warning`, `success` and the teal "AI Describe" button are filled at
   * their -600 step under a white label, which is around 3.2-3.7:1 — under AA, in
   * BOTH themes, and under AA before this migration too. Darkening them enough for
   * white is a visible change to a control this issue never claimed, so it is filed
   * separately; when it lands, this test fails and says so.
   *
   * Hover steps are excluded on purpose: every `-solid-hover` lightens, so none of
   * them clears AA against white, and that is the convention the app already had.
   * The resting state is what a label has to survive.
   */
  test("the roles whose white label is still under AA are exactly the two that already were", () => {
    const resting = [...light.keys()].filter((token) => /-solid$/.test(token));
    expect(resting.length).toBeGreaterThan(4);
    // Names, not ratios: a rounded number pinned here would fail on a rendering
    // change that moves nothing anyone can see.
    expect(resting.filter((token) => label(token) < AA)).toEqual([
      "--studio-warning-solid",
      "--studio-success-solid",
      "--studio-hue-teal-solid",
    ]);
  });
});

/**
 * The faded sites light still loses on, and the ones both palettes lose on.
 *
 * Every entry improved in this migration — the worst went 1.35:1 to 6.80:1 — and
 * none regressed. They are listed because "improved" is not "fixed", and a number
 * in a PR description stops being true the moment somebody edits a class.
 */
const FADED_LIGHT_ONLY = [
  "--studio-hue-amber/80",
  "--studio-hue-amber/90",
  "--studio-hue-cyan/80",
  "--studio-hue-emerald/90",
  "--studio-hue-yellow/90",
  "--studio-success/80",
  "--studio-success/90",
  "--studio-warning/80",
  "--studio-warning/90",
];

const FADED_BOTH = [
  "--studio-brand/20",
  // #789's object tree and the sidebar's provider-pending state paint the same large
  // panel spinner `SchemaExplorer` already painted at `text-brand/20`, one step less
  // faded. Measured on the tokens as declared: 1.78:1 in light and 2.02:1 in dark, both
  // worst on `--studio-brand-tint/25` over a studio ground. So it is BETTER than the
  // `/20` directly above it (1.32:1 and 1.30:1) and worse than the `/50` directly below
  // (2.09:1 and 2.41:1), and it fails in both palettes for the same reason they do: a
  // faded token needs a per-mode alpha, which this file's docblock defers as its own
  // design. It is admitted to the measured-failing set rather than fixed in the two
  // components, because fixing it there would leave the identical `SchemaExplorer`
  // spinner fainter than the two panels beside it while changing nothing about the
  // class.
  "--studio-brand/40",
  "--studio-brand/50",
  "--studio-brand/80",
  "--studio-danger/70",
  "--studio-danger/80",
  "--studio-hue-amber/70",
  "--studio-hue-blue/80",
  "--studio-hue-emerald/70",
  "--studio-hue-purple/40",
  "--studio-hue-purple/50",
  "--studio-hue-red/60",
  "--studio-hue-rose/90",
  "--studio-hue-yellow/70",
  "--studio-success/50",
  "--studio-warning/60",
  "--studio-warning/70",
];

/**
 * Faded accent text — `text-warning/80`, `text-hue-amber/70`, `text-brand/50`.
 *
 * The gate above measures the token OPAQUE, which is not what these paint: an
 * opacity modifier composites the foreground onto its ground before anyone reads
 * it, and a token that clears AA at full strength can fall well under it at 50%.
 * A review caught that this file could not see them at all.
 *
 * What the measurement says, once it exists: this migration IMPROVED every one of
 * these sites in light — 38 of 38, worst case 1.35:1 -> 6.80:1 — and regressed
 * none. It did not lift all of them over AA, and 9 of the survivors fail in dark
 * too, at values byte-identical to what shipped before #402. So this is not the
 * failure class #402 is about ("the one failure class that light has and dark does
 * not"); it is a second one, symmetric across themes, that the accent ramp alone
 * cannot fix — a faded token needs a per-mode alpha, which is its own design.
 *
 * Pinned rather than deferred in prose: the list can only shrink, and the day
 * somebody fixes one, this test says so.
 */
describe("faded accent text is measured, not assumed", () => {
  const FADED = /\btext-((?:brand|warning|success|danger)(?:-bright)?|hue-[a-z]+(?:-alt)?)\/(\d{1,3})\b/g;

  const sites = (() => {
    const seen = new Map<string, number>();
    for (const [, token, alpha] of sourceOfSrc().matchAll(FADED)) {
      const key = `--studio-${token}`;
      const value = Number(alpha) / 100;
      if (!seen.has(`${key}/${alpha}`)) seen.set(`${key}/${alpha}`, value);
    }
    return [...seen.entries()].map(([label, alpha]) => ({ label, token: label.split("/")[0], alpha }));
  })();

  const tintFor = (token: string) => {
    const hue = /^--studio-hue-([a-z]+)/.exec(token);
    if (hue) return `--studio-hue-${hue[1]}-tint`;
    return `${token.replace(/-bright$/, "")}-tint`;
  };

  /** The worst ratio this faded foreground reaches on any ground it may sit on. */
  const worstFaded = (palettes: Map<string, string>, token: string, alpha: number) => {
    const foreground = rgb(palettes, token);
    const tint = tintFor(token);
    let worst = Number.POSITIVE_INFINITY;
    for (const groundToken of GROUNDS) {
      const base = rgb(palettes, groundToken);
      const candidates = [base, ...TINT_ALPHAS.map((a) => composite(rgb(palettes, tint), base, a))];
      for (const ground of candidates) worst = Math.min(worst, contrast(composite(foreground, ground, alpha), ground));
    }
    return worst;
  };

  test("the scan found the faded call sites (guard against a regex that matches nothing)", () => {
    expect(sites.length).toBeGreaterThan(20);
    expect(sites.map((s) => s.label)).toContain("--studio-warning/80");
  });

  /**
   * Light is allowed to be no worse than dark at the same opacity. Where dark
   * already failed, light inherits a defect it did not create; where dark passed,
   * light has to pass too — and that is the #402 contract, applied to a foreground
   * the original sweep could not see.
   */
  test("no faded accent is worse in light than the same accent is in dark", () => {
    const regressions = sites
      .filter(({ token, alpha }) => worstFaded(dark, token, alpha) >= AA && worstFaded(light, token, alpha) < AA)
      .map(({ label }) => label)
      .sort();
    expect(regressions).toEqual(FADED_LIGHT_ONLY);
  });

  test("the faded sites that fail in BOTH palettes are the ones that always did", () => {
    const both = sites
      .filter(({ token, alpha }) => worstFaded(dark, token, alpha) < AA && worstFaded(light, token, alpha) < AA)
      .map(({ label }) => label)
      .sort();
    expect(both).toEqual(FADED_BOTH);
  });
});

describe("the identity hues stay tellable apart", () => {
  const closestPair = (palettes: Map<string, string>, tokens: string[]) => {
    let closest = Number.POSITIVE_INFINITY;
    let pair = "";
    for (let i = 0; i < tokens.length; i++) {
      for (let j = i + 1; j < tokens.length; j++) {
        const distance = deltaEOk(rgb(palettes, tokens[i]), rgb(palettes, tokens[j]));
        if (distance < closest) {
          closest = distance;
          pair = `${tokens[i]} vs ${tokens[j]}`;
        }
      }
    }
    return { closest, pair };
  };

  const identitySet = HUES.map(({ hue }) => `--studio-hue-${hue}`).concat(
    IDENTITY_ALTS.map((hue) => `--studio-hue-${hue}-alt`),
  );

  test("the separation set is the whole identity palette (guard against a shrinking set)", () => {
    expect(identitySet.every((token) => light.has(token))).toBe(true);
    expect(identitySet.length).toBeGreaterThan(15);
  });

  /**
   * The bar is the SHIPPED dark set's own minimum, not a number chosen here. Dark is
   * what users look at today and nobody has called it muddy, so a light set that is
   * no tighter anywhere is a light set that is at least as legible — and the claim
   * survives someone later retuning dark, because the bar moves with it.
   */
  test("the light set is no tighter than the dark set it is modelled on", () => {
    const darkest = closestPair(dark, identitySet);
    const lightest = closestPair(light, identitySet);
    expect([lightest.pair, darkest.pair, lightest.closest >= darkest.closest]).toEqual([
      lightest.pair,
      darkest.pair,
      true,
    ]);
  });

  /**
   * `-alt` exists to be a DIFFERENT colour from its base — two engines, or an icon
   * beside the value it labels. A pair that collapses defeats the reason the token
   * was added, and does it invisibly: both still clear AA.
   */
  test("every -alt is distinguishable from its own base, in both palettes", () => {
    for (const token of [...declaredHue].filter((t) => t.endsWith("-alt"))) {
      const base = token.replace(/-alt$/, "");
      for (const palettes of [light, dark]) {
        expect(deltaEOk(rgb(palettes, base), rgb(palettes, token))).toBeGreaterThan(0.05);
      }
    }
  });

  /**
   * The emphasis steps have the same job inside the state roles. In dark `-bright`
   * is literally brighter; in light it is darker — the same inversion `fg-bright`
   * already makes, and the reason the token is not called `-light`.
   */
  test("every state -bright is distinguishable from its own base, in both palettes", () => {
    for (const role of ["brand", "warning", "success", "danger"]) {
      for (const palettes of [light, dark]) {
        expect(deltaEOk(rgb(palettes, `--studio-${role}`), rgb(palettes, `--studio-${role}-bright`))).toBeGreaterThan(
          0.05,
        );
      }
    }
  });
});

test("taupe, Apache Spark's identity, is declared in both themes at taupe-700 and taupe-400", () => {
  expect(light.get("--studio-hue-taupe")).toBe("#473c39");
  expect(dark.get("--studio-hue-taupe")).toBe("#aba09c");
});
