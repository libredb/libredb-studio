import { describe, expect, test } from "bun:test";
import { SHORTCUTS, matchesShortcut, shortcutLabel, monacoKeybinding } from "@/lib/keyboard-shortcuts";

describe("shared keyboard shortcuts", () => {
  test("matches Latin key values and falls back to physical codes for non-Latin layouts", () => {
    for (const key of ["X", "ч"]) {
      for (const modifier of ["ctrlKey", "metaKey"]) {
        const event = new KeyboardEvent("keydown", { key, code: "KeyX", shiftKey: true, [modifier]: true });
        expect(matchesShortcut(event, SHORTCUTS.newTab)).toBe(true);
      }
    }
    expect(
      matchesShortcut(
        new KeyboardEvent("keydown", { key: "k", code: "KeyV", ctrlKey: true }),
        SHORTCUTS.commandPalette,
      ),
    ).toBe(true);
    expect(
      matchesShortcut(
        new KeyboardEvent("keydown", { key: "m", code: "KeyK", ctrlKey: true }),
        SHORTCUTS.commandPalette,
      ),
    ).toBe(false);
  });

  test("does not confuse missing modifiers, extra modifiers or a different physical key", () => {
    for (const change of [{ ctrlKey: false }, { shiftKey: false }, { altKey: true }, { code: "KeyY" }, { code: "" }]) {
      const event = new KeyboardEvent("keydown", { code: "KeyX", ctrlKey: true, shiftKey: true, ...change });
      expect(matchesShortcut(event, SHORTCUTS.newTab)).toBe(false);
    }
    expect(
      matchesShortcut(new KeyboardEvent("keydown", { code: "KeyK", ctrlKey: true }), SHORTCUTS.commandPalette),
    ).toBe(true);
    expect(
      matchesShortcut(
        new KeyboardEvent("keydown", { code: "KeyK", ctrlKey: true, shiftKey: true }),
        SHORTCUTS.commandPalette,
      ),
    ).toBe(false);
    expect(
      matchesShortcut(
        new KeyboardEvent("keydown", { code: "KeyF", altKey: true, shiftKey: true }),
        SHORTCUTS.formatQuery,
      ),
    ).toBe(true);
    expect(
      matchesShortcut(
        new KeyboardEvent("keydown", { code: "KeyF", altKey: true, shiftKey: true, ctrlKey: true }),
        SHORTCUTS.formatQuery,
      ),
    ).toBe(false);
  });

  test("labels and Monaco bindings describe the same registered chords", () => {
    const monaco = {
      KeyMod: { CtrlCmd: 2048, Alt: 512, Shift: 1024 },
      KeyCode: { Enter: 3, KeyF: 36, KeyK: 41, KeyX: 54 },
    };
    expect(shortcutLabel(SHORTCUTS.executeQuery)).toBe("Cmd/Ctrl+Enter");
    expect(shortcutLabel(SHORTCUTS.formatQuery)).toBe("Alt+Shift+F");
    expect(shortcutLabel(SHORTCUTS.newTab)).toBe("Cmd/Ctrl+Shift+X");
    expect(monacoKeybinding(SHORTCUTS.executeQuery, monaco)).toBe(2051);
    expect(monacoKeybinding(SHORTCUTS.formatQuery, monaco)).toBe(1572);
    expect(monacoKeybinding(SHORTCUTS.commandPalette, monaco)).toBe(2089);
  });

  // Both refusals are transient and reader-visible, so the published description names both: the
  // rename input (#745) and the object-apply window (D82). X27 shipped with only the first.
  test("the new-tab description names both windows in which the shortcut is refused", () => {
    expect(SHORTCUTS.newTab.description).toBe(
      "open a new query tab (except while renaming a tab or while an object apply is in flight)",
    );
  });
});
