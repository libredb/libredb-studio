/**
 * s3api as data: the manifest's `statementLanguageData`, its text request form, the package's request reader at the
 * function table, and its MCP tool, held to the legacy language leg it replaces. The confirmation part is
 * confirmation.test.ts's.
 *
 * tests/fixtures/legacy-fingerprints.json is the legacy admission's verdict (`admitS3apiStatement` with the legacy
 * reader, on Studio's tree at the branch's base) over the corpus the SDK's generator builds from
 * tests/helpers/reader-corpus.ts, plus the form's own steps (past the bound, blank): each admitted command with the
 * first 16 hex characters of its legacy repair fingerprint, each refused one with its legacy code and the digest of its
 * legacy sentence (by its place in `sentences`). tests/fixtures/legacy-language.json holds the legacy pack's texts (the
 * client, server, MCP and adapter facets of Studio's s3api language, the admission's refusals and the agent reader's
 * sentences), rendered for the fixed values it names. Both were written by the lane's generators from Studio's tree,
 * never typed.
 *
 * Answer changes, stage 3 parity rows: A2, one fixed sentence for the `request` code, where legacy forwarded the
 * console parser's sentence; every other refusal answers the legacy sentence byte for byte, one code per sentence;
 * A3, the MCP description in fewer words, every fact kept. The read-past text, A4 until the SDK stated one text for
 * each cut and count, is the legacy words again.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type RequestReading, readFunctionSlots } from "@libredb/provider-sdk/calls";
import { composeEngineGrant } from "@libredb/provider-sdk/compose";
import {
  AGENT_MCP_DESCRIPTION_BOUND,
  type AgentRequestForm,
  admitDeclaredRequest,
  type EngineGrant,
  type ProviderManifest,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";
import { requestReaderCorpus } from "@libredb/provider-sdk/testing";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { S3_AGENT_SENTENCES } from "../../src/agent-statement";
import { s3StatementLanguage } from "../../src/console/statement-language";
import record from "../../src/index";
import { readS3apiAgentRequest } from "../../src/language";
import admission from "../fixtures/legacy-fingerprints.json" with { type: "json" };
import legacyLabels from "../fixtures/legacy-labels.json" with { type: "json" };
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

/** What an agent command meets: the form's steps, then the package's reader through the entry's function table. */
function admit(command: string): RequestReading {
  const refused = admitDeclaredRequest(form, command);
  if (refused !== null) return { admitted: false, refusal: refused.code };
  const reader = record.functions?.s3?.[form.reader as "s3apiAgentRequest"] as (command: string) => RequestReading;
  return reader(command);
}

/** The sentence the language states for a refusal code, the form's or the reader's. */
function sentence(code: string): string {
  const declared = [form.refusals.tooLong, form.refusals.empty, ...form.readerRefusals.answered].find(
    (refusal) => refusal.code === code,
  );
  if (declared === undefined) throw new Error(`the language declares no refusal ${code}`);
  return declared.sentence;
}

const digest = (value: string): string => createHash("sha256").update(value).digest("hex").slice(0, 16);

/** The corpus the fixture was written over, in its order. */
const corpus = [...requestReaderCorpus(READER_CORPUS), ...admission.extra];

/** A corpus title reads over 9,000 commands, some past the form's bound: its own bound, past bun's default. */
const CORPUS_MS = 60_000;

/**
 * The legacy code each of the package's codes was: the legacy reader answered request for a command with no words and
 * for a NUL, and metadata-only for a filter and for a listing.
 */
const LEGACY_CODES: Readonly<Record<string, string>> = {
  empty: "request",
  nul: "request",
  filter: "metadata-only",
  listing: "metadata-only",
};
const legacyCode = (code: string): string => LEGACY_CODES[code] ?? code;

