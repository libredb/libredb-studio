"use client";

/**
 * What the sidebar and the schema explorer draw for a connection whose session offers no object tree
 * (`offersObjectTree` in src/lib/db/types.ts), the sidebar only where the session offers no key scan either: a true
 * statement about the engine, never a failure, so no read is issued for it and no error is reported.
 *
 * Imported by its path, never through ./index.ts: tests/components/sidebar/Sidebar.test.tsx replaces that barrel with
 * an explicit list.
 */
import { Database } from "lucide-react";

/** Studio's title for a connection whose session offers no object tree. */
export const OBJECT_TREE_NOT_OFFERED_TITLE = "This engine lists no objects";

/** Studio's sentence for a connection whose session offers no object tree. */
export const OBJECT_TREE_NOT_OFFERED_SENTENCE =
  "Its provider offers no object tree, so there is nothing to browse here. The editor is ready to use.";

/** The panel drawn in place of the tree, or of the object list, for such a connection. */
export function ObjectTreeNotOffered() {
  return (
    <div data-testid="tree-not-offered" className="flex flex-col items-center justify-center py-12 px-6 text-center">
      <div className="w-12 h-12 rounded-full bg-muted flex items-center justify-center mb-4 border border-border">
        <Database strokeWidth={1.5} className="w-6 h-6 text-muted-foreground" />
      </div>
      <h3 className="text-foreground text-xs font-medium mb-1">{OBJECT_TREE_NOT_OFFERED_TITLE}</h3>
      <p className="text-xs text-muted-foreground leading-relaxed">{OBJECT_TREE_NOT_OFFERED_SENTENCE}</p>
    </div>
  );
}
