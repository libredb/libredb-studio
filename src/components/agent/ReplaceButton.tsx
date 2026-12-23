import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import type { AgentAttachment } from "@/lib/agent/attachments";
import type { Replacement } from "@/lib/agent/replacement";
import type { EditorDesk } from "./editor-desk";

const nothingChanges = () => () => {};

/** What an answer's query can take the place of, as the editor is now, and null while there is nothing. */
export function useReplacement(
  editor: EditorDesk | undefined,
  attached: readonly AgentAttachment[],
  answer: string | null,
): Replacement | null {
  return useSyncExternalStore(editor?.subscribe ?? nothingChanges, () =>
    editor === undefined || answer === null ? null : editor.replacement(attached, answer),
  );
}

export interface ReplaceAction {
  readonly label: Replacement["button"];
  readonly onPress: () => void;
}

/** Writes the answer's query over what the question carried from the editor. It runs nothing. */
export function ReplaceButton({ label, onPress }: ReplaceAction) {
  return (
    <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={onPress}>
      {label}
    </Button>
  );
}
