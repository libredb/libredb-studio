/**
 * What a key's row may be asked to do (#3855), as the object tree's `rowActions` decides it for a tree row.
 *
 * A key is not a tree row: it has no `TreeRowModel`, no container and no relation role, so none of that file's gates
 * applies to it. What the two share is the menu, so the items are the tree's own type.
 */
import { Copy, Download, FileText, Play } from "lucide-react";
import type { TreeRowAction } from "@/components/object-tree/row-actions";

/** One row action the engine declares for its keys: its stable id, and the word the menu draws. */
export interface KeyRowAction {
  readonly id: string;
  readonly label: string;
}

export interface KeyActionHandlers {
  /** The row's own activation. Absent where the shell opens no key, and the item is then not drawn. */
  readonly open?: () => void;
  /** Saves the key's bytes as a file. Absent where the engine hands none over or the shell saves none. */
  readonly download?: () => void;
  readonly copyName: () => void;
  /** Runs one declared action by its id. Absent where the shell runs none, and none is then drawn. */
  readonly run?: (actionId: string) => void;
}

export function keyRowActions(declared: readonly KeyRowAction[], handlers: KeyActionHandlers): TreeRowAction[] {
  const { open, download, copyName, run } = handlers;
  return [
    ...(open === undefined ? [] : [{ id: "open", label: "Open", icon: FileText, run: open }]),
    ...(download === undefined ? [] : [{ id: "download", label: "Download", icon: Download, run: download }]),
    { id: "copy-name", label: "Copy name", icon: Copy, run: copyName },
    ...(run === undefined
      ? []
      : declared.map(({ id, label }) => ({ id: `row-action:${id}`, label, icon: Play, run: () => run(id) }))),
  ];
}
