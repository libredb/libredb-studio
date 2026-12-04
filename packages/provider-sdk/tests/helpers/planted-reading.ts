/**
 * A curated reading of a planted, engine-neutral statement language, `acmeread`, as an engine's statement language data
 * states one (`statementLanguageData.agent.readings`): a required label field, `space`, and an optional text field of
 * at most 256 code units, `filter`; a ceiling of 50 rows; one refusal, `SAMPLER_OFFLINE`, which writes an event; the
 * database assessment workflow under the held bar. The calls tests and the testing kit's tests read it, and the kit's
 * tests the manifest that states it (`plantedReadingManifest`); the manifest validator's tests state the same reading
 * as a draft of their own.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { AgentCuratedReading } from "@libredb/provider-sdk/manifest";

/** A fresh copy of the planted reading. */
export function plantedReading(): AgentCuratedReading {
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
  engine.agent = { statementLanguage: "acmeread", overlay: { dialect: null, grounding: null } };
  engine.statementLanguageData = {
    name: "acmeread",
    confirmation: {
      operations: [],
      reader: "names-no-operation",
      decidesAlone: true,
      safetyAnalysis: false,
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
      mcp: null,
      readings: [plantedReading()],
    },
  };
  // No monitoring panel, so the planted package implements the mandatory calls, execute and the reading alone.
  draft.calls.monitoring.panel = "not-offered";
  engine.facets.monitoring.overview = "not-offered";
  draft.calls.agent = { reading: "offered" };
  return draft;
}
