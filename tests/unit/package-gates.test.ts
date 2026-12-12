/**
 * The lint gate holds the one rule that guards an XSS sink, and the planted-root helper bounds a tool run.
 *
 * The lint case plants one violation in a throwaway root that carries the repository's own oxlint configuration, and
 * asserts the gate reports it, so a tool upgrade that stops reporting it fails here by name.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { plantedRoot, removePlantedRoot, runTool } from "../helpers/planted-package";

const roots: string[] = [];

function root(options: Parameters<typeof plantedRoot>[0]): string {
  const made = plantedRoot(options);
  roots.push(made);
  return made;
}

afterEach(() => {
  for (const made of roots.splice(0)) removePlantedRoot(made);
});

describe("the lint gate", () => {
  test("oxlint refuses dangerouslySetInnerHTML in application code", () => {
    // react/no-danger sits in a category .oxlintrc.json leaves off, so the file names it; without
    // that line a new use of the attribute, an XSS sink, would pass the gate unreported.
    const made = root({
      copy: [".oxlintrc.json"],
      files: {
        "src/components/Planted.tsx":
          "export function Planted({ html }: { html: string }) {\n  return <div dangerouslySetInnerHTML={{ __html: html }} />;\n}\n",
      },
      linkNodeModules: true,
    });

    const run = runTool(made, "oxlint/bin/oxlint", ["--format", "json"], { timeoutMs: 50_000 });

    expect(run.exitCode).toBe(1);
    const report: { diagnostics: { code: string; severity: string; labels: { span: { line: number } }[] }[] } =
      JSON.parse(run.stdout);
    expect(
      report.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity, diagnostic.labels[0].span.line]),
    ).toEqual([["react(no-danger)", "error", 2]]);
  }, 60_000);
});

describe("the planted-package helper", () => {
  test("a tool run that outlives its timeout fails naming the tool", () => {
    // The planted tool idles 3 s and then exits 0 on its own, so without a bound the run
    // returns after 3 s instead of hanging, and with one it ends at the limit.
    const made = root({
      copy: [],
      files: { "node_modules/planted-idle.js": "setTimeout(() => process.exit(0), 3000);\n" },
      linkNodeModules: false,
    });

    let thrown: unknown;
    try {
      runTool(made, "planted-idle.js", [], { timeoutMs: 500 });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("planted-idle.js did not finish within 500 ms");
    expect(((thrown as Error).cause as NodeJS.ErrnoException).code).toBe("ETIMEDOUT");
  }, 10_000);
});
