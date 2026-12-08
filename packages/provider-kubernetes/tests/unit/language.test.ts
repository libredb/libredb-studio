/**
 * kubectl as data: the manifest's `statementLanguageData`, its text request form and the package's request reader at
 * the function table, held to the legacy language leg it replaces (Studio's kubectl agent language, the agent's
 * admission of a kubectl line, and the legacy labels' written-in sentence).
 *
 * tests/fixtures/legacy-fingerprints.json is the legacy admission's verdict and the legacy repair fingerprint
 * (`admitKubectlStatement` and `fingerprintKubectl`, on the branch's base tree) over the corpus the SDK's generator
 * builds from tests/helpers/reader-corpus.ts: each admitted line with its fingerprint, each refused one with its legacy
 * code and the first 16 hex digits of its fingerprint. tests/fixtures/legacy-language.json holds the legacy pack's
 * texts (the client, server, adapter and MCP facets of Studio's kubectl language, the admission's refusals and the
 * legacy written-in sentence), rendered for the fixed values it names. Both were written by the lane's generator from
 * Studio's tree, never typed.
 *
 * Ported from Studio's legacy admission and labels tests with their titles where the body is the same call: a legacy
 * `admitKubectlStatement` is the form's steps and then the package's reader, as Studio's declared admission runs them.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type RequestReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  type AgentRequestForm,
  admitDeclaredRequest,
  type EngineGrant,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import {
  KUBECTL_COMMAND_TABLE,
  KUBECTL_MAX_LABEL_COLUMNS,
  KUBECTL_MAX_TEXT_BYTES,
  KUBECTL_SENTENCES,
} from "../../src/commands";
import { KUBERNETES_PAGE_SIZE } from "../../src/constants";
import { kubectlRefusal } from "../../src/guard";
import record from "../../src/index";
import { KUBECTL_STATEMENT_EXAMPLES, kubectlStatementLanguage } from "../../src/language";
import { AGENT_PAGING_SENTENCE, readKubectlRun } from "../../src/paging";
import type { KubectlSentenceKey } from "../../src/parse";
import { KUBECTL_SENTENCE_CODES, readKubectlAgentRequest } from "../../src/request-reader";
import fingerprints from "../fixtures/legacy-fingerprints.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null) throw new Error("The language data states no agent leg.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const text = agent.text;

type Part = string | { readonly fill: string };

/** A text of the data, its fills filled from `values`; a fill with no value fails the case by name. */
function filled(parts: string | readonly Part[], values: Readonly<Record<string, string>> = {}): string {
  if (typeof parts === "string") return parts;
  return parts
    .map((part) => {
      if (typeof part === "string") return part;
      const value = values[part.fill];
      if (value === undefined) throw new Error(`no value for the fill ${part.fill}`);
      return value;
    })
    .join("");
}

/** What an agent line meets: the form's steps, then the package's reader through the entry's function table. */
function admit(line: string): RequestReading {
  const refused = admitDeclaredRequest(form, line);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const reader = record.functions?.kubernetes?.[form.reader] as (line: string) => RequestReading;
  return reader(line);
}

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

/** Studio's repair fingerprint of a line, as its declared adapter hashes it: the identity, or the raw text. */
function fingerprint(line: string): string {
  const reading = admit(line);
  return sha256(reading.admitted ? `${data.name}:${reading.identity}` : `${data.name}-raw:${line}`);
}

/** The declared sentence of a code, the form's steps' or the reader's. */
function sentence(code: string): string | undefined {
  const { tooLong, empty } = form.refusals;
  return [tooLong, empty, ...(form.readerRefusals?.answered ?? [])].find((refusal) => refusal?.code === code)?.sentence;
}

/** The corpus the fixture was written over, in its order. */
const corpus = requestReaderCorpus(READER_CORPUS);

/** The parser's constant sentences' keys, in their order. */
const SENTENCE_KEYS = Object.keys(KUBECTL_SENTENCES) as KubectlSentenceKey[];

/**
 * The code of the constant sentence the console refuses `line` with, or undefined where the form refuses it first, the
 * console admits it, or its sentence is built from the line. The console's sentences are legacy's byte for byte
 * (console/parse.test.ts holds them), and the legacy admission forwarded the parser's sentence, so this is the
 * constant sentence legacy answered the agent with.
 */