/** One command for each code the reader declares, read straight by the reader. */
const RULE_EXAMPLES: readonly (readonly [string, string])[] = [
  ["empty", "aws s3"],
  ["request", "aws s3api head-object --bucket sales"],
  ["metadata-only", "aws s3api list-objects-v2 --bucket sales"],
  ["filter", "aws s3api list-objects-v2 --bucket sales --prefix 2026/"],
  ["listing", "aws s3 ls s3://sales"],
  ["nul", "aws s3api head-object --bucket sales --key 'a\u0000b'"],
  ["arguments", "aws s3api list-buckets --max-items 5"],
];

describe("the request form and its reader", () => {
  test("a command is read by the package's reader, which answers the plan the agent's client sends", () => {
    expect(data.name).toBe("s3api");
    expect(engine?.agent?.statementLanguage).toBe(data.name);
    expect(form.kind).toBe("text");
    expect(form.maxCharacters).toBe(legacy.admission.maxCharacters);
    expect(readFunctionSlots(engine as NonNullable<typeof engine>).names).toContainEqual({
      slot: "/statementLanguageData/agent/request/reader",
      name: form.reader,
    });
    expect(record.functions?.s3?.[form.reader as "s3apiAgentRequest"]).toBe(readS3apiAgentRequest);
    expect(admit("aws s3api list-buckets")).toEqual({ admitted: true, identity: '{"op":"list-buckets"}' });
    expect(admit("s3api head-object --key=2026/orders.csv --bucket=sales")).toEqual({
      admitted: true,
      identity: '{"op":"head-object","bucket":"sales","key":"2026/orders.csv"}',
    });
    expect(admit("aws s3api list-object-versions --bucket sales")).toEqual({
      admitted: false,
      refusal: "metadata-only",
    });
  });

  test(
    "every command is admitted or refused as the legacy admission did, by the legacy code",
    () => {
      expect(createHash("sha256").update(JSON.stringify(corpus)).digest("hex")).toBe(admission.corpusSha256);
      expect(admission.verdicts).toHaveLength(corpus.length);
      const differing = corpus.flatMap((command, index) => {
        const verdict = admission.verdicts[index] as readonly (string | number)[];
        const reading = admit(command);
        const same = reading.admitted
          ? verdict[0] === 1
          : verdict[0] === 0 && verdict[1] === legacyCode(reading.refusal);
        return same ? [] : [{ command, legacy: verdict, reading }];
      });
      expect(differing).toEqual([]);
      expect(admission.verdicts.filter((verdict) => verdict[0] === 1).length).toBeGreaterThan(100);
    },
    CORPUS_MS,
  );

  test(
    "each refusal answers its code's one sentence, the legacy one byte for byte but for the parser's sentences A2 names",
    () => {
      const legacySentences = legacy.admission.sentences;
      // Each refused command by the legacy sentence it met: kept byte for byte, or A2's row of a forwarded parser sentence.
      const rows = new Map<string, number>();
      corpus.forEach((command, index) => {
        const verdict = admission.verdicts[index] as readonly (string | number)[];
        const reading = admit(command);
        if (reading.admitted) return;
        const legacyDigest = admission.sentences[verdict[2] as number];
        const kept = legacyDigest === digest(sentence(reading.refusal));
        const named = Object.entries(legacySentences).find(([, text]) => digest(text) === legacyDigest)?.[0];
        const row = kept
          ? `${reading.refusal} keeps the legacy ${named ?? "admission"} sentence`
          : reading.refusal === "request" && named === undefined
            ? "request for the console parser's sentence"
            : `unexplained: ${reading.refusal} for ${JSON.stringify(command.slice(0, 120))}`;
        rows.set(row, (rows.get(row) ?? 0) + 1);
      });
      expect([...rows.keys()].filter((row) => !row.includes(" keeps the legacy ")).sort()).toEqual([
        "request for the console parser's sentence",
      ]);
      // The filter, listing and NUL commands answer their own legacy sentences, which Q5's first form lost (OQ-J2).
      expect(rows.get("filter keeps the legacy filter sentence")).toBe(416);
      expect(rows.get("listing keeps the legacy listing sentence")).toBe(30);
      expect(rows.get("nul keeps the legacy nul sentence")).toBe(22);
      expect(rows.get("request for the console parser's sentence")).toBe(2983);
      // The form's own steps keep the legacy sentences: past the bound under the legacy code, a blank request under
      // the code the reader declares for a command with no operation, where the legacy admission answered request.
      expect(form.refusals.tooLong).toEqual({
        code: legacy.admission.tooLong.code,
        sentence: legacy.admission.tooLong.message,
      });
      expect(legacy.admission.empty.code).toBe("request");
      expect(form.refusals.empty).toEqual({ code: "empty", sentence: legacy.admission.empty.message });
      expect(admit(" \n")).toEqual({ admitted: false, refusal: "empty" });
      expect(admit(`aws s3api head-object --bucket sales --key ${"k".repeat(form.maxCharacters)}`)).toEqual({
        admitted: false,
        refusal: "agent-too-large",
      });
    },
    CORPUS_MS,
  );

  test("the fingerprint is the plan the reader sends, so one read written two ways is one identity, byte for byte legacy's", () => {
    let admitted = 0;
    corpus.forEach((command, index) => {
      const verdict = admission.verdicts[index] as readonly (string | number)[];
      if (verdict[0] !== 1) return;
      admitted += 1;
      const reading = admit(command);
      if (!reading.admitted) throw new Error(`refused an admitted command: ${command}`);
      // Studio's repair fingerprint hashes `<language>:` and the identity, as the legacy one hashed the plan's JSON.
      expect([command, digest(`${data.name}:${reading.identity}`)]).toEqual([command, verdict[1] as string]);
    });
    expect(admitted).toBeGreaterThan(100);
    const identity = (command: string) => {
      const reading = admit(command);
      return reading.admitted ? reading.identity : `refused:${reading.refusal}`;
    };
    const one = identity("aws s3api head-object --bucket sales --key 2026/orders.csv");
    expect(identity("s3api head-object --key=2026/orders.csv --bucket=sales")).toBe(one);
    expect(identity("aws s3api head-object --bucket sales --key 2026/other.csv")).not.toBe(one);
    expect(identity("aws s3api head-bucket --bucket sales")).not.toBe(one);
    expect(identity("aws s3 ls s3://sales --recursive --summarize")).toBe(
      identity("aws s3 ls s3://sales/ --summarize --recursive"),
    );
  });

  test(
    "every code the reader answers is declared, and every declared code is one it answers",
    () => {
      const declared = form.readerRefusals.answered.map((refusal) => refusal.code);
      const answered = new Set<string>();
      const read = [
        ...corpus.filter((command) => admitDeclaredRequest(form, command) === null),
        ...RULE_EXAMPLES.map(([, command]) => command),
      ];
      for (const command of read) {
        const reading = readS3apiAgentRequest(command);
        if (!reading.admitted) answered.add(reading.refusal);
      }
      expect([...answered].sort()).toEqual([...declared].sort());
      for (const [code, command] of RULE_EXAMPLES) {
        expect([command, readS3apiAgentRequest(command)]).toEqual([command, { admitted: false, refusal: code }]);
      }
    },
    CORPUS_MS,
  );

  test("the reader reads with no connection, so a bucket outside a pin is admitted here and refused by the record", () => {
    // The language's reader knows no connection, as the legacy admission read with no pin; the record reads the same
    // text with the connection's pinned bucket before it sends anything (agent-provider.test.ts).
    expect(admit("aws s3api head-bucket --bucket other")).toEqual({
      admitted: true,
      identity: '{"op":"head-bucket","bucket":"other"}',
    });
  });

  test("the declared sentences: six legacy ones byte for byte, the request rule and the failed one name the reads", () => {
    expect(form.readerRefusals.answered.map(({ code }) => code)).toEqual(RULE_EXAMPLES.map(([code]) => code));
    expect(sentence("empty")).toBe(S3_AGENT_SENTENCES.empty);
    expect(sentence("metadata-only")).toBe(S3_AGENT_SENTENCES.metadataOnly);
    expect(sentence("filter")).toBe(S3_AGENT_SENTENCES.filter);
    expect(sentence("listing")).toBe(S3_AGENT_SENTENCES.listing);
    expect(sentence("nul")).toBe(S3_AGENT_SENTENCES.nul);
    expect(sentence("arguments")).toBe(S3_AGENT_SENTENCES.flags);
    expect(legacy.admission.sentences).toMatchObject({
      empty: S3_AGENT_SENTENCES.empty,
      metadataOnly: S3_AGENT_SENTENCES.metadataOnly,
      filter: S3_AGENT_SENTENCES.filter,
      listing: S3_AGENT_SENTENCES.listing,
      nul: S3_AGENT_SENTENCES.nul,
      flags: S3_AGENT_SENTENCES.flags,
    });
    const reads = `${S3_AGENT_SENTENCES.reads} Nothing was sent.`;
    expect(sentence("request")).toBe(`The command does not read as one AWS CLI command agent mode sends. ${reads}`);
    // The failed refusal's code is its own: the SDK refuses a failed code an answered refusal repeats.
    expect(form.readerRefusals.failed).toEqual({
      code: "unreadable",
      sentence: `The command could not be read. ${reads}`,
    });
    const stated = [form.refusals.tooLong, ...form.readerRefusals.answered].map((refusal) => refusal.sentence);
    expect(new Set(stated).size).toBe(stated.length);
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
    const { canAutoExecute, ...investigation } = legacy.investigation;
    expect(text.investigation).toEqual(investigation as never);
    expect(canAutoExecute).toBe(false);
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
    expect(text.advice.shape).toContain("a valid AWS CLI command");
  });

  test("every read answers one row but the bucket listing, and the advice offers no narrower count", () => {
    expect(legacy.copy.adviceKeys).toEqual([]);
    expect(filled(text.advice.rowCap, { allowed: legacy.advice.rowCap.allowed })).toBe(legacy.advice.rowCap.text);
  });

  test("the grounding advice names what grounding carries for a bucket, its name alone, and where its date is read", () => {
    const advice = filled(text.grounding.omissionAdvice);
    expect(advice).toContain("Buckets are listed to agent mode by name only, and no object key is listed");
    expect(advice).not.toContain("creation date only");
    expect(advice).toContain("aws s3api list-buckets for every bucket's creation time");
  });

  test("an ungrounded run is sent to a read it holds, and plan mode is told none of the reader's rules", () => {
    // Studio puts the reason and a line break before the ungrounded text, as the legacy pack wrote them.
    const { detail, noun } = legacy.grounding.ungrounded;
    expect(`${detail}\n${filled(text.grounding.ungrounded, { noun })}`).toBe(legacy.grounding.ungrounded.text);
    expect(legacy.grounding.planningRules).toBeNull();
    expect(legacy.grounding.relations).toBe(false);
    expect(Object.keys(text.grounding).sort()).toEqual(["omissionAdvice", "ungrounded"]);
  });

  test("only the investigation and the operations workflow are offered: nothing else reads metadata alone", () => {
    // A language that states no data analysis group is offered the investigation and Studio's operations workflow.
    expect(legacy.variants).toEqual(["investigation", "operations"]);
    expect(text.dataAnalysis).toBeUndefined();
  });

  test("the language is written in the console's statement language sentence, built from the command table", () => {
    expect(text.writtenIn).toBe(s3StatementLanguage());
    expect(text.writtenIn).toBe(legacyLabels.statementLanguage);
    expect(legacy.writtenIn).toBe(legacyLabels.statementLanguage);
  });
});

