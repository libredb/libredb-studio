/**
 * What the agent's panel says of a question that was not answered, or not to its end, and the one button beside it
 * (#3891). What a provider package said of a refused connection stands beside it, quoted by the component.
 */
import { AGENT_MINIMUM_WINDOW, AGENT_TESTED_WINDOW } from "@/lib/agent/context/window/ranges";
import type { AgentModelError } from "@/lib/agent/types";
import { figure, readsUnavailable, REPLY_CUT, WRITES_AND_YOU_RUN } from "./copy";
import type { AgentFailureCause, AgentTurnFailure } from "./turn-types";

export const ACTIONS = Object.freeze({
  details: "Details",
  "ask-again": "Ask again",
  "check-again": "Check again",
  "suggest-only": 'Use "Only suggests queries"',
  "sign-in": "Sign in",
  "choose-again": "Choose again",
});

export type AgentFailureAction = keyof typeof ACTIONS;

export const KEPT_BELOW = "What it read so far is kept below.";
export const HOW_TO_FIX = "How to fix it";
export const ASK_ADMINISTRATOR = "An administrator can check the model settings.";
export const PACKAGE_WORDS = "The provider package says:";

/** The heading over the words of the model's server: its status and its name for the error, where it gave them. */
export function modelErrorHeading({ status, code }: AgentModelError): string {
  const stated = [status, code].filter((part) => part !== undefined);
  return stated.length === 0 ? "The error:" : `The model server said (${stated.join(", ")}):`;
}

export interface AgentFailureContext {
  readonly connection: string;
  readonly model: string;
}

interface FailureWords {
  readonly says: string | ((context: AgentFailureContext, failure: AgentTurnFailure) => string);
  /** What to do, left out where a provider package's own words stand beside the sentence and name the repair. */
  readonly repair?: string;
  readonly action: AgentFailureAction | null;
}

/** A refusal without a reason of its own, which a proxy in front of Studio can give. */
export const refusedWithStatus = (status: number): string => `Studio answered ${status} without a reason.`;

const NO_TIME: FailureWords = { says: "The model did not answer in time.", action: "ask-again" };

