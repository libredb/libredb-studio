/**
 * etcdctl as data: the manifest's `statementLanguageData`, its confirmation facts and reader, its text request form and
 * the package's request reader at the function table, and its MCP tool, held to the legacy language leg it replaces.
 *
 * tests/fixtures/legacy-admission.json is the legacy admission's verdict (`admitEtcdctlStatement` with the legacy
 * reader, on the branch's base tree) over the corpus the SDK's generator builds from tests/helpers/reader-corpus.ts,
 * plus the form's own steps (past the bound, blank): each admitted command with its legacy repair fingerprint text, each
 * refused one with its legacy code. tests/fixtures/legacy-language.json holds the legacy pack's texts (the client,
 * server, MCP and adapter facets of Studio's etcdctl language, the admission's refusals and the legacy provider's
 * statement language label), rendered for the fixed values it names. Both were written by the lane's generators from
 * Studio's tree, never typed. tests/fixtures/confirmation/legacy-verdicts.json is the legacy confirmation reading the
 * confirmation reader is held to (tests/unit/confirmation.test.ts).
 *
 * The titles of Studio's etcdctl language, MCP arm and run_etcd_read tests whose rule is the language's own are here,
 * over the data Studio composes them from; how Studio composes the arm, its input schema, its canonicalize and its
 * handler stay Studio's.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type ConfirmationReading, type RequestReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  type AgentRequestForm,
  admitDeclaredRequest,
  type EngineGrant,
  type ProviderManifest,
  type StatementLanguageData,
  composeStatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { ETCD_AGENT_REFUSAL_CODES, ETCD_AGENT_SENTENCES } from "../../src/agent-statement";
import { ETCD_CONFIRMATION, etcdConfirmation } from "../../src/confirmation";
import record from "../../src/index";
import { etcdStatementLanguage } from "../../src/labels";
import { readEtcdAgentRequest } from "../../src/language";
import verdicts from "../fixtures/confirmation/legacy-verdicts.json" with { type: "json" };
import admission from "../fixtures/legacy-admission.json" with { type: "json" };
import legacy from "../fixtures/legacy-language.json" with { type: "json" };
import { READER_CORPUS } from "../helpers/reader-corpus";

const manifest = manifestJson as unknown as ProviderManifest;
const [engine] = manifest.engines;
const data = engine?.statementLanguageData as NonNullable<StatementLanguageData>;
const agent = data?.agent;
if (agent == null || agent.mcp === undefined) throw new Error("The language data states no agent leg or no MCP tool.");
const form = agent.request as Extract<AgentRequestForm, { kind: "text" }>;
const text = agent.text;
const mcp = agent.mcp;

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

/** The function the data names at `name`, from the entry's function table, as Studio's host reads it. */
function bound<T>(name: string): T {
  const found = record.functions?.etcd?.[name];
  if (found === undefined) throw new Error(`the function table holds no ${name}`);
  return found as T;
}

/** What an agent command meets: the form's steps, then the package's reader through the entry's function table. */
function admit(command: string): RequestReading {
  const refused = admitDeclaredRequest(form, command);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  return bound<(command: string) => RequestReading>(form.reader)(command);
}

/** The repair identity Studio hashes for a command: `etcdctl:` and the reader's identity, or the refusal. */
function identity(command: string): string {
  const reading = admit(command);
  return reading.admitted ? `${data.name}:${reading.identity}` : `refused:${reading.refusal}`;
}

/** The sentence Studio answers a refused command with: the form's own, or the one the data declares for the code. */
function sentenceOf(code: string): string {
  const { tooLong, empty } = form.refusals;
  const declared = [tooLong, empty, ...form.readerRefusals.answered].find((refusal) => refusal.code === code);
  if (declared === undefined) throw new Error(`no sentence is declared for ${code}`);
  return declared.sentence;
}

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/**
 * Which legacy code each of the package's codes was: the legacy reader answered request for a blank command and for a
 * rule of the parser it passed on, and arguments for a flag and for the get's key.
 */
const LEGACY_CODE: Readonly<Record<string, string>> = {
  "metadata-only": "metadata-only",
  flags: "arguments",
  "get-key": "arguments",
  "agent-too-large": "agent-too-large",
};
const legacyCode = (code: string): string => LEGACY_CODE[code] ?? "request";

