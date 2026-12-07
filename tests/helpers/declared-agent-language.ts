/**
 * A crafted statement language an engine declares as data, `acmeread`, for the tests of the agent's composer and of the
 * registries that hold a data-declared language (src/lib/agent/languages/declared-client.ts, declared-server.ts,
 * declared-mcp.ts). Its data is read in place of a shipped declaration's wherever a test plants a language, so this
 * module loads no registry of Studio's: tests/helpers/shipped-declared-language.ts names a shipped declared language.
 *
 * Every string of its text carries a marker generated at run time, so an assertion that finds a text in a composed
 * member finds the declared text and nothing else by accident; each text Studio fills a value into names its fills as
 * parts. Its text states no data analysis group; `acmereadDataAnalysis` answers one, and `acmeanalysisData` a
 * language whose text states it. `acmereadReading` is a curated reading of it, which `acmereadReadingData` states, for
 * the tests of the host's agent reading call. `acmereadCardData` states a curated reading under the cited bar,
 * `acmereadGauge`, and the recommendation card its workflow offers, `acmereadCard` unless another is handed.
 * `acmecheckData` states a text form that names the package's inventory check. `composedAgentOf` is a language's agent
 * part as Studio composes it from the data, the part Studio's composers read, and `composedTextOf` and `composedMcpOf`
 * an agent text and an MCP statement tool as `acmeread`'s data composes them.
 */
import { randomUUID } from "node:crypto";
import {
  type AgentCuratedReading,
  type AgentLanguageText,
  type AgentMcpTool,
  type AgentRequestRefusal,
  type AgentRequestTextForm,
  type AgentRecommendationCard,
  type AgentRequestObjectForm,
  type ComposedAgentCuratedReading,
  type ComposedAgentLanguageText,
  type ComposedAgentMcpTool,
  type ComposedAgentRequestObjectForm,
  type ComposedStatementLanguageAgent,
  composeStatementLanguageData,
  type StatementLanguageData,
} from "@libredb/provider-sdk/manifest";

/** `label` and a marker generated at run time. */
function marked(label: string): string {
  return `${label} ${randomUUID()}.`;
}

/** A refusal coded `code`, whose sentence carries a generated marker. */
function refusal(code: string): AgentRequestRefusal {
  return { code, sentence: marked(`Refused as ${code}`) };
}

/**
 * The text of `acmeread`: every string marked, the posture's four texts filled with the rows and the seconds, the
 * ungrounded text with the noun and the row-cap advice with the allowed count.
 */
export function acmereadText(): AgentLanguageText {
  return {
    copy: {
      subject: marked("subject"),
      noun: marked("noun"),
      writes: marked("writes"),
      reached: marked("reached"),
      defect: marked("defect"),
    },
    investigation: {
      classifierDescription: marked("classifier"),
      objective: marked("objective"),
      toolDescription: marked("tool"),
      toolRule: marked("rule"),
    },
    posture: {
      qualifier: [marked("qualifier"), " ", { fill: "rows" }, " rows, ", { fill: "seconds" }, " s"],
      title: [marked("title"), " ", { fill: "rows" }],
      body: [marked("body"), " ", { fill: "rows" }, " rows and ", { fill: "seconds" }, " seconds each."],
      handover: [marked("handover"), " ", { fill: "seconds" }, " seconds."],
    },
    grounding: {
      omissionAdvice: marked("omission"),
      ungrounded: [marked("ungrounded"), " Not one ", { fill: "noun" }, " name."],
    },
    advice: {
      rowCap: [marked("rowCap"), ' Write "limit": ', { fill: "allowed" }, " or less."],
      shape: marked("shape"),
    },
  };
}

/**
 * A data analysis group for `acmeread`'s text: its three texts marked, the rule naming the workflow's read and
 * present_answer, the tool its answer is given with, and the plan's statement `planStatement` where one is handed.
 */
export function acmereadDataAnalysis(planStatement?: string): NonNullable<AgentLanguageText["dataAnalysis"]> {
  return {
    classifierDescription: marked("analysisClassifier"),
    objective: marked("analysisObjective"),
    toolRule: marked("Read with run_read_query, then call present_answer with the read that IS the answer:"),
    ...(planStatement === undefined ? {} : { planStatement }),
  };
}

/**
 * The statement language data `name` states: `acmereadData`'s, its MCP statement tool named `tool`, its text stating
 * the data analysis group of `acmereadDataAnalysis`, with the plan's statement `planStatement` where one is handed.
 */