/** Total over the causes: a new reason of the server's does not compile until it has its words here. */
const FAILURES: Readonly<Record<AgentFailureCause, FailureWords>> = {
  "model-not-set-up": { says: "No model is set up on this server.", action: "details" },
  "agent-off": {
    says: "The agent is switched off. Your conversations are kept. Ask an administrator, or check again later.",
    action: "check-again",
  },
  "settings-unknown": {
    says: "Studio cannot use its stored settings, so the agent asks no model.",
    action: "details",
  },
  "model-unreachable": { says: "The model server did not answer.", action: "ask-again" },
  "model-rate-limited": { says: "The model provider is limiting requests. Wait a minute.", action: "ask-again" },
  "model-unauthorized": { says: "The model provider refused Studio's key.", action: "details" },
  "context-overflow": {
    says: (_, { tokens }) =>
      `This question and its data did not fit the model's context window${
        tokens === null ? "" : ` (${figure(tokens.requested)} of ${figure(tokens.limit)} tokens)`
      }.`,
    action: "ask-again",
  },
  "context-window-too-small": {
    says: `The model server gives this model fewer tokens than the agent needs. The agent starts at ${figure(AGENT_MINIMUM_WINDOW)} and is tested from ${figure(AGENT_TESTED_WINDOW)}.`,
    action: "check-again",
  },
  "question-too-long": {
    says: "This is too long for the model. Remove the attached text or ask for less.",
    action: null,
  },
  "deadline-exceeded": NO_TIME,
  "model-timeout": NO_TIME,
  "turn-limit": { says: "The model used all its steps before it had an answer.", action: "ask-again" },
  "model-output-limit": { says: REPLY_CUT, action: "ask-again" },
  "model-cannot-read": {
    says: ({ model }) => `${model} cannot read the database by itself. It can write queries.`,
    action: "suggest-only",
  },
  "agent-switched-off": {
    says: "An administrator switched the agent off, so this answer stopped.",
    action: "ask-again",
  },
  "own-connections-switched-off": {
    says: "An administrator no longer lets the agent use connections that people added themselves, so this answer stopped.",
    action: "ask-again",
  },
  "connection-changed": {
    says: ({ connection }) => `${connection} was changed, so this answer stopped.`,
    action: "ask-again",
  },
  "session-ended": { says: "Your session ended. Sign in again.", action: "sign-in" },
  internal: { says: "Something failed in Studio. The server log has the cause.", action: "ask-again" },
  unexplained: { says: "This answer stopped, and no reason was recorded.", action: "ask-again" },
  "no-answer": { says: "The model ended without an answer.", action: "ask-again" },
  "engine-unsupported": {
    says: ({ connection }) => readsUnavailable(connection),
    repair: WRITES_AND_YOU_RUN,
    action: "suggest-only",
  },
  "profile-target-unsupported": {
    says: ({ connection }) =>
      `Studio has not tested safe reading on the server of ${connection}, so the agent does not read it.`,
    repair: WRITES_AND_YOU_RUN,
    action: "suggest-only",
  },
  "agent-credential-unusable": {
    says: ({ connection }) => `The agent's own sign-in for ${connection} cannot be used.`,
    repair: "Check the agent user, password or token in the connection.",
    action: null,
  },
  "read-roots-required": {
    says: ({ connection }) => `${connection} does not say which files may be read, so the agent cannot read it.`,
    repair: "An administrator adds agentReadRoots to the connection.",
    action: "suggest-only",
  },
  "agent-principal-refused": {
    says: ({ connection }) => `The user or token of ${connection} has more rights than the agent may use.`,
    repair: "Connect with one that can only read.",
    action: null,
  },
  "agent-principal-underprivileged": {
    says: ({ connection }) => `The user or token of ${connection} lacks a right that the agent needs to read.`,
    repair: "Grant it, or connect with one that has it.",
    action: null,
  },
  "server-authorization-off": {
    says: ({ connection }) =>
      `The server of ${connection} does not check what a user may do, so the agent cannot read it safely.`,
    repair: "Turn on its access control and connect with a user that can only read.",
    action: null,
  },
  "connection-unresolvable": { says: ({ connection }) => `${connection} is no longer on this server.`, action: null },
  "provider-unknown": {
    says: ({ connection }) => `This Studio has no provider for the kind of database behind ${connection}.`,
    action: null,
  },
  // The server's own sentence stands in the place of this one wherever it gave one.
  refused: { says: "Studio did not take this question.", action: null },
  "studio-unreachable": { says: "Studio did not answer. Your question is still in the box.", action: null },
  "asked-too-often": { says: "Too many requests. Wait a minute.", action: null },
  "another-question": { says: "Another question of this conversation is still being answered.", action: null },
  "not-saved": { says: ({ connection }) => `${connection} could not be saved on the server.`, action: null },
  "model-cannot-stream": {
    says: ({ model }) => `${model} does not send its answers piece by piece, which the agent needs.`,
    action: "details",
  },
  "stop-refused": { says: "Studio could not stop this answer. Press Stop again.", action: null },
  "answer-lost": {
    says: "The connection to Studio was cut. The answer goes on there and is kept.",
    action: "check-again",
  },
  "conversation-gone": {
    says: "This conversation is no longer on this server. Your next question starts a new one.",
    action: null,
  },
  "containers-not-listed": {
    says: "What you chose to ask about is no longer in the database.",
    action: "choose-again",
  },
  "conversation-not-read": { says: "The conversation could not be read.", action: "check-again" },
  "conversation-of-another-version": {
    says: "This version of Studio cannot read the conversation. New starts another one.",
    action: null,
  },
};

/** The causes whose sentence from the server is for an administrator, under Details, and not what a person reads. */
const SAID_IN_DETAILS: ReadonlySet<AgentFailureCause> = new Set([
  "conversation-not-read",
  "conversation-of-another-version",
]);

export const serverSaid = ({ cause, sentence }: AgentTurnFailure): string | null =>
  SAID_IN_DETAILS.has(cause) ? sentence : null;

/** What is said where an answer should be, and the one button beside it. */
export function describeFailure(
  failure: AgentTurnFailure,
  context: AgentFailureContext,
): { readonly sentence: string; readonly action: AgentFailureAction | null } {
  const { says, repair, action } = FAILURES[failure.cause];
  if (failure.sentence !== null && serverSaid(failure) === null) return { sentence: failure.sentence, action };
  const sentence = typeof says === "string" ? says : says(context, failure);
  return {
    sentence: repair === undefined || failure.packageSentence !== null ? sentence : `${sentence} ${repair}`,
    action,
  };
}
