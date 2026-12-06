/**
 * The census of Sparkplug B's agent read request: the form the manifest declares (`statementLanguageData.agent.request`),
 * read by the SDK's engine-neutral admission (`admitDeclaredRequest`), and the package's own reader
 * (`readSparkplugAgentStatement`), which reads every request before the provider sends anything, must answer every request
 * of the corpus alike, admitted or refused with the same code and the same sentence. The form is what the agent tells
 * the model and the reader is what the provider does, so a form that drifted from its reader would tell the model one
 * thing and the broker another; the census names every such request instead.
 */
import { describe, expect, test } from "bun:test";
import {
  type AgentRequestObjectForm,
  admitDeclaredRequest,
  type ProviderManifest,
} from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { SPARKPLUG_AGENT_SENTENCES, readSparkplugAgentStatement } from "../../src/agent-statement";
import { SPARKPLUG_AGENT_MAX_ID_CHARACTERS } from "../../src/constants";
import { sparkplugreadCorpus } from "../helpers/sparkplugread-corpus";

/** The read request form Sparkplug B's manifest declares for its agent reads. */
function declaredForm(manifest: ProviderManifest): AgentRequestObjectForm {
  const data = manifest.engines[0]?.statementLanguageData;
  if (data === null || data === undefined || data.agent === null) {
    throw new Error("The manifest's engine states no agent read request form, so there is nothing to census.");
  }
  if (data.agent.request.kind !== "json-object") {
    throw new Error("The manifest's agent read request form is not a JSON object form, which this census reads.");
  }
  return data.agent.request;
}

/** One answer in words: admitted, or the code and the sentence it was refused with. */
function described(answer: { code: string; message: string } | null): string {
  return answer === null ? "admitted" : `refused ${answer.code} ${JSON.stringify(answer.message)}`;
}

/**
 * One line for each request of `corpus` that `form` and the package's reader answer differently, naming the request
 * and both answers. A request longer than the form's bound is passed over: that refusal is the agent's own, which the
 * reader never meets.
 */
function disagreements(form: AgentRequestObjectForm, corpus: readonly string[]): string[] {
  const lines: string[] = [];
  for (const text of corpus) {
    if (text.length > form.maxCharacters) continue;
    const declared = admitDeclaredRequest(form, text);
    const reading = readSparkplugAgentStatement(text);
    const read = reading.ok ? null : { code: reading.code, message: reading.message };
    if (described(declared) !== described(read)) {
      lines.push(
        `${JSON.stringify(text)} is ${described(declared)} by the declared form and ${described(read)} by the reader`,
      );
    }
  }
  return lines;
}

describe("Sparkplug B's agent read request census", () => {
  // Both tests walk the whole corpus, over 19,000 requests, through the declared form and the reader. This one walks
  // it twice (the form and a drifted copy): 1.0 s idle, 1.1 s under coverage, 1.2 to 1.6 s beside an 8-job unit run,
  // and 5,570 ms on CI under coverage (run 46373927942), past bun's 5,000 ms default, so 60 s is about eleven times the
  // slowest recorded run.
  test("the declared request form and the package's reader answer every request of the corpus alike", () => {
    const corpus = sparkplugreadCorpus();
    expect(corpus.length).toBeGreaterThan(19_000);
    const form = declaredForm(manifestJson as unknown as ProviderManifest);
    expect(disagreements(form, corpus)).toEqual([]);

    // The census is not vacuous: a copy of the form whose refusal of a request that is not one object says one word
    // more is named on every request that is not one object.
    const drifted: AgentRequestObjectForm = {
      ...form,
      refusals: {
        ...form.refusals,
        notAnObject: { ...form.refusals.notAnObject, sentence: `${form.refusals.notAnObject.sentence} Drifted.` },
      },
    };
    const named = disagreements(drifted, corpus);
    expect(named.length).toBeGreaterThan(0);
    for (const line of named) expect(line).toContain("Drifted.");
  }, 60_000);

  // 0.7 s idle, 0.8 s under coverage, 0.9 to 1.2 s beside an 8-job unit run and 3,936 ms on CI in the same run, so it
  // takes the same 60 s.
  test("sparkplugread's declared form answers the provider reader's verdict, code and sentence on every census request", () => {
    const form = declaredForm(manifestJson as unknown as ProviderManifest);
    const corpus = sparkplugreadCorpus();
    expect(corpus.length).toBeGreaterThan(19_000);
    expect(disagreements(form, corpus)).toEqual([]);
    // Vacuity: the corpus reaches every sentence the reader answers.
    const answered = new Set(
      corpus.flatMap((text) => {
        const reading = readSparkplugAgentStatement(text);
        return reading.ok ? [] : [reading.message];
      }),
    );
    for (const sentence of Object.values(SPARKPLUG_AGENT_SENTENCES)) expect(answered).toContain(sentence);
    // Every id rule admits every code point but NUL, as the reader does: one range, U+0001 to U+10FFFF, and the
    // reader's bound on an id's characters.
    const checks = form.reads.flatMap((read) => read.checks);
    expect(checks.length).toBe(6);
    for (const { rule } of checks) {
      expect(rule.kind === "name" ? rule.characters : null).toEqual([{ from: "\u0001", to: "\u{10FFFF}" }]);
      expect(rule.kind === "name" ? rule.maxLength : null).toBe(SPARKPLUG_AGENT_MAX_ID_CHARACTERS);
    }
    // The agent's own bound, 4,096 characters with the agent's sentence: admitted at it, refused one past it.
    const ofLength = (length: number) => `{"read":"window"${" ".repeat(length - '{"read":"window"}'.length)}}`;
    expect(ofLength(4096).length).toBe(4096);
    expect(admitDeclaredRequest(form, ofLength(4096))).toBeNull();
    expect(readSparkplugAgentStatement(ofLength(4096)).ok).toBe(true);
    expect(admitDeclaredRequest(form, ofLength(4097))).toEqual({
      code: "agent-too-large",
      message:
        "The request is longer than 4096 characters, the most an agent read takes: shorten it. Nothing was sent.",
    });
  }, 60_000);
});
