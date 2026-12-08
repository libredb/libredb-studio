/**
 * The two facts of `docs/MCP.md` an operator copies or relies on, held to the code that decides them.
 *
 * A seed example an operator pastes has to load, so every fenced yaml block holding `connections:` is parsed by the
 * seed reader the server uses. The tools the document names are Studio's own: the metadata tools every engine shares.
 * A statement tool is declared by a provider package's statement language, so the document states the rule and names
 * no statement tool; the published catalog is installed so that every statement tool a published package declares is
 * one the document may not name.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { forgetServerCatalog, installServerCatalog } from "@/lib/db/server-catalog";
import { mcpStatementSurface } from "@/lib/mcp/tools/statement-arms";
import { parseSeedConfigText } from "@/lib/seed/sources/config-text";
import { publishedServerCatalog } from "../helpers/planted-client-catalog";
import { registeredMcpToolNames } from "../helpers/mcp-tool-names";

beforeAll(() => installServerCatalog(publishedServerCatalog()));
afterAll(forgetServerCatalog);

const ROOT = path.resolve(import.meta.dir, "../..");
const MCP_DOC_PATH = "docs/MCP.md";
/** Read when a test asks, so a missing document fails each test by its own assertion. */
const mcpDoc = (): string => readFileSync(path.join(ROOT, MCP_DOC_PATH), "utf8");

/** The bodies of the document's fenced blocks whose info string is `info`. */
function fencedBlocks(text: string, info: string): string[] {
  const blocks: string[] = [];
  let inside = false;
  let body: string[] | null = null;
  for (const line of text.split("\n")) {
    const fence = /^\s*```(\S*)/.exec(line);
    if (fence !== null) {
      if (inside && body !== null) blocks.push(body.join("\n"));
      body = !inside && fence[1] === info ? [] : null;
      inside = !inside;
    } else if (inside && body !== null) body.push(line);
  }
  return blocks;
}

/** The tool names of the rows of the document's Tools table: a row's first cell, in backticks. */
function toolRows(text: string): string[] {
  const section = text.split("\n## Tools\n")[1]?.split(/\n## /)[0] ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => /^\| `([^`]+)`/.exec(line)?.[1] ?? "");
}

describe("docs/MCP.md", () => {
  test("every fenced yaml block holding connections: loads with SeedConfigSchema", () => {
    const seeds = fencedBlocks(mcpDoc(), "yaml").filter((body) => /^connections:/m.test(body));
    expect(seeds.length).toBeGreaterThan(0);
    const refused = seeds.flatMap((body) => {
      try {
        parseSeedConfigText(body, MCP_DOC_PATH, "yaml", false);
        return [];
      } catch (error) {
        return [(error as Error).message];
      }
    });
    expect(refused).toEqual([]);
  });

  test("docs/MCP.md names every tool Studio's own registry serves, and no other", () => {
    const statementTools = new Set<string>(mcpStatementSurface().tools);
    const own = registeredMcpToolNames().filter((name) => !statementTools.has(name));
    // Non-vacuity on both sides: Studio serves metadata tools, and the published packages declare statement tools.
    expect(own.length).toBeGreaterThan(0);
    expect(statementTools.size).toBeGreaterThan(0);
    const doc = mcpDoc();
    expect([...toolRows(doc)].sort()).toEqual([...own].sort());
    expect([...statementTools].filter((tool) => doc.includes(tool))).toEqual([]);
  });
});