function constantSentenceCode(line: string): string | undefined {
  if (admitDeclaredRequest(form, line) !== null) return undefined;
  const run = readKubectlRun(line);
  if (run.ok) return undefined;
  const key = SENTENCE_KEYS.find((entry) => KUBECTL_SENTENCES[entry] === run.message);
  return key === undefined ? undefined : KUBECTL_SENTENCE_CODES[key];
}

/** One line for each rule code the reader declares, read straight by the reader: a rule whose sentence is built. */
const RULE_EXAMPLES: readonly (readonly [string, string])[] = [
  ["agent-paging", "get pods -n shop\n# libredb:page offset=0 limit=50"],
  ["too-large", `get pods # ${"x".repeat(KUBECTL_MAX_TEXT_BYTES)}`],
  ["shell", "get pods | grep web"],
  ["empty", "# nothing"],
  ["no-command", "kubectl -n shop"],
  ["unknown-command", "frobnicate pods"],
  ["not-read-only", "delete pod web-1 -n shop"],
  ["not-in-v1", "get --raw /metrics"],
  ["connection-flag", "get pods --context prod"],
  ["follow", "logs -f web-1"],
  ["one-type", "get pods,svc"],
  ["repeated-flag", "get pods -n a -n b"],
  ["bad-value", "get pods -n"],
  ["bad-arguments", `get pods ${Array.from({ length: KUBERNETES_PAGE_SIZE + 1 }, (_, i) => `p${i}`).join(" ")}`],
];

/** One line for each of the parser's constant sentences, read straight by the reader. */
const SENTENCE_EXAMPLES: Readonly<Record<KubectlSentenceKey, string>> = {
  empty: "# nothing",
  noCommand: "kubectl -n shop",
  follow: "logs -f web-1",
  oneType: "get pods,svc",
  typeSpelling: "get pod/a pods/b",
  outputFormat: "get pods -o bogus",
  watchListOnly: "get pod web -w",
  watchOutput: "get pods -w -o yaml",
  labelColumnsOutput: "get pods --show-labels -o name",
  namesAcrossNamespaces: "get pod web -A",
  namesWithSelector: "get pod web -l app=web",
  getNeedsType: "get",
  typeNameForm: "get pod/",
  typeNameMixed: "get pod/web api",
  describeOne: "describe all",
  logsTarget: "logs",
  logsSelectorAndName: "logs web -l app=web",
  logsContainerArgument: "logs web sidecar",
  logsContainerAndAll: "logs web -c app --all-containers",
  sinceBoth: "logs web --since=5m --since-time=2026-10-10T12:00:00Z",
  tail: "logs web --tail=5001",
  limitBytes: "logs web --limit-bytes=1048577",
  since: "logs web --since=0s",
  sinceTime: "logs web --since-time=yesterday",
  container: "logs web -c Sidecar",
  namespace: "get pods -n SHOP",
  requestTimeout: "get pods --request-timeout=0",
  watchWindow: "get pods -w --request-timeout=500ms",
  labelColumns: "get pods -L 'a b'",
  labelColumnsCount: `get pods -L ${Array.from({ length: KUBECTL_MAX_LABEL_COLUMNS + 1 }, (_, i) => `k${i}`).join(",")}`,
  selector: "get pods -l ''",
  topArguments: "top pod web",
  topSortBy: "top pod --sort-by=disk",
  eventsArguments: "events web",
  eventsFor: "events --for web",
  eventsTypes: "events --types=Error",
  noArguments: "version web",
  apiGroup: "api-resources --api-group=Bad_Group",
  verbs: "api-resources --verbs=GET",
  apiResourcesOutput: "api-resources -o json",
  explainTarget: "explain",
  apiVersion: "explain pods --api-version=apps/x1",
  canIArguments: "auth can-i list",
  canIList: "auth can-i --list pods",
  canIVerb: "auth can-i LIST pods",
  nonResourceUrl: "auth can-i get /logs",
  subresource: "auth can-i get pods --subresource=Log",
};

const CONSOLE_READS = [
  "get pods -n shop",
  "kubectl get pods --namespace=shop -l app=web",
  "get deploy web -n shop -o yaml",
  "describe pod web-1 -n shop",
  "logs web-1 -n shop --tail=50",
  "top pod -n shop",
  "events -n shop --types=Warning",
  "api-resources --namespaced=true",
  "explain pods.spec.containers",
  "auth can-i list secrets -n shop",
  "auth whoami",
  "version",
];