/**
 * The MCP description, legacy clause by declared clause (A3): the declared clause states the legacy clause's facts in
 * fewer words. The fills stand at the legacy fixture's values, engines S3 and limits LIMITS.
 */
const DESCRIPTION_CLAUSES: readonly (readonly [string, string])[] = [
  [
    "Run one read-only S3 metadata read on a connection: one AWS CLI command on one line, with or without aws: ",
    "Run one read-only S3 metadata read on a connection: one AWS CLI command on one line, with or without aws: ",
  ],
  [
    "s3api list-buckets for every bucket's name and creation time; ",
    "s3api list-buckets for every bucket's name and creation time; ",
  ],
  [
    "s3api head-bucket --bucket BUCKET for whether a bucket exists and its region; ",
    "s3api head-bucket --bucket BUCKET for whether it exists and its region; ",
  ],
  [
    "s3api get-bucket-location --bucket BUCKET; s3api get-bucket-versioning --bucket BUCKET; ",
    "s3api get-bucket-location or get-bucket-versioning --bucket BUCKET; ",
  ],
  [
    "s3 ls s3://BUCKET --recursive --summarize for one whole bucket's object count and total size, never its keys; ",
    "s3 ls s3://BUCKET --recursive --summarize for one whole bucket's object count and total size, never its keys; ",
  ],
  [
    "or s3api head-object --bucket BUCKET --key KEY for one object you name in full, which answers its existence, size, last-modified time and storage class. ",
    "or s3api head-object --bucket BUCKET --key KEY for one object you name in full: its existence, size, last-modified time and storage class. ",
  ],
  ["Single-quote a key that holds a space. ", "Single-quote a key that holds a space. "],
  [
    "Answers carry names, counts and flags only: object keys, bodies, user metadata, tags, ETags, version ids, owners, ACLs, policies and the endpoint are withheld, so ",
    "Answers carry names, counts and flags only: object keys, bodies, user metadata, tags, ETags, version ids, owners, ACLs, policies and the endpoint are withheld, so ",
  ],
  [
    "listing keys or versions, reading an object or its tags, a preview, a --prefix, --delimiter, --starting-token or key path, every write, and every other flag or global option are refused before the server is reached, ",
    "listing keys or versions, reading an object or its tags, a preview, a --prefix, --delimiter, --starting-token or key path, every write, and every other flag or global option are refused before reaching the server, ",
  ],
  [
    "and a bucket holding more objects than the row budget is refused rather than counted in part. ",
    "and a bucket of more objects than the row budget is refused, not counted in part. ",
  ],
  [
    "Every read is signed with the seed's separate read key, never the connection's own key, so the bucket list names only buckets that key may read, counting others in its notes, ",
    "Every read is signed with the seed's separate read key, never the connection's own, so the bucket list names only buckets that key may read, counting others in its notes, ",
  ],
  [
    "and a bucket or key it may not read answers in the same sentence as one that does not exist. ",
    "and a bucket or key it may not read answers as a missing one. ",
  ],
  [
    "On a connection pinned to one bucket the bucket list answers that bucket alone, and the answer's notes say so. ",
    "On a connection pinned to one bucket, the bucket list answers it alone, and its notes say so. ",
  ],
  [
    "inspect_schema refuses an S3 connection, since S3 holds no table. ",
    "inspect_schema refuses an S3 connection, since S3 holds no table. ",
  ],
  [
    "Runs on S3; other engines refuse it. LIMITS; this tool takes no offset, so read one bucket you name instead of the bucket list.",
    "Runs on S3; other engines refuse it. LIMITS; this tool takes no offset, so read one bucket you name instead of the bucket list.",
  ],
];