describe("the confirmation gate", () => {
  test("the data's confirmation facts are the reader's, and its function is the package's reader", () => {
    expect(data.name).toBe("etcdctl");
    expect(composeStatementLanguageData(data).confirmation).toEqual({
      operations: [...ETCD_CONFIRMATION.operations],
      reader: "package-function",
      function: "etcdConfirmation",
      decidesAlone: ETCD_CONFIRMATION.decidesAlone,
      safetyAnalysis: ETCD_CONFIRMATION.safetyAnalysis,
      maxTextBytes: ETCD_CONFIRMATION.maxTextBytes,
    });
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/confirmation/function",
      name: "etcdConfirmation",
    });
    expect(bound(data.confirmation.function as string)).toBe(etcdConfirmation);
  });

  test("every corpus text the gate reads through the slot answers the legacy verdict: one click, typed where it typed, or refused with the parser's sentence", () => {
    type Typed = { type: "text"; text: string } | { type: "connection-name"; targets: string[] };
    type Reading = { text: string; refusal: string | null; operations: string[]; typed: Typed | null };
    const readings = verdicts.readings as Reading[];
    const read = bound<(text: string) => ConfirmationReading>(data.confirmation.function as string);
    // The legacy verdict as the slot answers it: a text the parser refuses is refused with its sentence (A1), any
    // other names the declared operations it reads, in order and once each, and the typed ask where the row asked one.
    const legacyAnswer = (reading: Reading): ConfirmationReading => {
      if (reading.refusal !== null) return { kind: "refusal", sentence: reading.refusal };
      const operations = [...new Set(reading.operations.filter((name) => data.confirmation.operations.includes(name)))];
      return reading.typed === null
        ? { kind: "operations", operations }
        : { kind: "operations", operations, typed: reading.typed };
    };
    // Not vacuous: the corpus holds every verdict, one click with and without a declared operation, typed and refused.
    const answers = readings.map(legacyAnswer);
    expect(answers.filter((answer) => answer.kind === "refusal").length).toBeGreaterThanOrEqual(20);
    expect(
      answers.filter((answer) => answer.kind === "operations" && answer.typed !== undefined).length,
    ).toBeGreaterThan(5);
    for (const clicks of [true, false]) {
      expect(
        answers.filter(
          (answer) =>
            answer.kind === "operations" && answer.typed === undefined && answer.operations.length > 0 === clicks,
        ).length,
      ).toBeGreaterThan(0);
    }
    // Never one click where the legacy row asked a typed confirmation, and no verdict of any other kind changed.
    expect(readings.map((reading) => ({ text: reading.text, answer: read(reading.text) }))).toEqual(
      readings.map((reading, index) => ({ text: reading.text, answer: answers[index] })),
    );
    expect(read("del '' --prefix")).toEqual({
      kind: "operations",
      operations: ["del"],
      typed: { type: "connection-name", targets: ["every key"] },
    });
  });
});