const CONSOLE_REFUSALS: readonly (readonly [string, string])[] = [
  ["delete pod web-1 -n shop", "not-read-only"],
  ["exec web-1 -- sh", "not-read-only"],
  ["port-forward web-1 8080", "not-read-only"],
  ["get pods | grep web", "shell"],
  ["", "empty"],
  ["logs -f web-1", "follow"],
  ["get pods,svc", "one-type"],
];

describe("admitKubectlStatement", () => {
  test.each(CONSOLE_READS)("admits %s", (statement) => {
    expect(admit(statement)).toMatchObject({ admitted: true });
  });

  test.each(CONSOLE_REFUSALS)("refuses %s with the console's own code", (statement, code) => {
    expect(admit(statement)).toEqual({ admitted: false, refusal: code });
  });

  test("the paging clause is refused, so a read is narrowed rather than paged", () => {
    expect(admit("get pods -n shop\n# libredb:page offset=0 limit=50")).toEqual({
      admitted: false,
      refusal: "agent-paging",
    });
    expect(sentence("agent-paging")).toBe(AGENT_PAGING_SENTENCE);
  });

  test("a paging clause under a statement that cannot page gets the agent's sentence, not the console's", () => {
    // The console's sentence says the line applies to the list form of a get, which invites the model to rewrite the
    // read as one; on the agent path no read is paged at all.
    const line = "describe pod web -n shop\n# libredb:page offset=0 limit=50";
    expect(readKubectlRun(line)).toMatchObject({ ok: false, code: "paging-clause" });
    expect(admit(line)).toEqual({ admitted: false, refusal: "agent-paging" });
  });

  test("4,096 characters are admitted and 4,097 are not", () => {
    const at = `get pods -n shop -l app=${"a".repeat(form.maxCharacters - 24)}`;
    expect(at.length).toBe(form.maxCharacters);
    expect(admit(at)).not.toEqual({ admitted: false, refusal: "agent-too-large" });
    expect(admit(`${at}a`)).toEqual({ admitted: false, refusal: "agent-too-large" });
  });

  test("multi-byte text is measured in characters, the contract the model reads", () => {
    const line = `get pods -n shop -l app=${"é".repeat(form.maxCharacters - 24)}`;
    expect(admit(line)).not.toEqual({ admitted: false, refusal: "agent-too-large" });
  });
});

