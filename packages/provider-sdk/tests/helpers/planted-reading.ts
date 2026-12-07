/**
 * A curated reading of a planted, engine-neutral statement language, `acmeread`, as an engine's statement language data
 * states one (`statementLanguageData.agent.readings`): a required label field, `space`, and an optional text field of
 * at most 256 code units, `filter`; a ceiling of 50 rows; one refusal, `SAMPLER_OFFLINE`, which writes an event; the
 * database assessment workflow under the held bar. The calls tests and the testing kit's tests read it, and the kit's
 * tests the manifest that states it (`plantedReadingManifest`); the manifest validator's tests state the same reading
 * as a draft of their own. `plantedCitedReading` is a second reading of the language under the cited bar, and
 * `plantedCard` the recommendation card its workflow offers, which `plantedCardManifest` states.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type {
  AgentCuratedReading,
  AgentRecommendationCard,
  ComposedAgentCuratedReading,
} from "@libredb/provider-sdk/manifest";

/**
 * A fresh copy of the planted reading. It states every member it may leave out, so it is the reading as a manifest
 * states it and as Studio composes it alike.
 */
export function plantedReading(): ComposedAgentCuratedReading {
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
      verifier: "agent-database-assessment-acmeread.1",
      bar: "held",
      shortfalls: {
        none: { id: "no-widget-sample", sentence: "No widgets were sampled.", notice: "Call sample_widgets." },
        unavailable: { id: "no-widget-sampler", sentence: "This server runs no sampler." },
      },
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a draft manifest a test bends before it is defined.
type Json = Record<string, any>;

/** A refusal of a request form, its code `code` and a sentence naming it. */
const refusal = (code: string): Json => ({ code, sentence: `The request is refused as ${code}.` });

/**
 * A manifest whose one engine, `exampledb`, speaks the planted language `acmeread` as data, states the planted reading,
 * and whose package offers the agent reading call and no monitoring panel: the SDK's minimal fixture, its engine's
 * statement language a JSON object form of one enumerated key, a text of plain strings and fills its texts take, and
 * no MCP tool.
 */
export function plantedReadingManifest(): Json {
  const draft: Json = JSON.parse(readFileSync(path.join(import.meta.dir, "../fixtures/minimal-manifest.json"), "utf8"));
  const [engine] = draft.engines;
  engine.agent = { statementLanguage: "acmeread" };
  engine.statementLanguageData = {
    name: "acmeread",
    confirmation: {
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      maxTextBytes: null,
    },
    agent: {
      request: {
        kind: "json-object",
        maxCharacters: 1024,
        refusals: {
          tooLong: refusal("too-long"),
          empty: refusal("empty"),
          notAnObject: refusal("not-an-object"),
          repeatedKey: refusal("repeated-key"),
          unknownKey: refusal("unknown-key"),
        },
        keys: ["read"],
        selector: null,
        common: [
          {
            key: "read",
            absent: refusal("read-required"),
            rule: { kind: "enumeration", values: ["widgets"], refusal: refusal("read") },
          },
        ],
        reads: [],
      },
      text: {
        copy: {
          subject: "an Acme server",
          noun: "read request",
          writes: "every write",
          reached: "the server",
          defect: "your read request",
        },
        investigation: {
          classifierDescription: "a question about the server's widgets",
          objective: "Your objective is a question about this server. Answer it from what you establish.",
          toolDescription: 'Run one bounded read, written as one JSON object such as {"read": "widgets"}.',
          toolRule: 'Read the server with run_read_query, one JSON request at a time: {"read": "widgets"}.',
        },
        posture: {
          qualifier: [{ fill: "rows" }, " rows and ", { fill: "seconds" }, " s per read"],
          title: "Agent mode reads the server's widgets",
          body: ["Each read is bounded to ", { fill: "rows" }, " rows."],
          handover: "An answer is never run in your editor.",
        },
        grounding: {
          omissionAdvice: 'Read any widget with run_read_query, for example {"read": "widgets"}.',
          ungrounded: ["Nothing about this server has been established: not one ", { fill: "noun" }, " name."],
        },
        advice: {
          rowCap: ["Ask for at most ", { fill: "allowed" }, " rows."],
          shape: "The request's shape falls outside what a bounded read may be.",
        },
      },
      readings: [plantedReading()],
    },
  };
  // No monitoring panel, so the planted package implements the mandatory calls, execute and the reading alone.
  draft.calls.monitoring.panel = "not-offered";
  engine.facets.monitoring.overview = "not-offered";
  draft.calls.agent = { reading: "offered" };
  return draft;
}

/**
 * A second curated reading of `acmeread`, `gauge`: the query optimization workflow under the cited bar, its own tool,
 * no refusal, so its refusals left out, and a tool rule naming recommend_change, which the workflow of the reading a card names is offered.
 */
function plantedCitedReading(): AgentCuratedReading {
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
      verifier: "agent-query-optimization-acmeread.1",
      bar: "cited",
      shortfalls: {
        none: { id: "no-widget-gauge", sentence: "No widgets were gauged.", notice: "Call gauge_widgets." },
        uncited: { id: "no-gauge-cited", sentence: "The report cites no gauge.", notice: "Cite the gauge." },
      },
    },
  };
}

