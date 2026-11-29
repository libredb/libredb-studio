/**
 * What the package's doc (docs/sparkplug.md) states for an operator: the accepted limitations of a convention that
 * lists no edge nodes and a read that cannot be cancelled, the agent heading the grant names, and the measurements
 * table, whose every number is the package's own, read from its source, so a row that disagrees with the code fails.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import {
  DEFAULT_WINDOW_SECONDS,
  KEEP_ALIVE_SECONDS,
  MAX_BYTES_PER_READ,
  MAX_MESSAGES_PER_READ,
  MAX_ROWS,
  MAX_WINDOW_SECONDS,
  SPARKPLUG_AGENT_MAX_ID_CHARACTERS,
  SPARKPLUG_AGENT_MIN_STATEMENT_MS,
  SPARKPLUG_DEFAULT_PORT,
} from "../../src/constants";

const DOC = readFileSync(path.join(import.meta.dir, "..", "..", "docs", "sparkplug.md"), "utf8");

/**
 * The paragraph of the doc that holds `sentence`: the run of non-blank lines around it, since the doc writes one
 * sentence per line and a blank line between paragraphs. Undefined where no paragraph holds it.
 */
function paragraphHolding(sentence: string): string | undefined {
  return DOC.split(/\n\s*\n/).find((paragraph) => paragraph.includes(sentence));
}

/** Whether `sentence` stands in a paragraph the doc opens as an accepted limitation. */
function acceptedLimitation(sentence: string): string | undefined {
  const paragraph = paragraphHolding(sentence);
  return paragraph?.startsWith("**Accepted limitation") ? paragraph : undefined;
}

/** The measurements table's rows, in the doc's "Measurements" section, each constant's name to the value it states. */
function measurements(): Map<string, string> {
  const start = DOC.indexOf("\n## Measurements\n");
  if (start < 0) throw new Error("the doc has no Measurements section");
  const rest = DOC.slice(start + 1);
  const end = rest.indexOf("\n## ");
  const section = end < 0 ? rest : rest.slice(0, end);
  const rows = section.split("\n").filter((line) => /^\| `[A-Za-z_]+` \| `[^`]+` \|/.test(line));
  return new Map(
    rows.map((line) => {
      const [, name, value] = /^\| `([A-Za-z_]+)` \| `([^`]+)` \|/.exec(line) as RegExpExecArray;
      return [name as string, value as string];
    }),
  );
}

describe("the doc's accepted limitations", () => {
  test("no read is ever complete, since Sparkplug has no command that lists edge nodes or devices", () => {
    const paragraph = acceptedLimitation(
      "Sparkplug has no command that lists edge nodes or devices, so no read is ever complete",
    );
    expect(paragraph).toBeDefined();
    expect(paragraph).toContain("may still exist");
  });

  test("a console read ends at the window it names, since the package cannot cancel a read", () => {
    expect(acceptedLimitation("a console read ends at the window it names, not at the call's deadline")).toBeDefined();
  });

  test("the id scope of an agent or MCP read is the broker's ACL and the connection's group", () => {
    expect(acceptedLimitation("the id scope is the broker's ACL and the connection's group")).toBeDefined();
  });

  test("the agent section the grant's statement read reason names is the doc's own heading", () => {
    const reason = manifest.engines[0]?.grants.reasons.statementRead ?? "";
    const heading = /packages\/provider-sparkplug\/docs\/sparkplug\.md, "([^"]+)"/.exec(reason)?.[1];
    expect(heading).toBeDefined();
    expect(DOC).toContain(`\n## ${heading}\n`);
  });
});

describe("the doc's measurements", () => {
  test("the measurements table states the package's constants", () => {
    expect(manifest.engines[0]?.connection.defaults.port).toBe(SPARKPLUG_DEFAULT_PORT);
    expect(Object.fromEntries(measurements())).toEqual({
      SPARKPLUG_DEFAULT_PORT: String(SPARKPLUG_DEFAULT_PORT),
      DEFAULT_WINDOW_SECONDS: String(DEFAULT_WINDOW_SECONDS),
      MAX_WINDOW_SECONDS: String(MAX_WINDOW_SECONDS),
      MAX_ROWS: String(MAX_ROWS),
      MAX_MESSAGES_PER_READ: String(MAX_MESSAGES_PER_READ),
      MAX_BYTES_PER_READ: String(MAX_BYTES_PER_READ),
      KEEP_ALIVE_SECONDS: String(KEEP_ALIVE_SECONDS),
      SPARKPLUG_AGENT_MAX_ID_CHARACTERS: String(SPARKPLUG_AGENT_MAX_ID_CHARACTERS),
      SPARKPLUG_AGENT_MIN_STATEMENT_MS: String(SPARKPLUG_AGENT_MIN_STATEMENT_MS),
    });
  });
});