export function acmeanalysisData(
  name: string,
  tool: string,
  planStatement?: string,
): NonNullable<StatementLanguageData> {
  const data = acmereadData(name, tool);
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  return { ...data, agent: { ...agent, text: { ...agent.text, dataAnalysis: acmereadDataAnalysis(planStatement) } } };
}

/**
 * The request form of `acmeread`: a JSON object naming one of two reads by `read`, with an optional `limit` of 1 to 500
 * whose default is 50; `topics` refuses a `topic`, and `offsets` requires one, a name of lower-case letters.
 * `composedAcmereadForm` is the form as Studio composes it.
 */
export function acmereadForm(): AgentRequestObjectForm {
  return {
    kind: "json-object",
    maxCharacters: 256,
    refusals: {
      tooLong: refusal("too-long"),
      empty: refusal("empty"),
      notAnObject: refusal("not-an-object"),
      repeatedKey: refusal("repeated-key"),
      unknownKey: refusal("unknown-key"),
    },
    keys: ["read", "topic", "limit"],
    selector: { key: "read", refusal: refusal("not-a-read") },
    common: [
      {
        key: "limit",
        absent: null,
        rule: { kind: "integer", minimum: 1, maximum: 500, default: 50, refusal: refusal("limit") },
      },
    ],
    reads: [
      { value: "topics", refuses: [{ key: "topic", refusal: refusal("topic-not-taken") }], checks: [] },
      {
        value: "offsets",
        refuses: [],
        checks: [
          {
            key: "topic",
            absent: refusal("topic-required"),
            rule: {
              kind: "name",
              characters: [{ from: "a", to: "z" }],
              minLength: 1,
              maxLength: 64,
              refused: [],
              refusal: refusal("topic"),
            },
          },
        ],
      },
    ],
  };
}

/**
 * The MCP statement tool of `acmeread`, named `tool`, `run_acme_read` unless named: every string marked, the description
 * filled with the engines and the limits and the way past a cut result with the rows shown. Its engines hold no table,
 * so inspect_schema points to it. A plant granting two packages hands each its own tool, since the catalog's set rules
 * refuse two granted languages stating one tool.
 */
export function acmereadMcp(tool = "run_acme_read"): NonNullable<AgentMcpTool> {
  return {
    tool,
    holdsNoTables: true,
    text: {
      title: marked("mcpTitle"),
      description: [marked("mcpDescription"), " Runs on ", { fill: "engines" }, ". ", { fill: "limits" }, "."],
      fewerFields: marked("fewerFields"),
      readPast: ["read past the ", { fill: "shown" }, " rows returned, ", marked("readPast")],
      rowOverCap: marked("rowOverCap"),
    },
  };
}

/**
 * The statement language data `name` states: a request language naming no operation, with `acmeread`'s agent part, its
 * MCP statement tool named `tool` (`acmereadMcp`).
 */
export function acmereadData(name = "acmeread", tool = "run_acme_read"): NonNullable<StatementLanguageData> {
  return {
    name,
    confirmation: {
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      maxTextBytes: null,
    },
    agent: { request: acmereadForm(), text: acmereadText(), mcp: acmereadMcp(tool) },
  };
}

/**
 * The statement language data `name` states with `acmeread`'s object form naming the package reader `readAcmeRequest`
 * (tests/helpers/planted-request-readers.ts), its MCP statement tool named `tool`: the reader's generic refusal
 * `reader-failed`, and the two refusals it answers by code, `withheld-topic` and `unreadable`, each sentence marked.
 */
export function acmereadReaderData(name: string, tool: string): NonNullable<StatementLanguageData> {
  const data = acmereadData(name, tool);
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  return {
    ...data,
    agent: {
      ...agent,
      request: {
        ...acmereadForm(),
        reader: "readAcmeRequest",
        readerRefusals: {
          failed: refusal("reader-failed"),
          answered: [refusal("withheld-topic"), refusal("unreadable")],
        },
      },
    },
  };
}

/**
 * The statement language data `name` states with a text form of 256 code units read whole by the package reader
 * `readAcmeText` (tests/helpers/planted-request-readers.ts), its MCP statement tool named `tool`: the form's two
 * refusals, the reader's generic refusal `reader-failed` and the one refusal it answers by code, `not-a-get`, each
 * sentence marked.
 */
export function acmetextData(name: string, tool: string): NonNullable<StatementLanguageData> {
  const data = acmereadData(name, tool);
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  const form: AgentRequestTextForm = {
    kind: "text",
    maxCharacters: 256,
    refusals: { tooLong: refusal("too-long"), empty: refusal("empty") },
    reader: "readAcmeText",
    readerRefusals: { failed: refusal("reader-failed"), answered: [refusal("not-a-get")] },
  };
  return { ...data, agent: { ...agent, request: form } };
}