describe("the request form and its reader", () => {
  test("a command is read by the package's reader", () => {
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(bound(form.reader)).toBe(readEtcdAgentRequest);
    expect(admit("endpoint status")).toEqual({ admitted: true, identity: '{"op":"endpoint status"}' });
    expect(admit("get /app/config")).toEqual({
      admitted: true,
      identity: `{"op":"key metadata","key":"${Buffer.from("/app/config").toString("base64")}"}`,
    });
    expect(admit("get /app/ --prefix")).toEqual({ admitted: false, refusal: "metadata-only" });
  });

  test("the admission is the provider's reader, plus a length the agent's contract names", () => {
    // Every command is admitted or refused as the legacy admission did, by the legacy code, except that each rule
    // answers its own code where the legacy admission answered request or arguments for several.
    expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
    expect(admission.verdicts).toHaveLength(corpus.length);
    const differing = corpus.flatMap((command, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      const reading = admit(command);
      const same = reading.admitted ? verdict[0] === 1 : verdict[0] === 0 && verdict[1] === legacyCode(reading.refusal);
      return same ? [] : [{ command, legacy: verdict, reading }];
    });
    expect(differing).toEqual([]);
    // The form's own steps: past the bound keeps the legacy code and sentence; blank text answers the code and the
    // sentence the reader declares for a command with no words, where the legacy admission answered `request`.
    expect(form.refusals.tooLong).toEqual({
      code: legacy.admission.tooLong.code,
      sentence: legacy.admission.tooLong.message,
    });
    expect(legacy.admission.empty.code).toBe("request");
    expect(form.refusals.empty).toEqual({ code: "empty", sentence: legacy.admission.empty.message });
    expect(form.refusals.empty).toEqual(form.readerRefusals.answered.find(({ code }) => code === "empty") as never);
    expect(admit(" \n")).toEqual({ admitted: false, refusal: "empty" });
    expect(admit(`get /${"k".repeat(form.maxCharacters)}`)).toEqual({ admitted: false, refusal: "agent-too-large" });
    expect(sentenceOf("agent-too-large")).toBe(
      `The command is longer than ${legacy.admission.maxCharacters} characters, the most an agent read takes: shorten it. Nothing was sent.`,
    );
  });

  test("the fingerprint is the request the reader sends, so one read written two ways is one identity", () => {
    let admitted = 0;
    corpus.forEach((command, index) => {
      const verdict = admission.verdicts[index] as readonly unknown[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed its text.
      expect(identity(command)).toBe(verdict[1] as string);
    });
    expect(admitted).toBeGreaterThan(10);
    const one = identity("get /app/config");
    expect(identity('get "/app/config"')).toBe(one);
    expect(identity("  get /app/config")).toBe(one);
    expect(identity("get /app/other")).not.toBe(one);
    expect(identity("endpoint status")).not.toBe(one);
    expect(identity('get "" --prefix --count-only')).toBe(identity('get "" --from-key --count-only'));
  });

  test("every code the reader answers is declared, and every declared code is one it answers", () => {
    const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
    expect(declared).toEqual([...ETCD_AGENT_REFUSAL_CODES]);
    const answered = new Set<string>();
    for (const command of corpus.filter((candidate) => admitDeclaredRequest(form, candidate) === null)) {
      const reading = readEtcdAgentRequest(command);
      if (!reading.admitted) answered.add(reading.refusal);
    }
    // The corpus draws every rule the reader refuses by, so the check's corpus reads each declared code.
    expect([...answered].sort()).toEqual([...declared].sort());
    // The failed refusal's code is its own: the SDK refuses a failed code an answered refusal repeats.
    expect(declared).not.toContain(form.readerRefusals.failed.code);
  });

  test("a declared sentence quotes no part of the command and ends as the legacy refusals of agent mode did", () => {
    const OPEN = "The request holds no command. ";
    const reads = ETCD_AGENT_SENTENCES.empty.slice(OPEN.length, -" Nothing was sent.".length);
    // The table's own rules keep the legacy sentences, which quote nothing of a command.
    expect(sentenceOf("empty")).toBe(ETCD_AGENT_SENTENCES.empty);
    expect(sentenceOf("metadata-only")).toBe(ETCD_AGENT_SENTENCES.metadataOnly);
    expect(sentenceOf("flags")).toBe(ETCD_AGENT_SENTENCES.flags);
    expect(sentenceOf("get-key")).toBe(ETCD_AGENT_SENTENCES.key);
    // A parser rule's sentence names no place and no word, and ends with the reads as the legacy refusal did.
    for (const code of ETCD_AGENT_REFUSAL_CODES.slice(4)) {
      expect([code, sentenceOf(code).endsWith(` ${reads} Nothing was sent.`)]).toEqual([code, true]);
      expect([code, /line \d|column \d/i.test(sentenceOf(code))]).toEqual([code, false]);
    }
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: `The command could not be read. ${reads} Nothing was sent.`,
    });
  });
});

