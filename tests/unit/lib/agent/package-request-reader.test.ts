/**
 * A provider package's request reader, end to end on planted packages: a language whose declared request form names
 * its package's reader is admitted by one admission, the form first and then the reader, on agent mode's path
 * (`languageServer(...).admit`), the run descriptor's input schema and MCP's statement fence alike; the browser's
 * served client catalog carries neither the reader's name nor its refusals; and each planted reader passes the SDK's
 * request reader check in a bounded Node child.
 *
 * Two languages are planted (tests/helpers/declared-agent-language.ts), each on its own package engine granted its
 * language under the digest of its data (tests/helpers/agent-package-catalog.ts, `mcpPackageLanguageCatalog`): the
 * object form `acmereadReaderData`, read by `readAcmeRequest`, and the text form `acmetextData`, read by
 * `readAcmeText` (tests/helpers/planted-request-readers.ts). Every declared sentence carries a marker generated at run
 * time. The reader check's children are bundled from temporary entries with Bun.build({ target: "node" }) and run
 * under Node with a 256 MiB heap and a 20 s timeout; paths are joined by `path.join` and the child's last line is read
 * with a trailing carriage return removed, so every platform reaches the same step.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderFunction } from "@libredb/provider-sdk/calls";
import type { AgentRequestRefusal, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { runRequestReaderCheck } from "@libredb/provider-sdk/testing";
import type { AgentDeclaredLanguageId } from "@/lib/agent/agent-manifest";
import { languageServer } from "@/lib/agent/languages/server";
import { servedClientCatalog } from "@/lib/catalog/served-client-catalog";
import { createCanonicalOperationRegistry } from "@/lib/db/operations/descriptors";
import { type McpStatementTool, mcpStatementArm } from "@/lib/mcp/tools/statement-arms";
import { mcpPackageLanguageCatalog } from "../../../helpers/agent-package-catalog";
import { acmereadReaderData, acmetextData } from "../../../helpers/declared-agent-language";
import { withCatalog } from "../../../helpers/package-catalog";
import { readAcmeRequest, readAcmeText } from "../../../helpers/planted-request-readers";
import { sdkTestingModule } from "../../../helpers/sdk-files";

const ROOT = path.resolve(import.meta.dir, "../../../..");

/** One planted reader language: its engine, its data, its MCP tool, its reader and a corpus of its requests. */
interface PlantedLanguage {
  readonly id: string;
  readonly data: NonNullable<StatementLanguageData>;
  readonly tool: string;
  readonly functions: Readonly<Record<string, ProviderFunction>>;
  readonly corpus: readonly string[];
}

const PLANTED: readonly PlantedLanguage[] = [
  {
    id: "acmereaderobject",
    data: acmereadReaderData("acmereaderobject", "run_acmereaderobject_read"),
    tool: "run_acmereaderobject_read",
    functions: { readAcmeRequest: readAcmeRequest as ProviderFunction },
    corpus: [
      '{"read":"topics"}',
      '{ "limit": 5, "read": "topics" }',
      '{"read":"offsets","topic":"orders"}',
      '{"read":"offsets","topic":"withheld"}',
      '{"read":"offsets"}',
      '{"read":"brokers"}',
      '{"read":"topics","read":"topics"}',
      "[1]",
      "   ",
      "x".repeat(257),
    ],
  },
  {
    id: "acmereadertext",
    data: acmetextData("acmereadertext", "run_acmereadertext_read"),
    tool: "run_acmereadertext_read",
    functions: { readAcmeText: readAcmeText as ProviderFunction },
    corpus: ["get sysname", "get ifinoctets1", "walk system", "get", "GET sysname", "   ", "g".repeat(257)],
  },
];

/** Every refusal `data` declares: its form's, its rules' and its reader's. */
function declaredRefusals(data: NonNullable<StatementLanguageData>): readonly AgentRequestRefusal[] {
  const found: AgentRequestRefusal[] = [];
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) return;
    const record = value as Record<string, unknown>;
    if (typeof record.code === "string" && typeof record.sentence === "string") {
      found.push(record as unknown as AgentRequestRefusal);
      return;
    }
    for (const member of Object.values(record)) visit(member);
  };
  visit(data.agent?.request);
  return found;
}

