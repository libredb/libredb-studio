// Run with Bun so the documentation and the application import the same TypeScript registry.
import { readFileSync, writeFileSync } from "node:fs";
import { SHORTCUTS, shortcutLabel } from "../src/lib/keyboard-shortcuts.ts";

/** The one line of docs/FEATURES.md that lists the registered shortcuts, written from the registry. */
export function shortcutDocumentation() {
  return `- **Keyboard shortcuts:** ${Object.values(SHORTCUTS)
    .map((shortcut) => `\`${shortcutLabel(shortcut)}\` to ${shortcut.description}`)
    .join(", ")}.`;
}

/** Replaces the shortcut line of a FEATURES document, leaving every other line as it is. */
export function updateShortcutDocumentation(source) {
  const line = /^- \*\*Keyboard shortcuts:\*\*[^\r\n]*/m;
  if (!line.test(source)) throw new Error("docs/FEATURES.md: the shortcut list is missing");
  return source.replace(line, shortcutDocumentation());
}

if (import.meta.main) {
  const file = new URL("../docs/FEATURES.md", import.meta.url);
  writeFileSync(file, updateShortcutDocumentation(readFileSync(file, "utf8")));
}
