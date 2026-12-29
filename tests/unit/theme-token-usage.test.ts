import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * The token layer only holds if adding a literal is harder than adding a token.
 *
 * #384 tokenised the neutrals and left the accents behind; nothing failed, so the
 * accents kept dark-tuned values on a light ground for four months (#402). That was
 * not an oversight anyone could have caught by reading a diff — 955 colour literals
 * across 68 files look exactly like 954 do.
 *
 * Two guards, pointing in opposite directions:
 *
 *   - Nothing in `src` paints a colour Tailwind chose. A new `text-blue-400` fails
 *     here, at the moment it is written, rather than in whichever theme the author
 *     did not happen to be looking at.
 *   - Nothing in `theme.css` is declared and unused. A token nobody reaches for is a
 *     value nobody has checked, and the next person to need that colour will not
 *     find it — they will write a literal.
 */

const ROOT = join(import.meta.dir, "..", "..");
const SRC = join(ROOT, "src");

/** Sorted: `readdirSync` returns filesystem order, so an unsorted walk makes every
 * list built on it machine-ordered — green here, red on the next machine. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return sourceFiles(path);
      return /\.tsx?$/.test(entry) ? [path] : [];
    });
}

// `relative` hands back the platform separator, so on Windows this would be
// "src\\components\\ui\\button.tsx". Every comparison below is written with forward slashes:
// the `src/components/ui/` exclusion would silently stop excluding the vendored shadcn tree and
// its literal Tailwind hues would trip the token assertions. Normalise once, here.
const files = sourceFiles(SRC).map((path) => ({
  path: relative(ROOT, path).split(sep).join("/"),
  text: readFileSync(path, "utf8"),
}));

const HUES = "blue|sky|indigo|violet|purple|cyan|teal|emerald|green|lime|yellow|amber|orange|red|rose|pink|fuchsia";

/**
 * `from-`, `via-`, `to-` and `shadow-` are the decorative half — gradients, blur
 * orbs, glow rings — and they stay literal deliberately, so this pattern is the
 * record of that decision rather than an oversight.
 *
 * "Never read as text" would be too strong: the login hero paints its headline with
 * `bg-gradient-to-r … bg-clip-text`, where the gradient IS the letterform. That one
 * lives inside a subtree that re-declares the dark palette, so it is a dark-on-dark
 * mark in both themes and the light ramp never reaches it. It is the exception that
 * makes the rule worth stating rather than a hole in it.
 */
const LITERAL = new RegExp(
  `\\b(?:text|bg|border|ring|divide|outline|decoration)-(?:${HUES})-\\d{2,3}(?:/\\d{1,3})?\\b`,
  "g",
);

describe("no component paints a colour Tailwind chose", () => {
  /**
   * `src/components/ui/**` is vendored shadcn and stays upstream-pure — it is
   * restyled from `globals.css`, never edited. It happens to contain no accent
   * literal at all, so the exemption costs nothing today; it is here so that a
   * `shadcn add` does not turn into a failing build.
   */
  const owned = files.filter(({ path }) => !path.startsWith("src/components/ui/"));

  test("the sweep actually reaches the components (guard against an empty walk)", () => {
    expect(owned.length).toBeGreaterThan(100);
    expect(owned.some(({ path }) => path === "src/components/agent/AgentPanel.tsx")).toBe(true);
  });

  test("every accent is a token", () => {
    const offenders = owned.flatMap(({ path, text }) =>
      text.split("\n").flatMap((line, index) =>
        // Prose may name a Tailwind step to explain which value a token
        // reproduces; that is documentation, not a painted colour.
        /^\s*(?:\/\/|\*|\/\*)/.test(line)
          ? []
          : Array.from(line.matchAll(LITERAL), (m) => `${path}:${index + 1}  ${m[0]}`),
      ),
    );
    expect(offenders).toEqual([]);
  });
});

describe("no token is declared and unreachable", () => {
  const theme = readFileSync(join(ROOT, "src", "styles", "theme.css"), "utf8");
  const globals = readFileSync(join(ROOT, "src", "app", "globals.css"), "utf8");
  const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

  /**
   * Only the accent families. The surface and text ramps predate this guard and a
   * couple of their steps are held in reserve as a documented ramp rather than for
   * a specific call site; widening the guard to them is a separate argument, and
   * making it here would mean deleting ramp steps to get the suite green.
   */
  const accentTokens = Array.from(
    new Set(
      Array.from(
        stripComments(theme).matchAll(/(--studio-(?:brand|warning|success|danger|hue)[a-z0-9-]*)\s*:/g),
        (m) => m[1],
      ),
    ),
  );

  test("the token sweep found the family (guard against a regex that matches nothing)", () => {
    expect(accentTokens.length).toBeGreaterThan(40);
    expect(accentTokens).toContain("--studio-brand");
  });

  test("every accent token is reachable as a utility", () => {
    const mapping = stripComments(theme);
    const unmapped = accentTokens.filter((token) => !mapping.includes(`var(${token})`));
    expect(unmapped).toEqual([]);
  });

  test("every accent token is used by something", () => {
    const haystack = files.map(({ text }) => text).join("\n") + stripComments(globals);
    const unused = accentTokens.filter((token) => {
      // `--studio-brand-tint` is reached as `bg-accent-tint`, `text-accent-tint`,
      // `border-accent-tint/20`, … so the utility suffix is what has to appear.
      const utility = token.replace("--studio-", "");
      // `\b` matches between a letter and a hyphen, so `bg-brand-tint` would have
      // satisfied `--studio-brand`. The token has to END there.
      return !new RegExp(
        `[-:\\[\\s"'\`](?:text|bg|border|ring|divide|outline|decoration|from|via|to)-${utility}(?![a-zA-Z0-9-])`,
      ).test(haystack);
    });
    expect(unused).toEqual([]);
  });
});