describe("the refusals run_etcd_read and an agent's run_read_query answer", () => {
  /** The commands Studio's MCP arm and run_etcd_read tests fenced, each with the words of it a sentence may not hold. */
  const REFUSED: readonly (readonly [what: string, command: string, words: readonly string[]])[] = [
    ["a prefix get", "get /app/ --prefix", ["/app/"]],
    ["a prefix count", "get /registry/ --prefix --count-only", ["/registry/ --"]],
    ["a keys-only get", "get /app/config --keys-only", ["/app/config"]],
    ["a lease's keys", "lease timetolive 694d8147df1dc4c8 --keys", ["694d8147df1dc4c8"]],
    ["a watch", "watch /app/config", ["/app/config"]],
    ["a put", "put /app/config written", ["/app/config", "written"]],
    ["a delete", "del /app/config", ["/app/config"]],
    ["a user read", "user list", ["user list"]],
    ["a compaction", "compaction 1", ["compaction"]],
    ["a second command", "member list; endpoint status", ["member list;"]],
    ["a key named in a second command", "get /app/config\nput /app/config secret-value", ["secret-value"]],
    ["a value a shell would expand", "get $HOME", ["$HOME"]],
    ["a flag the provider owns", "get /secret/token --rev=2", ["/secret/token", "--rev=2"]],
  ];

  test.each(REFUSED)(
    "%s is refused before anything is sent, with a declared sentence that quotes none of it",
    (_what, command, words) => {
      const reading = admit(command);
      if (reading.admitted) throw new Error(`${command} is admitted`);
      // Studio answers the declared sentence of the code: the command reaches the sentence in no form.
      const sentence = sentenceOf(reading.refusal);
      for (const word of words) expect([command, sentence.includes(word)]).toEqual([command, false]);
      expect(sentence.endsWith("Nothing was sent.")).toBe(true);
    },
  );

  test("admits the metadata reads and the get of one key", () => {
    for (const command of ["endpoint status", "member list", "lease list", "get /app/config"]) {
      expect([command, admit(command).admitted]).toEqual([command, true]);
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
    // The argument Studio fixes for a declared language is the legacy one, and the legacy pack named no advice key.
    expect(legacy.copy.argument).toBe("statement");
    expect(legacy.copy.adviceKeys).toEqual([]);
    expect(text.investigation).toEqual(legacy.investigation as never);
    const { budget } = legacy.posture;
    const values = { rows: String(budget.maxResultRows), seconds: String(budget.statementTimeoutMs / 1000) };
    expect(filled(text.posture.qualifier, values)).toBe(legacy.posture.qualifier);
    expect(filled(text.posture.title, values)).toBe(legacy.posture.title);
    expect(filled(text.posture.body, values)).toBe(legacy.posture.body);
    expect(filled(text.posture.handover, values)).toBe(legacy.posture.handover);
    // The shared plan posture holds, as the legacy pack stated no plan arm.
    expect(text.posture.plan ?? null).toBeNull();
    expect(filled(text.grounding.omissionAdvice)).toBe(legacy.grounding.omissionAdvice);
    expect(filled(text.advice.shape)).toBe(legacy.advice.shape);
    expect(filled(text.advice.shape)).toContain("a valid etcdctl command");
  });

  test("only the investigation and the operations workflow are offered: nothing else reads metadata alone", () => {
    // The data states no workflow: Studio offers a declared language the investigation and the operations workflow,
    // the two the legacy pack named, and auto-executes neither.
    expect(legacy.variants).toEqual(["investigation", "operations"]);
    expect(Object.keys(text).sort()).toEqual(["advice", "copy", "grounding", "investigation", "posture", "writtenIn"]);
  });

  test("names the READ-range condition, and never offers a count of every key the server refuses", () => {
    const body = filled(text.posture.body, { rows: "200", seconds: "30" });
    expect(body).toContain(
      "holds READ permissions only, on no range that holds every key or a key under a Kubernetes storage prefix such as /registry/",
    );
    expect(body).not.toContain("the count of every key and,");
    expect(body).toContain("the count of every key is refused by the server");
  });

  test("an ungrounded run is sent to a read it holds, and plan mode is told none of the reader's rules", () => {
    // Studio supplies the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(legacy.grounding.ungrounded.text).toBe(
      "The capture failed.\nSo nothing about this cluster's keys has been established for you: not one key prefix name, and none will be, since key names are withheld from agent mode. Read what you need with run_read_query, starting with endpoint status.",
    );
    expect(legacy.grounding.planningRules).toBeNull();
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("only a list can pass the row budget, so the advice names the reads that answer one row", () => {
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
    expect(legacy.advice.rowCap.text).toBe(
      "Ask for at most 2 rows: member list, alarm list and lease list answer one row per member, alarm or lease, so read one lease with lease timetolive, or the cluster with endpoint status.",
    );
  });

  test("the language is written in the package's statement language sentence, the legacy label's", () => {
    expect(text.writtenIn).toBe(legacy.writtenIn);
    expect(text.writtenIn).toBe(etcdStatementLanguage());
  });
});

describe("the etcdctl arm", () => {
  test("takes one command, under its tool name and title", () => {
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.tool).toBe("run_etcd_read");
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    expect(filled(mcp.text.title)).toBe("Run a read-only etcd metadata read");
    // The legacy facet took no database and no offset, which Studio fixes for every declared tool.
    expect(legacy.mcp.takesDatabase).toBe(false);
    expect(legacy.mcp.paging).toBe("none");
    expect(mcp.leastTimeout ?? null).toBeNull();
    expect(mcp.answersWarnings ?? false).toBe(false);
    expect(mcp.withholdsDatabase ?? false).toBe(false);
  });

  test("describes the reads it takes, the refusals, the proof, inspect_schema and its engine", () => {
    expect(filled(mcp.text.description, legacy.mcp.description)).toBe(legacy.mcp.description.text);
    const description = filled(mcp.text.description, { engines: "etcd", limits: "Limits" });
    expect(description.startsWith("Run one read-only etcd metadata read")).toBe(true);
    expect(description).toContain("Runs on etcd; other engines refuse it.");
    expect(description).toContain("this tool takes no offset");
    expect(description).toContain("never a key name, a stored value or a member's address");
    expect(description).toContain("on no Kubernetes storage prefix and not on every key");
    expect(description).toContain("A key outside the user's READ ranges is refused alike whether it exists or not.");
    expect(description).toContain("inspect_schema lists no key prefix of an etcd connection");
    expect(description).toContain("names, counts and sizes only");
  });

  test("etcd's read-past text offers raising max_rows only where max_rows made the cut, and names one row as 1 row", () => {
    // The legacy words for each cut and count, byte for byte: readPast in src/lib/agent/languages/etcdctl/mcp.ts at
    // 19b49e9c9 chose raise max_rows (at most 500) for a cut by rows alone, and row in the singular for one row.
    const byCut = mcp.text.readPastByCut;
    if (byCut === undefined) throw new Error("The language data states no read-past text by cut.");
    expect(mcp.text).not.toHaveProperty("readPast");
    const shown = String(legacy.mcp.readPast.shown);
    expect(filled(byCut.maxRows.many, { shown })).toBe(legacy.mcp.readPast.rows);
    expect(filled(byCut.resultBytes.many, { shown })).toBe(legacy.mcp.readPast.bytes);
    expect(filled(byCut.resultBytes.one)).toBe(legacy.mcp.readPast.oneRowBytes);
    // The legacy capture holds no one-row text of a cut by rows: the legacy function wrote the rows cut's words with
    // the singular count, as it wrote the bytes cut's.
    expect(filled(byCut.maxRows.one)).toBe(legacy.mcp.readPast.rows.replace(`the ${shown} rows`, "the 1 row"));
    expect(legacy.mcp.readPast.oneRowBytes).toBe(legacy.mcp.readPast.bytes.replace(`the ${shown} rows`, "the 1 row"));
    // A cut by bytes never offers max_rows, which cannot help there.
    expect(legacy.mcp.readPast.bytes).not.toContain("max_rows");
  });

  test("says an etcd read is not paged, in the legacy words for a result too large to answer", () => {
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(
      "One row of this result is larger than the 32 KiB result limit. Read one lease or one key on its own, and run it again.",
    );
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    // What a refused command never reached is the copy's, as the legacy facet's words said.
    expect(text.copy.reached).toBe(legacy.mcp.reached);
  });

  test("the etcd arm holds tables, so inspect_schema lists its key prefixes", () => {
    // A key prefix is a relation kind; every agent-mode handle lists none, so inspect_schema answers an empty page.
    expect(mcp.holdsNoTables).toBe(false);
    expect(mcp.holdsNoTables).toBe(legacy.mcp.holdsNoTables);
  });

  test("the grant offers the tool: etcd is exposable, and the read the tool runs is the agent's", () => {
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.exposable).toBe(true);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.statementRead).toBe(true);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.statementLanguage).toBe(data.name);
    expect(legacy.admission.readOperation).toBe("etcdctl.query.read");
  });
});