/**
 * The statement language data `name` states with `acmetextData`'s text form, its MCP statement tool named `tool`, that
 * also names the package's inventory check `checkAcmeInventory` at the function table.
 */
export function acmecheckData(name: string, tool: string): NonNullable<StatementLanguageData> {
  const data = acmetextData(name, tool);
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  const form: AgentRequestTextForm = {
    ...(agent.request as AgentRequestTextForm),
    inventoryCheck: "checkAcmeInventory",
  };
  return { ...data, agent: { ...agent, request: form } };
}

/**
 * A curated reading of the planted language `language`, `acmeread` unless named, as an engine's statement language data
 * states one (`statementLanguageData.agent.readings`): `sample`, with a required label field, `space`, and an optional
 * text field of at most 256 code units, `filter`; a ceiling of 50 rows; one refusal, `SAMPLER_OFFLINE`, which writes an
 * event; the database assessment workflow under the held bar, its verifier named by its workflow and `language`.
 * `acmereadReadingData` states it in `acmeread`'s data. It states every member a reading may leave out, so it is the
 * reading as a manifest states it and as Studio composes it alike.
 */
export function acmereadReading(language = "acmeread"): ComposedAgentCuratedReading {
  return {
    id: "sample",
    cost: "heavy",
    rowCeiling: 50,
    input: [
      { name: "space", kind: "dnsLabel", required: true },
      { name: "filter", kind: "text", required: false, maxLength: 256 },
    ],
    tool: { name: "sample_widgets", description: "Sample the widgets of one space, narrowed by a filter." },
    text: {
      label: ["widget sample of ", { fill: "space" }],
      overCeiling: ["That sample holds more than ", { fill: "ceiling" }, " rows, so none of it was kept."],
      overBudget: ["That sample holds more than the ", { fill: "allowed" }, " bytes this run may carry."],
    },
    refusals: [
      {
        code: "SAMPLER_OFFLINE",
        text: "This server runs no sampler, so nothing could be sampled.",
        headline: "This server runs no sampler",
        event: {
          kind: "sampler-offline",
          timeline: { headline: "No sampler", detail: ["No sampler answers in ", { fill: "space" }, "."] },
          priorProgress: ["No sampler answers in space ", { fill: "space" }, "."],
        },
      },
    ],
    evidence: {
      event: "widgets-sampled",
      timeline: { headline: ["Sampled the widgets of ", { fill: "space" }], detail: [{ fill: "rows" }, " widget(s)."] },
      priorProgress: ["The widgets of ", { fill: "space" }, " were already sampled, artifact ", { fill: "artifact" }],
    },
    workflow: {
      type: "database-assessment",
      classifierDescription: "the health of a space's widgets",
      objective: "Your objective is the health of this server's widgets in one space.",
      toolRule: "Call sample_widgets on the space before you report.",
    },
    goal: {
      verifier: `agent-database-assessment-${language}.1`,
      bar: "held",
      shortfalls: {
        none: { id: "no-widget-sample", sentence: "No widgets were sampled.", notice: "Call sample_widgets." },
        unavailable: { id: "no-widget-sampler", sentence: "This server runs no sampler." },
      },
    },
  };
}

/** The statement language data `name` states, `acmeread`'s (`acmereadData`) with its one curated reading. */
export function acmereadReadingData(name = "acmeread", tool = "run_acme_read"): NonNullable<StatementLanguageData> {
  const data = acmereadData(name, tool);
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  return { ...data, agent: { ...agent, readings: [acmereadReading(name)] } };
}

/**
 * A curated reading of the planted language `language` under the cited bar, `gauge`: one required label field,
 * `space`; the query optimization workflow, its verifier named by it and `language`, its rule naming recommend_change,
 * which the workflow of the reading a card names is offered.
 */
export function acmereadGauge(language: string): AgentCuratedReading {
  return {
    id: "gauge",
    cost: "light",
    rowCeiling: 100,
    input: [{ name: "space", kind: "dnsLabel", required: true }],
    tool: { name: "gauge_widgets", description: "Gauge the widgets of one space." },
    text: {
      label: ["widget gauge of ", { fill: "space" }],
      overCeiling: ["That gauge holds more than ", { fill: "ceiling" }, " rows, so none of it was kept."],
      overBudget: ["That gauge holds more than the ", { fill: "allowed" }, " bytes this run may carry."],
    },
    evidence: {
      event: "widgets-gauged",
      timeline: { headline: ["Gauged the widgets of ", { fill: "space" }], detail: [{ fill: "rows" }, " widget(s)."] },
      priorProgress: ["The widgets of ", { fill: "space" }, " were already gauged, artifact ", { fill: "artifact" }],
    },
    workflow: {
      type: "query-optimization",
      classifierDescription: "the sizes of a space's widgets",
      objective: "Your objective is the sizes of this server's widgets in one space.",
      toolRule: "Call gauge_widgets on the space, call recommend_change for one resize, and cite the gauge.",
    },
    goal: {
      verifier: `agent-query-optimization-${language}.1`,
      bar: "cited",
      shortfalls: {
        none: { id: "no-widget-gauge", sentence: "No widgets were gauged.", notice: "Call gauge_widgets." },
        uncited: { id: "no-gauge-cited", sentence: "The report cites no gauge.", notice: "Cite the gauge." },
      },
    },
  };
}