/**
 * The recommendation card `acmeread` states, offered in the workflow of `gauge`: the change word `resize`; a required
 * label `space`, a required text `ownerKind` of at most 64 code units and an optional text `note` of at most 128; and
 * the groups `current` and `proposed`, each holding the group `limits` of two optional texts of at most 32 code units,
 * `low` and `high`; the package's check `checkResize`, answered by the refusal `not-a-size` or the generic
 * `resize-unchecked`; the texts the model and the timeline read, each filled only with what it takes.
 */
export function plantedCard(): AgentRecommendationCard {
  const limits = () => ({
    name: "limits",
    kind: "group" as const,
    fields: [
      { name: "low", kind: "text" as const, required: false, maxLength: 32 },
      { name: "high", kind: "text" as const, required: false, maxLength: 32 },
    ],
  });
  return {
    change: "resize",
    reading: "gauge",
    tool: { description: "Recommend one resize of a widget's limits, from the gauge you hold." },
    fields: [
      { name: "space", kind: "dnsLabel", required: true },
      { name: "ownerKind", kind: "text", required: true, maxLength: 64 },
      { name: "note", kind: "text", required: false, maxLength: 128 },
      { name: "current", kind: "group", fields: [limits()] },
      { name: "proposed", kind: "group", fields: [limits()] },
    ],
    check: "checkResize",
    checkRefusals: {
      failed: { code: "resize-unchecked", sentence: "The resize could not be checked, so it was not recorded." },
      answered: [{ code: "not-a-size", sentence: "That limit is not a size this server reads." }],
    },
    text: {
      recorded: ["Recorded the resize of the ", { fill: "ownerKind" }, " in ", { fill: "space" }, "."],
      priorProgress: [
        "A resize of the ",
        { fill: "ownerKind" },
        " in ",
        { fill: "space" },
        " was already recommended.",
      ],
    },
    timeline: {
      headline: "Recommended a resize",
      caveat: "Not applied: nothing here changes the server.",
      quoted: [
        "resize ",
        { fill: "ownerKind" },
        " from ",
        { fill: "current.limits" },
        " to ",
        { fill: "proposed.limits" },
      ],
    },
  };
}

/**
 * The planted reading manifest (`plantedReadingManifest`) whose language also states the cited reading
 * (`plantedCitedReading`) and the card (`plantedCard`); the package's function table must then export `checkResize`
 * for `exampledb`.
 */
export function plantedCardManifest(): Json {
  const draft = plantedReadingManifest();
  const agent = draft.engines[0].statementLanguageData.agent;
  agent.readings.push(plantedCitedReading());
  agent.card = plantedCard();
  return draft;
}