describe("a planted package's request reader", () => {
  test("a planted package's reader admits through one admission on agent mode's path, the run descriptor and MCP's fence", async () => {
    for (const planted of PLANTED) {
      const { id, data, tool, functions, corpus } = planted;
      const declared = declaredRefusals(data);
      await withCatalog(mcpPackageLanguageCatalog({ id, data, functions }), () => {
        const server = languageServer(data.name as AgentDeclaredLanguageId);
        const resolution = createCanonicalOperationRegistry().resolve(`${data.name}.query.read`);
        if (resolution.kind !== "resolved") throw new Error(`${data.name}.query.read is not registered`);
        const { inputSchema } = resolution.descriptor;
        const arm = mcpStatementArm(tool as McpStatementTool);
        let refusedCount = 0;
        for (const text of corpus) {
          const admitted = server.admit?.(text) ?? null;
          const parsed = inputSchema.safeParse({ statement: text });
          const fenced = arm.fence(text, id as never);
          if (admitted === null) {
            expect({ text, parsed: parsed.success, fenced }).toEqual({ text, parsed: true, fenced: null });
            continue;
          }
          refusedCount += 1;
          // The declared refusal's code and sentence, the same on all three paths.
          expect({
            text,
            declared: declared.some(({ code, sentence }) => code === admitted.code && sentence === admitted.message),
          }).toEqual({ text, declared: true });
          expect(fenced).toContain(`(${admitted.code}). ${admitted.message}`);
          if (text.length <= (data.agent?.request.maxCharacters ?? 0)) {
            expect({ text, issue: parsed.success ? null : parsed.error.issues[0]?.message }).toEqual({
              text,
              issue: admitted.message,
            });
          } else {
            expect(parsed.success).toBe(false);
          }
        }
        // Vacuity: the corpus holds requests each path admits and requests the reader refuses past the form.
        expect(refusedCount).toBeGreaterThan(0);
        expect(refusedCount).toBeLessThan(corpus.length);
      });
    }
  });

  test("the served client catalog carries no reader name and no reader refusal", async () => {
    for (const { id, data, functions } of PLANTED) {
      const form = data.agent?.request;
      if (form?.reader === undefined || form.readerRefusals === undefined) throw new Error("the plant names no reader");
      const readerTexts = [
        form.reader,
        form.readerRefusals.failed.sentence,
        ...form.readerRefusals.answered.map(({ sentence }) => sentence),
      ];
      const served = await withCatalog(
        mcpPackageLanguageCatalog({ id, data, functions }),
        () => servedClientCatalog().text,
      );
      // Vacuity: the catalog carries the planted engine.
      expect(served).toContain(`"${id}"`);
      for (const text of readerTexts) expect({ id, holds: served.includes(text) }).toEqual({ id, holds: false });
    }
  });
});

describe("the planted readers under the SDK's check", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "planted-request-readers-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("the planted readers never throw, answer alike and stay under the budget", async () => {
    const cases = [
      {
        name: "object",
        reader: "readAcmeRequest",
        options: {
          seeds: ['{"read":"topics"}', '{"read":"offsets","topic":"orders"}', '{"read":"offsets","topic":"withheld"}'],
          tokens: ["{", "}", '"read"', ":", '"topics"', '"offsets"', ",", '"topic"', '"orders"', '"limit"', "5"],
          maxCharacters: 256,
          refusalCodes: ["withheld-topic", "unreadable"],
        },
      },
      {
        name: "text",
        reader: "readAcmeText",
        options: {
          seeds: ["get sysname", "walk system"],
          tokens: ["get", " ", "sysname", "walk", "1"],
          maxCharacters: 256,
          refusalCodes: ["not-a-get"],
        },
      },
    ];
    const entries = cases.map(({ name, reader, options }) => {
      const entry = path.join(dir, `${name}.ts`);
      writeFileSync(
        entry,
        [
          `import { checkRequestReader } from ${JSON.stringify(sdkTestingModule())};`,
          `import { ${reader} } from ${JSON.stringify(path.join(ROOT, "tests/helpers/planted-request-readers.ts"))};`,
          `const report = checkRequestReader(${reader}, ${JSON.stringify(options)});`,
          'process.stdout.write(JSON.stringify(report) + "\\n");',
          "",
        ].join("\n"),
      );
      return entry;
    });
    const build = await Bun.build({ entrypoints: entries, target: "node", format: "esm", outdir: dir });
    if (!build.success) throw new Error(`Bun.build could not bundle the children: ${build.logs.join("\n")}`);
    const node = Bun.which("node");
    if (node === null) throw new Error("No node on PATH: the request reader check runs under Node");

    for (const { name } of cases) {
      const run = runRequestReaderCheck({
        node,
        module: path.join(dir, `${name}.js`),
        heapLimitMiB: 256,
        timeoutMs: 20_000,
      });
      if (run.kind !== "checked") throw new Error(`the ${name} child ended: ${JSON.stringify(run)}`);
      // The worst settled time on this runner, so each platform's first run shows the margin under the budget.
      console.info(`planted ${name} reader: worst settled ${run.report.worstSettledMs.toFixed(3)} ms`);
      expect({ name, findings: run.report.findings }).toEqual({ name, findings: [] });
      expect(run.report.inputs).toBeGreaterThan(6_000);
    }
  });
});
