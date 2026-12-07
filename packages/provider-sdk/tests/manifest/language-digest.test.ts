/**
 * The language data digest (src/manifest/digests.ts, which Studio's src/lib/db/language-digest.ts re-exports): the
 * SHA-256 of an engine declaration's statement language data, `statementLanguageData`, over the canonical text the
 * grammar digest uses (src/sql/canonical-json.ts). The canonical text and the digest are read here on hand-made values;
 * Studio's server catalog's composer, which hands a package engine's digest to the grant reader, is Studio's digest
 * module's one importer in src.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { ConsoleData, StatementLanguageData } from "@libredb/provider-sdk/manifest";
import { canonicalJsonText } from "@libredb/provider-sdk/sql";
import {
  canonicalLanguageDataText,
  type DigestedEngine,
  engineLanguageSha256,
  languageDataSha256,
} from "@libredb/provider-sdk/digests";

/** Statement language data, not null. */
type Data = NonNullable<StatementLanguageData>;

/** Language data whose top-level members a case may replace. */
type Editable = { -readonly [K in keyof Data]: Data[K] };

/** Language data named `acmeql` whose confirmation names no operation and which has no agent part, changed by `change`. */
function languageData(change: (data: Editable) => void = () => {}): Data {
  const data = {
    name: "acmeql",
    confirmation: {
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      safetyAnalysis: false,
      maxTextBytes: null,
    },
    agent: null,
  } as Data;
  change(data);
  return data;
}

/**
 * An agent part whose request form has no selector, an optional name `topic` and an optional integer `limit`, changed
 * by `change`, and whose text is `agentText`'s, changed by `changeText`.
 */
