import { describe, expect, test } from "bun:test";
import type { readStatementVerdict } from "@/exports/providers";
import type { StatementVerdict, TypedConfirmation } from "@/exports/types";
import type { StudioWorkspaceProps } from "@/exports/workspace";

/**
 * The verdict a host's server answers with `readStatementVerdict` of `@libredb/studio/providers`, named by a package
 * consumer: `StatementVerdict` and the `TypedConfirmation` it carries are exported by `@libredb/studio/types`, the
 * function's answer is a `StatementVerdict`, and it is what the workspace's `onStatementVerdict` prop answers
 * (`StudioWorkspaceProps` of `@libredb/studio/workspace`). The assignments are checked by `bun run typecheck`, and the values at run
 * time. This file reads `src/exports/`, not the built `dist/`: the packed library's types are `bun run attw`'s.
 */
describe("the statement verdict a package consumer can name", () => {
  test("a package consumer can name the verdict a host's server answers and the typed ask it carries", () => {
    const text: TypedConfirmation = { type: "text", expected: "items" };
    const name: TypedConfirmation = { type: "connection-name", expected: "Keys", targets: ["items"] };
    const verdicts: StatementVerdict[] = [
      { decision: "run" },
      { decision: "confirm", unreadable: false, typedConfirmation: null },
      { decision: "confirm", unreadable: true, typedConfirmation: text },
      { decision: "confirm", unreadable: false, typedConfirmation: name },
      { decision: "refuse", refusal: "Send one statement per run." },
    ];
    const answered: StatementVerdict = verdicts[0] as Awaited<ReturnType<typeof readStatementVerdict>>;
    const prop: NonNullable<StudioWorkspaceProps["onStatementVerdict"]> = async () => answered;

    expect(verdicts.map(({ decision }) => decision)).toEqual(["run", "confirm", "confirm", "confirm", "refuse"]);
    expect(answered).toEqual({ decision: "run" });
    expect(prop).toBeInstanceOf(Function);
  });
});
