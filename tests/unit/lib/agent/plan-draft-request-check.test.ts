import { randomUUID } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { planDraftRequestReader } from "@/lib/agent/plan-draft-request-check";
import type { DestructiveVocabulary } from "@/lib/db/destructive-vocabulary";
import { consoleTextOverLimit } from "@/lib/db/statement-language-row";

/**
 * Which request check reads a plan draft (#3379): the engine's editor reader where its statement language row has
 * one, else its agent request rules, else none. Plain fake rows and admissions, no catalog and no package, so each
 * case states the precedence alone. Every sentence is generated at run time; nothing here reads a file, a path, a
 * mode or a line ending, so the three platforms take the same steps.
 */

type Admit = (text: string) => { readonly code: string; readonly message: string } | null;

/** A row whose editor reader answers `answer`, recording every text it is handed; `maxTextBytes` where given. */
function editorRow(answer: string | undefined, maxTextBytes?: number) {
  const texts: string[] = [];
  const row: DestructiveVocabulary = {
    operations: new Set(),
    read: () => [],
    decidesAlone: true,
    refuse: (text) => {
      texts.push(text);
      return answer;
    },
    ...(maxTextBytes === undefined ? {} : { maxTextBytes }),
  };
  return { row, texts };
}

/** A row that states no editor reader, the shape a `names-no-operation` reader compiles to. */
const NO_READER_ROW: DestructiveVocabulary = { operations: new Set(), read: () => [], decidesAlone: true };

/** An admission answering `answer`, recording every text it is handed. */
function recordingAdmit(answer: ReturnType<Admit>) {
  const texts: string[] = [];
  const admit: Admit = (text) => {
    texts.push(text);
    return answer;
  };
  return { admit, texts };
}

const identity = (sentence: string): string => sentence;

describe("which request check reads a plan draft", () => {
  test("the editor's reader reads a draft where the engine's row has one, and the agent request rules are not asked", () => {
    const sentence = `refused ${randomUUID()}`;
    const draft = `draft ${randomUUID()}`;

    const refusing = editorRow(sentence);
    const admitting = recordingAdmit(null);
    const refused = planDraftRequestReader(refusing.row, admitting.admit, identity);
    expect(refused?.(draft)).toEqual({ rules: "editor", verdict: "refused", sentence });
    expect(refusing.texts).toEqual([draft]);
    expect(admitting.texts).toEqual([]);

    // The case the precedence is for: the agent rules would refuse a draft the editor runs.
    const sending = editorRow(undefined);
    const objecting = recordingAdmit({ code: "flags", message: `objection ${randomUUID()}` });
    const accepted = planDraftRequestReader(sending.row, objecting.admit, identity);
    expect(accepted?.(draft)).toEqual({ rules: "editor", verdict: "accepted" });
    expect(sending.texts).toEqual([draft]);
    expect(objecting.texts).toEqual([]);
  });

  test("the editor's reader refuses a text over the row's bound with the bound's sentence, before its own verdict", () => {
    const bounded = editorRow(undefined, 8);
    const draft = "x".repeat(9);
    const reader = planDraftRequestReader(bounded.row, null, identity);

    const over = consoleTextOverLimit(draft, 8);
    if (over === undefined) throw new Error("the draft is within the bound");
    expect(reader?.(draft)).toEqual({ rules: "editor", verdict: "refused", sentence: over });
    expect(bounded.texts).toEqual([]);
  });

  test("an engine whose row has no editor reader is read by its agent request rules", () => {
    const code = `code-${randomUUID()}`;
    const message = `refused ${randomUUID()}`;
    const draft = `draft ${randomUUID()}`;

    const refusing = recordingAdmit({ code, message });
    expect(planDraftRequestReader(NO_READER_ROW, refusing.admit, identity)?.(draft)).toEqual({
      rules: "agent",
      verdict: "refused",
      code,
      sentence: message,
    });
    expect(refusing.texts).toEqual([draft]);

    const admitting = recordingAdmit(null);
    expect(planDraftRequestReader(null, admitting.admit, identity)?.(draft)).toEqual({
      rules: "agent",
      verdict: "accepted",
    });
    expect(admitting.texts).toEqual([draft]);
  });

  test("an engine with neither states no request check", () => {
    expect(planDraftRequestReader(null, null, identity)).toBeUndefined();
    expect(planDraftRequestReader(null, undefined, identity)).toBeUndefined();
    expect(planDraftRequestReader(NO_READER_ROW, null, identity)).toBeUndefined();
    expect(planDraftRequestReader(NO_READER_ROW, undefined, identity)).toBeUndefined();
  });

  test("a refusal's sentence is recorded as the scrub answers it", () => {
    const sentence = `refused ${randomUUID()}`;
    const scrubbed = `scrubbed ${randomUUID()}`;
    const handed: string[] = [];
    const scrub = (text: string): string => {
      handed.push(text);
      return scrubbed;
    };

    expect(planDraftRequestReader(editorRow(sentence).row, null, scrub)?.("a")).toEqual({
      rules: "editor",
      verdict: "refused",
      sentence: scrubbed,
    });
    expect(planDraftRequestReader(NO_READER_ROW, () => ({ code: "c", message: sentence }), scrub)?.("a")).toEqual({
      rules: "agent",
      verdict: "refused",
      code: "c",
      sentence: scrubbed,
    });
    expect(handed).toEqual([sentence, sentence]);

    // An accepted verdict has no sentence, so nothing is handed to the scrub.
    planDraftRequestReader(editorRow(undefined).row, null, scrub)?.("a");
    planDraftRequestReader(NO_READER_ROW, () => null, scrub)?.("a");
    expect(handed).toEqual([sentence, sentence]);
  });

  test("a reader that throws is not caught", () => {
    const thrown = new Error(`defect ${randomUUID()}`);
    const throwingRow: DestructiveVocabulary = {
      ...NO_READER_ROW,
      refuse: () => {
        throw thrown;
      },
    };
    const throwingAdmit: Admit = () => {
      throw thrown;
    };

    expect(() => planDraftRequestReader(throwingRow, null, identity)?.("a")).toThrow(thrown);
    expect(() => planDraftRequestReader(NO_READER_ROW, throwingAdmit, identity)?.("a")).toThrow(thrown);
  });
});