/**
 * The recommendation card of the planted language, offered in the workflow of `gauge`: the change word `resize`, a
 * required label `space`, a required text `ownerKind` of at most 64 code units, and the group `current` holding the
 * group `limits` of an optional text `low` of at most 32; the package's check `checkResize`, its generic refusal
 * `resize-unchecked` and the one refusal it answers by code, `not-a-size`, each sentence marked.
 */
export function acmereadCard(): AgentRecommendationCard {
  return {
    change: "resize",
    reading: "gauge",
    tool: { description: "Recommend one resize of a widget's limits." },
    fields: [
      { name: "space", kind: "dnsLabel", required: true },
      { name: "ownerKind", kind: "text", required: true, maxLength: 64 },
      {
        name: "current",
        kind: "group",
        fields: [
          { name: "limits", kind: "group", fields: [{ name: "low", kind: "text", required: false, maxLength: 32 }] },
        ],
      },
    ],
    check: "checkResize",
    checkRefusals: { failed: refusal("resize-unchecked"), answered: [refusal("not-a-size")] },
    text: {
      recorded: ["Recorded the resize of the ", { fill: "ownerKind" }, " in ", { fill: "space" }, "."],
      priorProgress: ["A resize of the ", { fill: "ownerKind" }, " was already recommended."],
    },
    timeline: {
      headline: "Recommended a resize",
      caveat: "Not applied: nothing here changes the server.",
      quoted: ["resize ", { fill: "ownerKind" }, " from ", { fill: "current.limits" }],
    },
  };
}

/**
 * The statement language data `name` states, `acmeread`'s (`acmereadData`) with its MCP statement tool named `tool`,
 * the curated reading `acmereadGauge` and the recommendation card `card`, `acmereadCard` unless handed: a test of a
 * stored card's word plants a card of that word in its place.
 */
export function acmereadCardData(
  name: string,
  tool: string,
  card: AgentRecommendationCard = acmereadCard(),
): NonNullable<StatementLanguageData> {
  const data = acmereadData(name, tool);
  const agent = data.agent as NonNullable<NonNullable<StatementLanguageData>["agent"]>;
  return { ...data, agent: { ...agent, readings: [acmereadGauge(name)], card } };
}

/**
 * The agent part of `data` as Studio composes it from the data (`composeStatementLanguageData`): each member the data
 * leaves out at its absent reading.
 *
 * @throws {Error} When `data` states no agent part, a defect of the case that hands it.
 */
export function composedAgentOf(data: NonNullable<StatementLanguageData>): ComposedStatementLanguageAgent {
  const { agent } = composeStatementLanguageData(data);
  if (agent === null) throw new Error(`The statement language data ${data.name} states no agent part.`);
  return agent;
}

/** The request form of `acmeread` (`acmereadForm`) as Studio composes it from the language's data. */
export function composedAcmereadForm(): ComposedAgentRequestObjectForm {
  const { request } = composedAgentOf(acmereadData());
  if (request.kind !== "json-object") throw new Error("The request form of acmeread is an object form.");
  return request;
}

/** `text`, an agent text as a language's data states it, as Studio composes it from `acmeread`'s data stating it. */
export function composedTextOf(text: AgentLanguageText): ComposedAgentLanguageText {
  const data = acmereadData();
  return composedAgentOf({ ...data, agent: { ...(data.agent as NonNullable<typeof data.agent>), text } }).text;
}

/**
 * `mcp`, an MCP statement tool as a language's data states it, as Studio composes it from `acmeread`'s data stating it.
 */
export function composedMcpOf(mcp: AgentMcpTool): ComposedAgentMcpTool {
  const data = acmereadData();
  const composed = composedAgentOf({ ...data, agent: { ...(data.agent as NonNullable<typeof data.agent>), mcp } }).mcp;
  if (composed === null) throw new Error("A data stating an MCP statement tool composes one.");
  return composed;
}