describe("the request form and its reader", () => {
  test("a line is read by the package's reader, and its identity is the parsed statement's", () => {
    expect(data.name).toBe("kubectl");
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(form.reader).toBe("kubectlAgentRequest");
    expect(record.functions?.kubernetes?.[form.reader]).toBe(readKubectlAgentRequest);
    expect(admit("version")).toEqual({ admitted: true, identity: '{"page":null,"statement":{"command":"version"}}' });
    // The flags' order and spelling make one read; another namespace another.
    const one = admit("get pods -n shop -l app=web");
    expect(admit("kubectl get pods -l app=web --namespace=shop")).toEqual(one);
    expect(admit("get pods -n web -l app=web")).not.toEqual(one);
  });

  test("the fingerprint of every corpus line is legacy's, but a line refused only for its paging line", () => {
    expect(sha256(JSON.stringify(corpus))).toBe(fingerprints.corpusSha256);
    expect(fingerprints.verdicts).toHaveLength(corpus.length);
    let admitted = 0;
    const differing = corpus.flatMap((line, index) => {
      const verdict = fingerprints.verdicts[index] as readonly unknown[];
      const ours = fingerprint(line);
      if (verdict[0] === 1) {
        admitted += 1;
        return ours === verdict[1] ? [] : [{ line, legacy: verdict, ours }];
      }
      return ours.slice(0, 16) === verdict[2] ? [] : [{ line, legacy: verdict, ours }];
    });
    expect(admitted).toBe(535);
    // Answer change A6: legacy fingerprinted a line that parses and is refused only for its paging line by its parse,
    // and the declared adapter fingerprints every refused line by its text.
    expect(differing.map(({ legacy: verdict }) => verdict[1])).toEqual(differing.map(() => "agent-paging"));
    expect(differing.every(({ line }) => readKubectlRun(line).ok)).toBe(true);
    expect(differing.length).toBeGreaterThan(0);
  });

  test("every line is admitted or refused as the legacy admission did, by the code of its rule or its constant sentence", () => {
    let constant = 0;
    type Differing = { readonly line: string; readonly legacy: readonly unknown[]; readonly reading: RequestReading };
    const differing = corpus.flatMap((line, index): Differing[] => {
      const verdict = fingerprints.verdicts[index] as readonly unknown[];
      const reading = admit(line);
      if (reading.admitted) return verdict[0] === 1 ? [] : [{ line, legacy: verdict, reading }];
      // Where legacy answered one of the parser's constant sentences, the reader answers that sentence's code, and
      // the code of the legacy rule otherwise.
      const code = constantSentenceCode(line);
      if (code !== undefined) constant += 1;
      const same = verdict[0] === 0 && (code ?? verdict[1]) === reading.refusal;
      return same ? [] : [{ line, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    expect(constant).toBeGreaterThan(0);
    // The form's own steps: past the bound and blank keep the legacy codes and sentences.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(form.refusals.empty).toEqual({
      code: legacy.admission.empty.code,
      sentence: legacy.admission.empty.message,
    });
    expect(form.refusals.empty).toEqual(form.readerRefusals?.answered.find(({ code }) => code === "empty") as never);
    expect(admit(" \n")).toEqual({ admitted: false, refusal: "empty" });
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = form.readerRefusals?.answered.map((refusal) => refusal.code) ?? [];
    const answered = new Set<string>();
    const read = [
      ...corpus.filter((line) => admitDeclaredRequest(form, line) === null),
      ...RULE_EXAMPLES.map(([, line]) => line),
      ...Object.values(SENTENCE_EXAMPLES),
    ];
    for (const line of read) {
      const reading = readKubectlAgentRequest(line);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    expect([...answered].sort()).toEqual([...declared].sort());
    // The rules' codes, then one code for each constant sentence, its key's words joined by hyphens; four of them
    // (empty, no-command, follow, one-type) are the code of the one rule that sentence was legacy's only one for.
    const sentenceCodes = SENTENCE_KEYS.map((key) => KUBECTL_SENTENCE_CODES[key]);
    expect(declared).toEqual([...new Set([...RULE_EXAMPLES.map(([code]) => code), ...sentenceCodes])]);
    expect(new Set(sentenceCodes).size).toBe(SENTENCE_KEYS.length);
    for (const key of SENTENCE_KEYS) {
      expect([key, KUBECTL_SENTENCE_CODES[key]]).toEqual([
        key,
        key.replace(/[A-Z]/g, (upper) => `-${upper.toLowerCase()}`),
      ]);
    }
    for (const [code, line] of RULE_EXAMPLES) {
      expect([code, readKubectlAgentRequest(line)]).toEqual([code, { admitted: false, refusal: code }]);
    }
    for (const key of SENTENCE_KEYS) {
      expect([key, readKubectlAgentRequest(SENTENCE_EXAMPLES[key])]).toEqual([
        key,
        { admitted: false, refusal: KUBECTL_SENTENCE_CODES[key] },
      ]);
    }
  });

  test("the refusal sentence codes are exactly the ones the reader answers, written out", () => {
    // A stored code is never renamed, so each is written out here rather than derived from its key: a change to one
    // code fails this title by name.
    expect(KUBECTL_SENTENCE_CODES).toEqual({
      empty: "empty",
      noCommand: "no-command",
      follow: "follow",
      oneType: "one-type",
      typeSpelling: "type-spelling",
      outputFormat: "output-format",
      watchListOnly: "watch-list-only",
      watchOutput: "watch-output",
      labelColumnsOutput: "label-columns-output",
      namesAcrossNamespaces: "names-across-namespaces",
      namesWithSelector: "names-with-selector",
      getNeedsType: "get-needs-type",
      typeNameForm: "type-name-form",
      typeNameMixed: "type-name-mixed",
      describeOne: "describe-one",
      logsTarget: "logs-target",
      logsSelectorAndName: "logs-selector-and-name",
      logsContainerArgument: "logs-container-argument",
      logsContainerAndAll: "logs-container-and-all",
      sinceBoth: "since-both",
      tail: "tail",
      limitBytes: "limit-bytes",
      since: "since",
      sinceTime: "since-time",
      container: "container",
      namespace: "namespace",
      requestTimeout: "request-timeout",
      watchWindow: "watch-window",
      labelColumns: "label-columns",
      labelColumnsCount: "label-columns-count",
      selector: "selector",
      topArguments: "top-arguments",
      topSortBy: "top-sort-by",
      eventsArguments: "events-arguments",
      eventsFor: "events-for",
      eventsTypes: "events-types",
      noArguments: "no-arguments",
      apiGroup: "api-group",
      verbs: "verbs",
      apiResourcesOutput: "api-resources-output",
      explainTarget: "explain-target",
      apiVersion: "api-version",
      canIArguments: "can-i-arguments",
      canIList: "can-i-list",
      canIVerb: "can-i-verb",
      nonResourceUrl: "non-resource-url",
      subresource: "subresource",
    });
  });

  test("a declared sentence is legacy's wherever legacy's was a constant sentence, and quotes no part of a line", () => {
    // Each of the parser's constant sentences is declared byte for byte under its own code.
    for (const key of SENTENCE_KEYS) {
      expect([key, sentence(KUBECTL_SENTENCE_CODES[key])]).toEqual([key, KUBECTL_SENTENCES[key]]);
    }
    expect(sentence("agent-paging")).toBe(AGENT_PAGING_SENTENCE);
    const tooLarge = readKubectlRun(`get pods # ${"x".repeat(KUBECTL_MAX_TEXT_BYTES)}`);
    expect(tooLarge.ok ? undefined : tooLarge.message).toBe(sentence("too-large"));
    // Answer change A13: a refusal whose legacy sentence was built from the line, naming a word, a flag, a number or
    // a place of it, answers one fixed sentence naming its rule.
    for (const code of ["shell", "unknown-command", "not-in-v1", "not-read-only", "connection-flag"])
      expect([code, sentence(code)?.endsWith(" Nothing was sent.")]).toEqual([code, true]);
    expect(sentence("unknown-command")).toStartWith("The first word is not a kubectl command this console runs");
    expect(form.readerRefusals?.failed).toEqual({
      code: "unreadable",
      sentence: "The statement could not be read. Nothing was sent.",
    });
    for (const refusal of form.readerRefusals?.answered ?? []) {
      for (const part of ["frobnicate", "SHOP", "grep", "prod", "at line", ", column "]) {
        expect([refusal.code, refusal.sentence.includes(part)]).toEqual([refusal.code, false]);
      }
    }
  });
});

describe("the language's words", () => {
  test("the language's words are the legacy pack's words, filled as legacy filled them", () => {
    expect(text.copy).toEqual({
      subject: legacy.copy.subject,
      noun: legacy.copy.noun,
      writes: legacy.copy.writes,
      reached: legacy.copy.reached,
      defect: legacy.copy.defect,
    });
    // The argument Studio fixes for a declared language is the legacy one.
    expect(legacy.copy.argument).toBe("statement");
    const { planDeliverable, toolDescription, toolRule, classifierDescription, objective } = legacy.investigation;
    expect(text.investigation).toEqual({
      classifierDescription,
      objective,
      toolDescription,
      toolRule,
      planDeliverable,
    } as never);
    const { budget } = legacy.posture;
    const values = { rows: String(budget.maxResultRows), seconds: String(budget.statementTimeoutMs / 1000) };
    expect(filled(text.posture.qualifier, values)).toBe(legacy.posture.qualifier);
    expect(filled(text.posture.title, values)).toBe(legacy.posture.title);
    expect(filled(text.posture.body, values)).toBe(legacy.posture.body);
    expect(filled(text.posture.handover, values)).toBe(legacy.posture.handover);
    // The shared plan posture holds, as the legacy pack stated no plan arm.
    expect(text.posture.plan ?? null).toBeNull();
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    expect(legacy.grounding.relations).toBe(false);
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    expect(legacy.readOperation).toBe(`${data.name}.query.read`);
  });

  test("the investigation and the data analysis are kubectl's: the same tools, verifiers and no auto-execution", () => {
    // Studio's declared composers fix both workflows' tools, narrowed extras, verifiers and requirements; these are
    // the legacy variants' own, so a declared language that states the data analysis group runs both as legacy did.
    expect(legacy.investigation).toMatchObject({
      tools: ["run_read_query", "compose_report"],
      narrowedExtras: [],
      canAutoExecute: false,
      requires: [],
      verifier: "agent-investigation.1",
    });
    expect(legacy.dataAnalysis).toMatchObject({
      tools: ["run_read_query", "present_answer", "compose_report"],
      narrowedExtras: ["present_answer"],
      canAutoExecute: false,
      requires: [],
      verifier: "agent-data-analysis.1",
      planDeliverable: "inherits",
    });
    const analysis = text.dataAnalysis;
    if (analysis === undefined) throw new Error("The language states no data analysis.");
    expect(filled(analysis.classifierDescription)).toBe(legacy.dataAnalysis.classifierDescription);
    expect(filled(analysis.objective)).toBe(legacy.dataAnalysis.objective);
    // Studio closes the declared rule with its own presentation contract and report rules, one space apart, which the
    // legacy rule ended with.
    expect(`${filled(analysis.toolRule)} ${legacy.dataAnalysis.close}`).toBe(legacy.dataAnalysis.toolRule);
    expect(analysis.planStatement).toBeUndefined();
  });

  test("an ungrounded run is sent to a read it holds", () => {
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("a read refused past the row budget gets one advice naming each command's narrowing flags", () => {
    // Answer change A5: legacy chose one of four sentences by the command and a fifth for every other; the declared
    // advice reads no statement, so one sentence names each command's own flags, and every flag legacy named is in it.
    const advice = filled(text.advice.rowCap, { allowed: "200" });
    expect(advice).toStartWith("Ask for at most 200 rows: ");
    expect(advice).toEndWith("and run it again.");
    for (const flag of ["-n", "-l", "--field-selector", "--tail", "-c", "--for TYPE/NAME", "--types Warning"])
      expect([flag, advice.includes(flag)]).toEqual([flag, true]);
    for (const { text: legacyText } of legacy.advice.rowCap) expect(legacyText).toStartWith("Ask for at most ");
    expect(legacy.copy.adviceKeys).toEqual(["get", "top", "logs", "events"]);
  });

  test("the MCP tool is legacy's run_kubectl_read, its words filled as legacy filled them", () => {
    const mcp = agent.mcp;
    if (mcp == null) throw new Error("The language states no MCP tool.");
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.holdsNoTables).toBe(true);
    expect(legacy.mcp).toMatchObject({
      takesDatabase: false,
      strictInput: true,
      paging: "none",
      fence: "language-admission",
      holdsNoTables: true,
      answersWarnings: null,
      reached: legacy.copy.reached,
    });
    expect(mcp.answersWarnings).toBeUndefined();
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    const { engines, limits } = legacy.mcp.description;
    expect(filled(mcp.text.description, { engines, limits })).toBe(legacy.mcp.description.text);
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
  });

  test("Kubernetes's read-past text names one row as 1 row", () => {
    // The legacy words for each count, byte for byte: readPast in src/lib/agent/languages/kubectl/mcp.ts at 0ebdf19d0
    // wrote row in the singular for one row returned, whichever cap cut the result.
    const byCount = agent.mcp?.text.readPastByCount;
    if (byCount === undefined) throw new Error("The language data states no read-past text by count.");
    expect(agent.mcp?.text).not.toHaveProperty("readPast");
    const [many, one] = legacy.mcp.readPast;
    expect(one?.shown).toBe(1);
    expect(filled(byCount.many, { shown: String(many?.shown) })).toBe(many?.text);
    expect(filled(byCount.one)).toBe(one?.text);
  });

  test("the language is written in the legacy written-in sentence, which the ported builder writes", () => {
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(text.writtenIn).toBe(kubectlStatementLanguage());
    expect(KUBECTL_STATEMENT_EXAMPLES).toEqual(legacy.statementExamples as never);
  });

  test("the grant reviews this language data, by the digest of its canonical text", () => {
    const grants = composeEngineGrant(engine?.grants as EngineGrant).grants;
    expect(grants?.statementLanguage).toBe(data.name);
    expect(grants?.languageSha256).toBe(sha256(canonicalJsonText(data, "statement language")));
  });
});

describe("statementLanguage", () => {
  test("names every command and flag of the table, as the legacy labels' member did", () => {
    const written = kubectlStatementLanguage();
    for (const entry of KUBECTL_COMMAND_TABLE) {
      expect(written).toContain(entry.command);
      for (const flag of entry.flags) expect(written).toContain(`[${flag}]`);
    }
    expect(written).toContain("get TYPE [NAME ...] | TYPE/NAME ... [-n|--namespace]");
    expect(written).toContain("api-versions, explain TYPE[.FIELD ...] [--recursive]");
    expect(written).toStartWith("the kubectl command this editor runs: exactly one read-only command per run");
  });

  test("each example is a statement the parser runs", () => {
    for (const example of KUBECTL_STATEMENT_EXAMPLES) {
      expect(kubectlRefusal(example)).toBeUndefined();
      expect(kubectlStatementLanguage()).toContain(example);
    }
  });
});
