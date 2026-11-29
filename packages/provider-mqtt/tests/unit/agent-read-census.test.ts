/**
 * The census of MQTT's agent read request: the form the manifest declares (`statementLanguageData.agent.request`),
 * read by the SDK's engine-neutral admission (`admitDeclaredRequest`), and the package's own reader
 * (`readMqttAgentStatement`), which reads every request before the provider sends anything, must answer every request
 * of the corpus alike, admitted or refused with the same code and the same sentence. The form is what the agent tells
 * the model and the reader is what the provider does, so a form that drifted from its reader would tell the model one
 * thing and the broker another; the census names every such request instead.
 */
import { describe, expect, test } from "bun:test";
import { type AgentRequestForm, admitDeclaredRequest, type ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { readMqttAgentStatement } from "../../src/agent-statement";
import { mqttreadCorpus } from "../helpers/mqttread-corpus";

/** The read request form MQTT's manifest declares for its agent reads. */
function declaredForm(manifest: ProviderManifest): AgentRequestForm {
  const data = manifest.engines[0]?.statementLanguageData;
  if (data === null || data === undefined || data.agent === null) {
    throw new Error("The manifest's engine states no agent read request form, so there is nothing to census.");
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
function disagreements(form: AgentRequestForm, corpus: readonly string[]): string[] {
  const lines: string[] = [];
  for (const text of corpus) {
    if (text.length > form.maxCharacters) continue;
    const declared = admitDeclaredRequest(form, text);
    const reading = readMqttAgentStatement(text);
    const read = reading.ok ? null : { code: reading.code, message: reading.message };
    if (described(declared) !== described(read)) {
      lines.push(
        `${JSON.stringify(text)} is ${described(declared)} by the declared form and ${described(read)} by the reader`,
      );
    }
  }
  return lines;
}

describe("MQTT's agent read request census", () => {
  test("the declared request form and the package's reader answer every request of the corpus alike", () => {
    const corpus = mqttreadCorpus();
    expect(corpus.length).toBeGreaterThan(1_000);
    const form = declaredForm(manifestJson as unknown as ProviderManifest);
    expect(disagreements(form, corpus)).toEqual([]);

    // The census is not vacuous: a copy of the form whose refusal of a request that is not one object says one word
    // more is named on every request that is not one object.
    const drifted: AgentRequestForm = {
      ...form,
      refusals: {
        ...form.refusals,
        notAnObject: { ...form.refusals.notAnObject, sentence: `${form.refusals.notAnObject.sentence} Drifted.` },
      },
    };
    const named = disagreements(drifted, corpus);
    expect(named.length).toBeGreaterThan(0);
    for (const line of named) expect(line).toContain("Drifted.");
  });
});