describe("the MCP tool", () => {
  test("run_s3_read is the legacy MCP facet's tool, title and words, and answers the provider's warnings", () => {
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.exposable).toBe(true);
    expect(composeEngineGrant(engine?.grants as EngineGrant).grants.statementRead).toBe(true);
    expect(mcp.tool).toBe(legacy.mcp.tool);
    expect(mcp.tool).toBe("run_s3_read");
    expect(filled(mcp.text.title)).toBe(legacy.mcp.title);
    expect(filled(mcp.text.fewerFields)).toBe(legacy.mcp.fewerFields);
    expect(filled(mcp.text.rowOverCap)).toBe(legacy.mcp.rowOverCap);
    // What a refused request never reached is the copy's, the legacy facet's word too.
    expect(text.copy.reached).toBe(legacy.mcp.reached);
    expect(mcp.holdsNoTables).toBe(true);
    expect(legacy.mcp.holdsNoTables).toBe(true);
    expect(mcp.answersWarnings).toBe(true);
    expect(legacy.mcp.answersWarnings).toBe(true);
    expect(mcp.withholdsDatabase ?? false).toBe(false);
    expect(mcp.leastTimeout ?? null).toBeNull();
  });

  test("A3: the description states every fact of the legacy one, clause by clause in fewer words, inside the SDK's bound", () => {
    // Each legacy clause beside the declared clause that states its facts, the fills at the fixture's values; the
    // clauses joined are the whole of either text, so no fact is left out unseen.
    const { engines, limits } = legacy.mcp.description;
    const legacyText = DESCRIPTION_CLAUSES.map(([before]) => before).join("");
    const declaredText = DESCRIPTION_CLAUSES.map(([, after]) => after).join("");
    expect(legacyText).toBe(legacy.mcp.description.text);
    expect(filled(mcp.text.description, { engines, limits })).toBe(declaredText);
    expect(declaredText).toContain("On a connection pinned to one bucket, the bucket list answers it alone");
    const parts = typeof mcp.text.description === "string" ? [mcp.text.description] : mcp.text.description;
    const longest = parts.reduce(
      (sum, part) =>
        sum +
        (typeof part === "string"
          ? part.length
          : AGENT_MCP_DESCRIPTION_BOUND.fillLengths[part.fill as "engines" | "limits"]),
      0,
    );
    expect(longest).toBeLessThanOrEqual(AGENT_MCP_DESCRIPTION_BOUND.maxLength);
    // The legacy description was past the bound at its longest fills.
    const legacyLongest = longest + legacyText.length - declaredText.length;
    expect(legacyLongest).toBeGreaterThan(AGENT_MCP_DESCRIPTION_BOUND.maxLength);
  });

  test("S3's read-past text offers raising max_rows only where max_rows made the cut, and names one row as 1 row", () => {
    // The legacy words for each cut and count, byte for byte: readPast in src/lib/agent/languages/s3api/mcp.ts at
    // 99045ca7a chose raise max_rows (at most 500) for a cut by rows alone, and row in the singular for one row.
    const byCut = mcp.text.readPastByCut;
    if (byCut === undefined) throw new Error("The language data states no read-past text by cut.");
    expect(mcp.text).not.toHaveProperty("readPast");
    const shown = String(legacy.mcp.readPast.shown);
    expect(filled(byCut.maxRows.many, { shown })).toBe(legacy.mcp.readPast.rows);
    expect(filled(byCut.resultBytes.many, { shown })).toBe(legacy.mcp.readPast.bytes);
    expect(filled(byCut.maxRows.one)).toBe(legacy.mcp.readPast.oneRow);
    expect(filled(byCut.resultBytes.one)).toBe(legacy.mcp.readPast.oneRowBytes);
    // A cut by bytes never offers max_rows, which cannot help there.
    expect(legacy.mcp.readPast.bytes).not.toContain("max_rows");
    expect(legacy.mcp.readPast.oneRowBytes).not.toContain("max_rows");
  });

  test("the rest of the tool is what Studio fixes for every tool stated as data, as the legacy facet stated it", () => {
    // Studio's tool takes the request under statement, no database key and no offset, refuses an input key it does
    // not name, and fences the request with the language's request form, as the legacy facet's members said.
    expect(legacy.mcp.takesDatabase).toBe(false);
    expect(legacy.mcp.strictInput).toBe(true);
    expect(legacy.mcp.paging).toBe("none");
    expect(legacy.mcp.fence).toBe("language-admission");
    expect(legacy.admission.readOperation).toBe("s3api.query.read");
  });
});
