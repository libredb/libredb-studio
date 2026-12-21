/**
 * A provider package's console request reader written on the SDK's console grammar, admitted through the `text`
 * request form: the agent's request line of a console language is the console's own request line, restricted to the
 * routes the package's reader lists, with no request kind of its own.
 *
 * One language is planted on a package engine granted it under the digest of its data
 * (tests/helpers/agent-package-catalog.ts, `mcpPackageLanguageCatalog`): the text form of 4,096 characters read whole
 * by `readAcmeConsole` (tests/helpers/planted-console-reader.ts), its reader's refusals `grammar`, `route-not-admitted`
 * and `name`, each sentence carrying a marker generated at run time (tests/helpers/declared-agent-language.ts). The
 * reader check's child is bundled with Bun.build({ target: "node" }) and run under Node with a 256 MiB heap and a 20 s
 * timeout; paths are joined by `path.join`, so every platform reaches the same step.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import type { AgentRequestRefusal, AgentRequestTextForm, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { runRequestReaderCheck } from "@libredb/provider-sdk/testing";
import type { AgentDeclaredLanguageId } from "@/lib/agent/agent-manifest";
import { languageServer } from "@/lib/agent/languages/server";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { type McpStatementTool, mcpStatementArm } from "@/lib/mcp/tools/statement-arms";
import { mcpPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { acmereadData } from "../../../helpers/declared-agent-language";
import { withCatalog } from "../../../helpers/package-catalog";
import { readAcmeConsole } from "../../../helpers/planted-console-reader";
import { sdkTestingModule } from "../../../helpers/sdk-files";

const ROOT = path.resolve(import.meta.dir, "../../../..");
const ENGINE = "acmeconsoleagent";
const TOOL = "run_acmeconsoleagent_read";

/** A refusal coded `code`, whose sentence carries a marker generated at run time and quotes no request. */
const refusal = (code: string): AgentRequestRefusal => ({ code, sentence: `Refused as ${code} ${randomUUID()}.` });

/** The planted console language: `acmeread`'s texts and MCP tool, its request the text form read by its reader. */
function consoleLanguageData(): NonNullable<StatementLanguageData> {
  const data = acmereadData("acmeconsole", TOOL);
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  const form: AgentRequestTextForm = {
    kind: "text",
    maxCharacters: 4096,
    refusals: { tooLong: refusal("too-long"), empty: refusal("empty") },
    reader: "readAcmeConsole",
    readerRefusals: {
      failed: refusal("reader-failed"),
      answered: [refusal("grammar"), refusal("route-not-admitted"), refusal("name")],
    },
  };
  return { ...data, agent: { ...agent, request: form } };
}

/** Each request of the corpus and the code it is refused by, or null where it is admitted. */
const CORPUS: readonly (readonly [string, string | null])[] = [
  ["GET /collections", null],
  ["GET /collections/docs", null],
  ['POST /collections/docs/points/query\n{"limit": 3}', null],
  ['POST /collections/docs/points/delete\n{"points": [1]}', "route-not-admitted"],
  ["DELETE /collections/docs", "grammar"],
  ["GET /nowhere", "grammar"],
  ["GET https://elsewhere.example/collections", "grammar"],
  ['POST /collections/docs/points/query\n{"limit": 3,}', "grammar"],
  ["GET /collections/a%2Fb", "name"],
  ["GET /collections/..", "name"],
  ["   ", "empty"],
  [`GET /collections/${"d".repeat(4096)}`, "too-long"],
];

/** Pairs of spellings of one request, each admitted with one identity. */
const SPELLINGS: readonly (readonly [string, string])[] = [
  ["GET /collections", "GET collections"],
  ["GET /collections/docs", "# the docs collection\nGET /collections/docs"],
  ['POST /collections/docs/points/query\n{"limit": 3}', 'POST collections/docs/points/query\n{ "limit" : 3 }'],
];

