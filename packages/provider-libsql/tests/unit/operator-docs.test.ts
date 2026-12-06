/**
 * What the package's doc (docs/libsql.md) states for an operator: the agent section the grant's reason names, and the
 * measurements table, whose every number is the package's own, read from its source, so a row that disagrees with the
 * code fails.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import manifest from "../../libredb-provider.json" with { type: "json" };
import { AGENT_ENVELOPE_ALLOWANCE_BYTES, AGENT_WIRE_EXPANSION } from "../../src/agent-read";
import { DEFAULT_PORT, DEFAULT_TLS_PORT } from "../../src/connection";
import { ANSWER_MAX_BYTES, MAX_SOCKETS } from "../../src/hrana-transport";
import { AGENT_PROOF_TIMEOUT_MS } from "../../src/provider";

const DOC = readFileSync(path.join(import.meta.dir, "..", "..", "docs", "libsql.md"), "utf8");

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

describe("the doc", () => {
  test("the agent section the grant's statement read reason names is the doc's own heading", () => {
    const reason = manifest.engines[0]?.grants.reasons.statementRead ?? "";
    const heading = /packages\/provider-libsql\/docs\/libsql\.md, "([^"]+)"/.exec(reason)?.[1];
    expect(heading).toBeDefined();
    expect(DOC).toContain(`\n## ${heading}\n`);
  });

  test("the measurements table states the package's constants", () => {
    expect(manifest.engines[0]?.connection.defaults.port).toBe(DEFAULT_PORT);
    expect(Object.fromEntries(measurements())).toEqual({
      DEFAULT_PORT: String(DEFAULT_PORT),
      DEFAULT_TLS_PORT: String(DEFAULT_TLS_PORT),
      ANSWER_MAX_BYTES: String(ANSWER_MAX_BYTES),
      MAX_SOCKETS: String(MAX_SOCKETS),
      AGENT_PROOF_TIMEOUT_MS: String(AGENT_PROOF_TIMEOUT_MS),
      AGENT_WIRE_EXPANSION: String(AGENT_WIRE_EXPANSION),
      AGENT_ENVELOPE_ALLOWANCE_BYTES: String(AGENT_ENVELOPE_ALLOWANCE_BYTES),
    });
  });
});
