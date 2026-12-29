import { describe, expect, test } from "bun:test";
import {
  CONFIRMATION_REFUSAL_MAX_CHARACTERS,
  CONFIRMATION_TARGET_MAX_CHARACTERS,
  CONFIRMATION_TARGETS_MAX,
  CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS,
} from "@libredb/provider-sdk/calls";
import { heldStatementVerdict, UNREADABLE_VERDICT_ANSWER } from "@/workspace/statement-verdict";

/**
 * The embedded workspace holds a host's statement verdict (`onStatementVerdict`) to its form before it acts on it: a
 * held answer is a frozen copy of the form's own members, and anything else is refused in one sentence that quotes
 * nothing the host sent, so no answer of another form opens a dialog or runs a statement.
 */
describe("the workspace's statement verdict form", () => {
  test("a verdict of each form is held as a frozen copy of its own members, and any other member is dropped", () => {
    const run = heldStatementVerdict({ decision: "run", extra: "dropped" });
    expect(run).toEqual({ decision: "run" });
    expect(Object.isFrozen(run)).toBe(true);

    const sentence = `Send one statement per run (${crypto.randomUUID()}).`;
    const refuse = heldStatementVerdict({ decision: "refuse", refusal: sentence, unreadable: true });
    expect(refuse).toEqual({ decision: "refuse", refusal: sentence });
    expect(Object.isFrozen(refuse)).toBe(true);

    const untyped = heldStatementVerdict({ decision: "confirm", unreadable: true, typedConfirmation: null, x: 1 });
    expect(untyped).toEqual({ decision: "confirm", unreadable: true, typedConfirmation: null });
    expect(Object.isFrozen(untyped)).toBe(true);

    const textAsk = { type: "text", expected: "items", targets: ["dropped"] };
    const typedText = heldStatementVerdict({ decision: "confirm", unreadable: false, typedConfirmation: textAsk });
    expect(typedText).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "text", expected: "items" },
    });
    expect(Object.isFrozen(typedText)).toBe(true);
    if (typedText.decision !== "confirm") throw new Error("a confirm verdict was not held as one");
    expect(Object.isFrozen(typedText.typedConfirmation)).toBe(true);
    expect(typedText.typedConfirmation).not.toBe(textAsk);

    const targets = ["items", "", "orders"];
    const nameAsk = { type: "connection-name", expected: "Keys", targets, note: "dropped" };
    const typedName = heldStatementVerdict({ decision: "confirm", unreadable: false, typedConfirmation: nameAsk });
    expect(typedName).toEqual({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: { type: "connection-name", expected: "Keys", targets: ["items", "", "orders"] },
    });
    if (typedName.decision !== "confirm" || typedName.typedConfirmation?.type !== "connection-name") {
      throw new Error("a connection-name ask was not held as one");
    }
    expect(Object.isFrozen(typedName.typedConfirmation)).toBe(true);
    expect(Object.isFrozen(typedName.typedConfirmation.targets)).toBe(true);
    expect(typedName.typedConfirmation.targets).not.toBe(targets);
    targets.push("later");
    expect(typedName.typedConfirmation.targets).toEqual(["items", "", "orders"]);

    const atBounds = heldStatementVerdict({
      decision: "confirm",
      unreadable: false,
      typedConfirmation: {
        type: "connection-name",
        expected: "Keys",
        targets: Array.from({ length: CONFIRMATION_TARGETS_MAX }, () => "k".repeat(CONFIRMATION_TARGET_MAX_CHARACTERS)),
      },
    });
    expect(atBounds.decision).toBe("confirm");
    expect(
      heldStatementVerdict({ decision: "refuse", refusal: "r".repeat(CONFIRMATION_REFUSAL_MAX_CHARACTERS) }),
    ).toEqual({ decision: "refuse", refusal: "r".repeat(CONFIRMATION_REFUSAL_MAX_CHARACTERS) });
    const longest = "t".repeat(CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS);
    expect(
      heldStatementVerdict({
        decision: "confirm",
        unreadable: false,
        typedConfirmation: { type: "text", expected: longest },
      }),
    ).toEqual({ decision: "confirm", unreadable: false, typedConfirmation: { type: "text", expected: longest } });
  });

  const marker = crypto.randomUUID();
  const confirm = (typedConfirmation: unknown) => ({ decision: "confirm", unreadable: false, typedConfirmation });
  const refused: ReadonlyArray<readonly [string, unknown]> = [
    ["undefined", undefined],
    ["null", null],
    ["a string", `run ${marker}`],
    ["a number", 1],
    ["a list", [{ decision: "run" }]],
    ["an empty object", {}],
    ["another decision", { decision: "ok" }],
    ["a decision in another case", { decision: "RUN" }],
    ["a refusal with no sentence", { decision: "refuse" }],
    ["a refusal with an empty sentence", { decision: "refuse", refusal: "" }],
    ["a refusal that is no text", { decision: "refuse", refusal: [marker] }],
    [
      "a refusal over the bound",
      { decision: "refuse", refusal: `${marker}${"r".repeat(CONFIRMATION_REFUSAL_MAX_CHARACTERS)}` },
    ],
    ["a confirm with no unreadable", { decision: "confirm", typedConfirmation: null }],
    ["a confirm whose unreadable is no boolean", { decision: "confirm", unreadable: "false", typedConfirmation: null }],
    ["a confirm with no typedConfirmation", { decision: "confirm", unreadable: false }],
    ["a typed ask that is no object", confirm(marker)],
    ["a text ask with an empty expected value", confirm({ type: "text", expected: "" })],
    ["a text ask with no expected value", confirm({ type: "text" })],
    [
      "a text ask over the bound",
      confirm({ type: "text", expected: `${marker}${"t".repeat(CONFIRMATION_TYPED_TEXT_MAX_CHARACTERS)}` }),
    ],
    ["a name ask with an empty expected value", confirm({ type: "connection-name", expected: "", targets: [] })],
    ["a name ask with no targets", confirm({ type: "connection-name", expected: "Keys" })],
    ["a name ask whose targets are no list", confirm({ type: "connection-name", expected: "Keys", targets: marker })],
    ["a name ask with a non-text target", confirm({ type: "connection-name", expected: "Keys", targets: [marker, 1] })],
    [
      "a name ask with a target over the bound",
      confirm({
        type: "connection-name",
        expected: "Keys",
        targets: [`${marker}${"k".repeat(CONFIRMATION_TARGET_MAX_CHARACTERS)}`],
      }),
    ],
    [
      "a name ask with more targets than the bound",
      confirm({
        type: "connection-name",
        expected: "Keys",
        targets: Array.from({ length: CONFIRMATION_TARGETS_MAX + 1 }, () => marker),
      }),
    ],
    ["an ask of another type", confirm({ type: "checkbox", expected: marker })],
  ];

  test.each(refused)(
    "an answer of any other form is refused in the seam's sentence, quoting nothing: %s",
    (_, answer) => {
      let thrown: unknown;
      try {
        heldStatementVerdict(answer);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe(UNREADABLE_VERDICT_ANSWER);
      expect((thrown as Error).message).not.toContain(marker);
    },
  );
});
