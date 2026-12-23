/**
 * No string or JSX text of the agent rail holds an em or en dash.
 *
 * The rail is product copy the user reads, and its sentences are written with commas, colons and full stops. The
 * files read and what counts as prose are described in tests/helpers/rail-prose.ts; comments are never read.
 *
 * An exemption names a file and the declaration that holds the text, with the reason it stays. It is strict: an
 * exemption whose declaration no longer holds a dash fails the guard, so the list only shrinks.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { dashFindings, railProseFiles } from "../helpers/rail-prose";

const ROOT = resolve(import.meta.dir, "../..");

/** `file: declaration` to the reason its dash stays. */
const EXEMPTIONS: Readonly<Record<string, string>> = {};

const key = (finding: { file: string; declaration: string }): string => `${finding.file}: ${finding.declaration}`;

async function railFindings() {
  const files = await railProseFiles(ROOT);
  return dashFindings(files.map((file) => ({ path: file, text: readFileSync(resolve(ROOT, file), "utf8") })));
}

describe("no dash in the agent rail's prose", () => {
  test("the scanner finds a dash in a string, in each part of a template and in JSX text, and none in a comment", async () => {
    const source = [
      "// a comment \u2014 never prose",
      "/* a block comment \u2013 never prose */",
      'const plain = "a string \u2014 with a dash";',
      "const bare = `a template \u2013 with no substitution`;",
      "function parts(a: string, b: string) {",
      "  return `head \u2014 ${a} middle \u2013 ${b} tail \u2014`;",
      "}",
      "const clean = `no dash ${plain}`;",
      "export function View() {",
      "  return <p>JSX text \u2014 read too {clean}</p>;",
      "}",
    ].join("\n");
    const found = (await dashFindings([{ path: "planted.tsx", text: source }])).map(
      (finding) => `${finding.declaration}: ${finding.text}`,
    );
    expect(found).toEqual([
      "plain: a string \u2014 with a dash",
      "bare: a template \u2013 with no substitution",
      "parts: head \u2014",
      "parts: middle \u2013",
      "parts: tail \u2014",
      "View: JSX text \u2014 read too",
    ]);
  });

  test("the rail's files are the rail's directory and the library modules it reaches by value", async () => {
    const files = await railProseFiles(ROOT);
    expect(files).toContain("src/components/agent/AgentPanel.tsx");
    expect(files).toContain("src/lib/agent/posture.ts");
    expect(files.every((file) => file.startsWith("src/components/agent/") || file.startsWith("src/lib/agent/"))).toBe(
      true,
    );
  });

  test("no string or JSX text of the agent rail's modules holds an em or en dash", async () => {
    const found = (await railFindings())
      .filter((finding) => !Object.hasOwn(EXEMPTIONS, key(finding)))
      .map((finding) => `${key(finding)}: ${finding.text}`);
    expect(found, "write the sentence with a comma, a colon or a full stop").toEqual([]);
  });

  test("every exemption still holds a dash", async () => {
    const held = new Set((await railFindings()).map(key));
    const stale = Object.keys(EXEMPTIONS).filter((exempt) => !held.has(exempt));
    expect(stale, "the dash is gone: delete the exemption").toEqual([]);
  });
});