function requestForm(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft form each case changes one fact of.
  change: (form: Record<string, any>) => void = () => {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft text each case changes one fact of.
  changeText: (text: Record<string, any>) => void = () => {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft MCP statement tool each case changes one fact of.
  changeMcp: (mcp: Record<string, any>) => void = () => {},
): NonNullable<Data["agent"]> {
  const refusal = (code: string) => ({ code, sentence: `Refused as ${code}.` });
  const form = {
    kind: "json-object",
    maxCharacters: 4096,
    refusals: {
      tooLong: refusal("too-long"),
      empty: refusal("empty"),
      notAnObject: refusal("not-an-object"),
      repeatedKey: refusal("repeated-key"),
      unknownKey: refusal("unknown-key"),
    },
    keys: ["topic", "limit"],
    selector: null,
    common: [
      {
        key: "topic",
        absent: null,
        rule: {
          kind: "name",
          characters: [{ from: "a", to: "z" }],
          minLength: 1,
          maxLength: 249,
          refused: [{ names: ["internal"], prefixes: ["_"], refusal: refusal("withheld") }],
          refusal: refusal("topic"),
        },
      },
      {
        key: "limit",
        absent: null,
        rule: { kind: "integer", minimum: 1, maximum: 500, default: 50, refusal: refusal("limit") },
      },
    ],
    reads: [],
  };
  change(form);
  const text = agentText();
  changeText(text);
  const mcp = agentMcp();
  changeMcp(mcp);
  return { request: form, text, mcp } as NonNullable<Data["agent"]>;
}

/** An MCP statement tool whose description and way past a cut result are parts naming their fills. */
function agentMcp() {
  return {
    tool: "run_acme_read",
    holdsNoTables: true,
    text: {
      title: "Run a read-only Acme read",
      description: ["Runs on ", { fill: "engines" }, ". ", { fill: "limits" }, "."],
      fewerFields: "None can be left out",
      readPast: ["read past the ", { fill: "shown" }, " rows returned, set after."],
      rowOverCap: "One row is larger than the limit.",
    },
  };
}

/** An agent text whose posture body and row-cap advice are parts naming their fills, and every other text a string. */
function agentText() {
  return {
    copy: {
      subject: "a cluster",
      noun: "read request",
      writes: "every write",
      reached: "the broker",
      defect: "a read",
    },
    investigation: {
      classifierDescription: "a question about topics",
      objective: "Answer from what you establish.",
      toolDescription: "Run one read.",
      toolRule: "Read with run_read_query.",
    },
    posture: {
      qualifier: "metadata only",
      title: "Agent mode reads topics",
      body: ["Bounded to ", { fill: "rows" }, " rows and ", { fill: "seconds" }, " seconds."],
      handover: "Never run in your editor.",
    },
    grounding: { omissionAdvice: "Read any topic.", ungrounded: ["Not one ", { fill: "noun" }, " name."] },
    advice: { rowCap: ["Ask for at most ", { fill: "allowed" }, " rows."], shape: "Outside a bounded read." },
  };
}

describe("the language data digest", () => {
  test("the language data digest is the SHA-256 of the member's canonical text, equal for two member orders and different for any changed fact", () => {
    const data = languageData();
    const reordered = {
      agent: null,
      confirmation: {
        maxTextBytes: null,
        safetyAnalysis: false,
        decidesAlone: true,
        reader: "names-no-operation",
        operations: [],
      },
      name: "acmeql",
    } as Data;
    const digest = languageDataSha256(data);

    expect(canonicalLanguageDataText(data)).toBe(
      '{"agent":null,"confirmation":{"decidesAlone":true,"maxTextBytes":null,"operations":[],"reader":"names-no-operation","safetyAnalysis":false},"name":"acmeql"}',
    );
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(createHash("sha256").update(canonicalLanguageDataText(data)).digest("hex"));
    expect(languageDataSha256(reordered)).toBe(digest);

    const changed = [
      languageData((d) => (d.name = "acmeqm")),
      languageData((d) => (d.confirmation = { ...d.confirmation, operations: ["drop"] })),
      languageData((d) => (d.confirmation = { ...d.confirmation, reader: "names-other" as never })),
      languageData((d) => (d.confirmation = { ...d.confirmation, decidesAlone: false })),
      languageData((d) => (d.confirmation = { ...d.confirmation, safetyAnalysis: true })),
      languageData((d) => (d.confirmation = { ...d.confirmation, maxTextBytes: 1 })),
    ];
    const digests = changed.map((item) => languageDataSha256(item));
    expect(digests).not.toContain(digest);
    expect(new Set(digests).size).toBe(changed.length);
    expect(canonicalLanguageDataText(languageData((d) => (d.agent = requestForm())))).toStartWith(
      '{"agent":{"mcp":{"holdsNoTables":true,"text":{"description":["Runs on ",{"fill":"engines"},". ",{"fill":"limits"},"."],',
    );
    expect(canonicalLanguageDataText(languageData((d) => (d.agent = requestForm())))).toContain(
      '"request":{"common":[{"absent":null,"key":"topic","rule":{"characters":[{"from":"a","to":"z"}],',
    );
    // A list keeps its own order: two operations in another order are another fact.
    expect(
      languageDataSha256(languageData((d) => (d.confirmation = { ...d.confirmation, operations: ["a", "b"] }))),
    ).not.toBe(
      languageDataSha256(languageData((d) => (d.confirmation = { ...d.confirmation, operations: ["b", "a"] }))),
    );
  });

  test("the agent part's request form is digested with the rest of the data: any changed sentence, code, bound or range changes the digest, and member order does not", () => {
    const stated = languageDataSha256(languageData((d) => (d.agent = requestForm())));
    const { request, text, mcp } = requestForm();
    if (request.kind !== "json-object") throw new Error("the planted form is not a JSON object form");
    const reordered = languageData((d) => {
      d.agent = {
        mcp,
        text,
        request: {
          reads: request.reads,
          common: request.common.map((check) => ({ rule: check.rule, absent: check.absent, key: check.key })),
          selector: request.selector,
          keys: request.keys,
          refusals: request.refusals,
          maxCharacters: request.maxCharacters,
          kind: request.kind,
        },
      };
    });

    expect(languageDataSha256(reordered)).toBe(stated);
    const changed = [
      languageData(),
      languageData((d) => (d.agent = requestForm((f) => (f.refusals.empty.sentence = "Refused as empty!")))),
      languageData((d) => (d.agent = requestForm((f) => (f.refusals.empty.code = "blank")))),
      languageData((d) => (d.agent = requestForm((f) => (f.maxCharacters = 4095)))),
      languageData((d) => (d.agent = requestForm((f) => (f.common[0].rule.characters[0].to = "y")))),
      languageData((d) => (d.agent = requestForm((f) => (f.common[0].rule.refused[0].prefixes = ["-"])))),
      languageData((d) => (d.agent = requestForm((f) => (f.common[1].rule.maximum = 499)))),
      languageData((d) => (d.agent = requestForm((f) => (f.common[1].rule.default = null)))),
      languageData((d) => (d.agent = requestForm((f) => (f.keys = ["limit", "topic"])))),
    ];
    const digests = changed.map((item) => languageDataSha256(item));
    expect(digests).not.toContain(stated);
    expect(new Set(digests).size).toBe(changed.length);
  });

  test("the agent part's text is digested with the rest of the data: any changed byte, fill or part boundary changes the digest, and member order does not", () => {
    const stated = languageDataSha256(languageData((d) => (d.agent = requestForm())));
    const { request, text, mcp } = requestForm();
    const reordered = languageData((d) => {
      d.agent = {
        mcp,
        text: {
          advice: { shape: text.advice.shape, rowCap: text.advice.rowCap },
          grounding: text.grounding,
          posture: {
            handover: text.posture.handover,
            body: text.posture.body,
            title: text.posture.title,
            qualifier: text.posture.qualifier,
          },
          investigation: text.investigation,
          copy: text.copy,
        },
        request,
      };
    });

    expect(languageDataSha256(reordered)).toBe(stated);
    const changed = [
      languageData((d) => (d.agent = requestForm(undefined, (t) => (t.copy.subject = "a cluster!")))),
      languageData((d) => (d.agent = requestForm(undefined, (t) => (t.copy.subject = ["a cluster"])))),
      languageData((d) => (d.agent = requestForm(undefined, (t) => (t.copy.subject = ["a ", "cluster"])))),
      languageData((d) => (d.agent = requestForm(undefined, (t) => (t.posture.body[1] = { fill: "seconds" })))),
      languageData((d) => (d.agent = requestForm(undefined, (t) => (t.posture.body[0] = "Bounded to")))),
      languageData((d) => (d.agent = requestForm(undefined, (t) => (t.advice.rowCap = "Ask for fewer rows.")))),
    ];
    const digests = changed.map((item) => languageDataSha256(item));
    expect(digests).not.toContain(stated);
    expect(new Set(digests).size).toBe(changed.length);
  });

  test("the agent part's MCP statement tool is digested with the rest of the data: any changed name, flag, byte, fill or part boundary changes the digest, and member order does not", () => {
    const stated = languageDataSha256(languageData((d) => (d.agent = requestForm())));
    const { request, text, mcp } = requestForm();
    if (mcp === null) throw new Error("The fixture states an MCP statement tool.");
    const reordered = languageData((d) => {
      d.agent = {
        mcp: {
          text: {
            rowOverCap: mcp.text.rowOverCap,
            readPast: mcp.text.readPast,
            fewerFields: mcp.text.fewerFields,
            description: mcp.text.description,
            title: mcp.text.title,
          },
          holdsNoTables: mcp.holdsNoTables,
          tool: mcp.tool,
        },
        text,
        request,
      };
    });

    expect(languageDataSha256(reordered)).toBe(stated);
    const changed = [
      languageData((d) => (d.agent = requestForm(undefined, undefined, (m) => (m.tool = "run_acme_query")))),
      languageData((d) => (d.agent = requestForm(undefined, undefined, (m) => (m.holdsNoTables = false)))),
      languageData(
        (d) => (d.agent = requestForm(undefined, undefined, (m) => (m.text.title = "Run a read-only Acme read!"))),
      ),
      languageData(
        (d) => (d.agent = requestForm(undefined, undefined, (m) => (m.text.title = ["Run a read-only Acme read"]))),
      ),
      languageData(
        (d) => (d.agent = requestForm(undefined, undefined, (m) => (m.text.title = ["Run a read-only ", "Acme read"]))),
      ),
      languageData(
        (d) => (d.agent = requestForm(undefined, undefined, (m) => (m.text.description[1] = { fill: "limits" }))),
      ),
      languageData(
        (d) => (d.agent = requestForm(undefined, undefined, (m) => (m.text.readPast[1] = { fill: "shewn" }))),
      ),
      languageData((d) => (d.agent = { ...requestForm(), mcp: null })),
    ];
    const digests = changed.map((item) => languageDataSha256(item));
    expect(digests).not.toContain(stated);
    expect(new Set(digests).size).toBe(changed.length);
  });

  test("a value that is not JSON is refused by name, naming a statement language, never written as a default", () => {
    for (const [value, name] of [
      [undefined, "undefined"],
      [() => 1, "function"],
      [Number.POSITIVE_INFINITY, "number"],
    ] as const) {
      const holding = languageData((d) => (d.confirmation = { ...d.confirmation, maxTextBytes: value as never }));

      expect(() => canonicalLanguageDataText(holding)).toThrow(
        `a statement language's canonical text holds JSON values only, and this statement language holds a value of type ${name}`,
      );
      expect(() => languageDataSha256(holding)).toThrow(
        `a statement language's canonical text holds JSON values only, and this statement language holds a value of type ${name}`,
      );
    }
  });
});

/** A console of one read route and one write route, changed by `change`. */
function consoleData(change: (data: ConsoleData) => void = () => {}): ConsoleData {
  const data = {
    dialect: {
      methods: ["GET", "POST"],
      pathPrefix: "/",
      shortForm: true,
      commentMarkers: ["#"],
      bodyComments: false,
      maxTextBytes: 4096,
      maxDepth: 32,
      maxNodes: 4096,
      maxNumericLeaves: 262_144,
      maxScalarLeaves: 32_768,
    },
    routes: [
      {
        method: "GET",
        template: "items/{item}",
        op: "items/get",
        class: "read",
        params: [{ name: "item", kind: "name" }],
        query: [{ name: "mode", kind: "word-list", words: ["fast", "full"] }],
        body: "none",
      },
      {
        method: "POST",
        template: "items/{item}",
        op: "items/put",
        class: "write",
        params: [{ name: "item", kind: "name" }],
        query: [],
        body: "required",
      },
    ],
  } as ConsoleData;
  change(data);
  return data;
}

/**
 * An engine stating `data` as its statement language data, leaving the member out where it is not given, and, where
 * given, `console` as its console.
 */
function engineStating(data: Data | undefined, console?: ConsoleData): DigestedEngine {
  return {
    ...(data === undefined ? {} : { statementLanguageData: data }),
    editor: { language: console === undefined ? {} : { consoleData: console } },
  } as DigestedEngine;
}

describe("the engine's language digest", () => {
  test("the digest covers the console the engine states: any changed route class, template, method, bound or word changes it, and an engine that states no console digests as before", () => {
    const data = languageData();
    // No console: the language data's own digest, so no digest a register row states today changes.
    expect(engineLanguageSha256(engineStating(data))).toBe(languageDataSha256(data));
    // Statement language data left out: no digest, with or without a console.
    expect(engineLanguageSha256(engineStating(undefined))).toBeNull();
    expect(engineLanguageSha256(engineStating(undefined, consoleData()))).toBeNull();

    // A console beside the data: the canonical text of both, under their member names.
    const stated = engineLanguageSha256(engineStating(data, consoleData()));
    expect(stated).toBe(
      createHash("sha256")
        .update(canonicalJsonText({ statementLanguageData: data, consoleData: consoleData() }, "statement language"))
        .digest("hex"),
    );
    expect(stated).not.toBe(languageDataSha256(data));

    const changed = [
      consoleData((c) => ((c.routes[1] as { class: string }).class = "read")),
      consoleData((c) => ((c.routes[0] as { class: string }).class = "admin")),
      consoleData((c) => ((c.routes[1] as { template: string }).template = "items/{item}/put")),
      consoleData((c) => ((c.routes[1] as { method: string }).method = "GET")),
      consoleData((c) => ((c.dialect as { maxTextBytes: number }).maxTextBytes = 4097)),
      consoleData((c) => ((c.dialect as { pathPrefix: string }).pathPrefix = "/v1/")),
      consoleData((c) => ((c.routes as unknown as { query: { words?: string[] }[] }[])[0]!.query[0]!.words = ["fast"])),
      consoleData((c) => (c.routes as unknown[]).reverse()),
    ];
    const digests = changed.map((console) => engineLanguageSha256(engineStating(data, console)));
    expect(digests).not.toContain(stated);
    expect(new Set(digests).size).toBe(changed.length);
    // A changed language beside the same console changes it too.
    expect(
      engineLanguageSha256(
        engineStating(
          languageData((d) => (d.confirmation = { ...d.confirmation, operations: ["write"] })),
          consoleData(),
        ),
      ),
    ).not.toBe(stated);
  });
});