describe("a package's console request reader", () => {
  test("a package's console request reader on the SDK's grammar admits its listed routes and refuses the rest by its declared sentences, in agent mode and through its MCP tool", async () => {
    const data = consoleLanguageData();
    const form = data.agent?.request as AgentRequestTextForm;
    const declared = new Map<string, string>([
      [form.refusals.tooLong.code, form.refusals.tooLong.sentence],
      [form.refusals.empty.code, form.refusals.empty.sentence],
      ...(form.readerRefusals?.answered ?? []).map(({ code, sentence }) => [code, sentence] as const),
    ]);
    await withCatalog(
      mcpPackageLanguageCatalog({
        id: ENGINE,
        data,
        functions: { readAcmeConsole: readAcmeConsole as ProviderFunction },
      }),
      () => {
        const server = languageServer(data.name as AgentDeclaredLanguageId);
        const resolution = createCanonicalOperationRegistry().resolve(`${data.name}.query.read`);
        if (resolution.kind !== "resolved") throw new Error(`${data.name}.query.read is not registered`);
        const { inputSchema } = resolution.descriptor;
        const arm = mcpStatementArm(TOOL as McpStatementTool);
        for (const [text, code] of CORPUS) {
          const admitted = server.admit?.(text) ?? null;
          const fenced = arm.fence(text, ENGINE as never);
          const parsed = inputSchema.safeParse({ statement: text });
          if (code === null) {
            expect({ text, admitted, fenced, parsed: parsed.success }).toEqual({
              text,
              admitted: null,
              fenced: null,
              parsed: true,
            });
            continue;
          }
          // The declared code and sentence, the same in agent mode and through the MCP tool, quoting no request.
          expect({ text, code: admitted?.code, message: admitted?.message }).toEqual({
            text,
            code,
            message: declared.get(code),
          });
          expect(fenced).toContain(`(${code}). ${declared.get(code)}`);
          expect(parsed.success).toBe(false);
          if (text.trim() !== "") expect(admitted?.message.includes(text.trim())).toBe(false);
        }
        // Two spellings of one request share one identity, and two requests have two.
        for (const [one, other] of SPELLINGS) {
          expect([one, server.admit?.(other) ?? null]).toEqual([one, null]);
          expect(server.fingerprint(other)).toBe(server.fingerprint(one));
        }
        const identities = new Set(SPELLINGS.map(([one]) => server.fingerprint(one)));
        expect(identities.size).toBe(SPELLINGS.length);
      },
    );
  });

  describe("under the SDK's check", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "planted-console-reader-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    test("the planted console reader never throws, answers alike and stays under the budget", async () => {
      const options = {
        seeds: ["GET /collections", "GET /collections/docs", 'POST /collections/docs/points/query\n{"limit": 3}'],
        tokens: [
          "GET",
          "POST",
          " ",
          "/",
          "collections",
          "docs",
          "points",
          "query",
          "delete",
          "\n",
          "{",
          "}",
          "%2F",
          "#",
        ],
        maxCharacters: 4096,
        refusalCodes: ["grammar", "route-not-admitted", "name"],
      };
      const entry = path.join(dir, "console.ts");
      writeFileSync(
        entry,
        [
          `import { checkRequestReader } from ${JSON.stringify(sdkTestingModule())};`,
          `import { readAcmeConsole } from ${JSON.stringify(path.join(ROOT, "tests/helpers/planted-console-reader.ts"))};`,
          `const report = checkRequestReader(readAcmeConsole, ${JSON.stringify(options)});`,
          'process.stdout.write(JSON.stringify(report) + "\\n");',
          "",
        ].join("\n"),
      );
      const build = await Bun.build({ entrypoints: [entry], target: "node", format: "esm", outdir: dir });
      if (!build.success) throw new Error(`Bun.build could not bundle the child: ${build.logs.join("\n")}`);
      const node = Bun.which("node");
      if (node === null) throw new Error("No node on PATH: the request reader check runs under Node");
      const run = runRequestReaderCheck({
        node,
        module: path.join(dir, "console.js"),
        heapLimitMiB: 256,
        timeoutMs: 20_000,
      });
      if (run.kind !== "checked") throw new Error(`the console child ended: ${JSON.stringify(run)}`);
      console.info(`planted console reader: worst settled ${run.report.worstSettledMs.toFixed(3)} ms`);
      expect(run.report.findings).toEqual([]);
      expect(run.report.inputs).toBeGreaterThan(6_000);
    });
  });
});
