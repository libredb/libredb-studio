/**
 * What an administrator reads after a test of the AI model. Each sentence is Studio's own and is built from the settings
 * and a status alone: a server repeats keys and says what it likes, so nothing it sent is ever handed to this module.
 */
import type { ModelTestAnswer, ModelTestResult } from "./answer";

export const MODEL_TEST_READY = "The model works: it answered piece by piece and called the tool it was offered.";

export const MODEL_TEST_NO_TOOLS =
  "The model answered and did not call the tool it was offered. The agent can still work with it: it asks for each step as text.";

export const MODEL_TEST_NOT_STREAMED =
  "The server answered, but not with a model's answer sent piece by piece, which the agent needs. Check that the address leads to the API and not to a web page.";

export const MODEL_TEST_WRONG_ARGUMENTS =
  "The model called the tool with values that do not fit, so the agent cannot work with it. Choose another model.";

const seconds = new Intl.NumberFormat("en-GB", { style: "unit", unit: "second", unitDisplay: "long" });

export const modelTestTimeout = (timeoutMs: number): string =>
  `The model did not answer within ${seconds.format(timeoutMs / 1000)}. A server that loads the model first can take longer: test again, or raise AGENT_MODEL_TURN_TIMEOUT_MS.`;

/** What the sentence of a refusal depends on beside its result. */
export interface RefusalFacts {
  /** The status of the refusal, from 400 up; absent where the server stated none. */
  readonly status?: number;
  readonly keySent: boolean;
  /** The provider `openai` at an address that is not its own. */
  readonly openaiElsewhere: boolean;
}

/** The results that say how the server refused, or that it gave no usable answer. */
export type RefusalResult = Extract<
  ModelTestResult,
  "request-refused" | "key-refused" | "redirected" | "not-found" | "rate-limited" | "unreachable"
>;

const REFUSALS: Readonly<Record<RefusalResult, (http: string, facts: RefusalFacts) => string>> = {
  "request-refused": (http) =>
    `The server refused a request that offers a tool${http}. If the model takes no tools, only "Only suggests queries" works with it. Some servers answer a wrong key or a wrong model name in this way too.`,
  "key-refused": (http, { keySent }) =>
    keySent
      ? `The server refused the key${http}. Check the key, and that it may use this model.`
      : `The server asks for a key${http}, and none is set for this address. Set the key and test again.`,
  // Without the address, which is a word of the server and can repeat a key.
  redirected: (_, { keySent }) =>
    `The server sent Studio on to another address${keySent ? ", which does not get the key" : ""}. Ask whoever runs the server for the address of its API.`,
  "not-found": (http, { openaiElsewhere }) => {
    const known = `The server does not know this address or this model${http}. Check the model's name, and that the address ends where the API begins, such as /v1.`;
    if (!openaiElsewhere) return known;
    return `${known} With openai Studio asks at /responses. Choose custom for a compatible server that does not have it.`;
  },
  "rate-limited": (http) =>
    `The server refused because of a limit${http}: too many requests, or no credit left on the account. Wait a minute and test again, or check the account.`,
  unreachable: (http, { status }) =>
    status === undefined
      ? "Studio got no usable answer from this address. Check that the server runs, and that it can be reached from the machine Studio runs on: inside a container, localhost is the container itself."
      : `The server answered with an error${http}. Its own log has the cause.`,
};

export function modelTestRefusal(result: RefusalResult, facts: RefusalFacts): ModelTestAnswer {
  const { status } = facts;
  const sentence = REFUSALS[result](status === undefined ? "" : ` (HTTP ${status})`, facts);
  return { result, sentence, ...(status === undefined ? {} : { status }) };
}
