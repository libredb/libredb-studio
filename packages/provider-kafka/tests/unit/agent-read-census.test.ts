/**
 * The census of Kafka's agent read request: the form the manifest declares (`statementLanguageData.agent.request`),
 * read by the SDK's engine-neutral admission (`admitDeclaredRequest`), and the package's own reader
 * (`readKafkaAgentStatement`), which reads every request before the provider sends anything, must answer every request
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
import { readKafkaAgentStatement } from "../../src/agent-metadata-read";
import { kafkareadCorpus } from "../helpers/kafkaread-corpus";

/** The read request form Kafka's manifest declares for its agent reads. */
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
    const reading = readKafkaAgentStatement(text);
    const read = reading.ok ? null : { code: reading.code, message: reading.message };
    if (described(declared) !== described(read)) {
      lines.push(
        `${JSON.stringify(text)} is ${described(declared)} by the declared form and ${described(read)} by the reader`,
      );
    }
  }
  return lines;
}

describe("Kafka's agent read request census", () => {
  test("the declared request form and the package's reader answer every request of the corpus alike", () => {
    const corpus = kafkareadCorpus();
    expect(corpus.length).toBeGreaterThan(90_000);
    const form = declaredForm(manifestJson as unknown as ProviderManifest);
    expect(disagreements(form, corpus)).toEqual([]);

    // The census is not vacuous: a copy of the form whose limit admits 501 is named on the requests that write 501.
    const drifted: AgentRequestObjectForm = {
      ...form,
      common: form.common.map((entry) =>
        entry.key === "limit" && entry.rule.kind === "integer"
          ? { ...entry, rule: { ...entry.rule, maximum: 501 } }
          : entry,
      ),
    };
    expect(drifted.common).not.toEqual(form.common);
    const named = disagreements(drifted, corpus);
    expect(named.length).toBeGreaterThan(0);
    for (const line of named) expect(line).toContain("501");
  });
});
