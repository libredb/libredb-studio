/** The token label Studio writes itself (src/lib/mcp/token-label.ts), and that a browser can load the module. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { newMcpTokenLabel } from "@/lib/mcp/token-label";
import { acceptedText } from "@/lib/settings/accepted";

test("a new label says when it was made, in UTC, and no two are the same", () => {
  const now = new Date("2026-12-24T23:30:00-05:00");
  const labels = Array.from({ length: 50 }, () => newMcpTokenLabel(now));
  for (const label of labels) expect(label).toMatch(/^studio-2026-12-25-[a-z0-9]{4}$/);
  // 50 draws of 1.7 million meet once in about 1,400 runs, and twice in one run practically never.
  expect(new Set(labels).size).toBeGreaterThan(48);
  expect(newMcpTokenLabel()).toStartWith(`studio-${new Date().toISOString().slice(0, 4)}`);
});

test("it is a label the page takes as it stands", () => {
  const label = newMcpTokenLabel();
  expect(acceptedText("LIBREDB_MCP_TOKEN_LABEL", label)).toEqual({ text: label });
});

test("the module imports nothing", () => {
  const text = readFileSync(new URL("../../../src/lib/mcp/token-label.ts", import.meta.url), "utf8");
  expect(text).not.toMatch(/^import /m);
  expect(text).not.toMatch(/(import|require)\(/);
});
