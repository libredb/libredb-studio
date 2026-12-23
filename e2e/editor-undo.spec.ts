/**
 * Text that Studio puts into the open tab is one step of the editor's undo history (#3880), and the history of one tab
 * is never reachable from another. Asserted in the real editor, because a stand-in has no undo stack.
 *
 * Runs under playwright.config.ts's "chromium" project, whose server keeps its storage in the browser, so the saved
 * queries a test writes to `localStorage` are what the Saved tab lists.
 */
import { expect, test, type Page } from "@playwright/test";

const SAVED_QUERIES_KEY = "libredb_saved_queries";
const TYPED = "SELECT typed_and_not_saved";
const SAVED_REPORT = {
  id: "editor-undo-report",
  name: "Undo Report",
  query: "SELECT a\nFROM saved_report;\nSELECT b FROM saved_report",
  // The type of the embedded sample every account opens on: the Saved tab lists the open connection's queries only.
  connectionType: "libredb",
  createdAt: "2026-12-23T10:00:00.000Z",
  updatedAt: "2026-12-23T10:00:00.000Z",
};
const CRLF_REPORT = {
  ...SAVED_REPORT,
  id: "editor-undo-crlf",
  name: "Windows Report",
  query: "SELECT a\r\nFROM windows_report",
};

/** A statement longer than the editor is tall, one name per line. */
const longReport = (id: string, column: string) => ({
  ...SAVED_REPORT,
  id,
  name: `Long ${column} report`,
  query: `SELECT\n${Array.from({ length: 80 }, (_, line) => `  ${column}_${line},`).join("\n")}\n  1`,
});
const LONG_REPORT = longReport("editor-undo-long", "first");
const OTHER_LONG_REPORT = longReport("editor-undo-other-long", "second");

type EditorHandle = {
  getValue(): string;
  getScrollTop(): number;
  getPosition(): { lineNumber: number; column: number } | null;
};
type MonacoWindow = { monaco?: { editor: { getEditors(): EditorHandle[] } } };

async function editorValue(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as MonacoWindow).monaco!.editor.getEditors()[0].getValue());
}

async function typeInEditor(page: Page, sql: string): Promise<void> {
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.type(sql);
  await page.keyboard.press("Escape");
  await expect.poll(() => editorValue(page)).toBe(sql);
}

async function loadSavedQuery(page: Page, report: { name: string; query: string }): Promise<void> {
  await page.getByRole("button", { name: "Saved", exact: true }).click();
  await page.getByRole("button", { name: report.name, exact: true }).click();
  await expect.poll(() => editorValue(page)).toBe(report.query);
}

/** Presses a key in the editor, focused as a person focuses it, by a click into its text (its first visible line). */
async function pressInEditor(page: Page, key: string): Promise<void> {
  await page
    .locator(".monaco-editor .view-line")
    .first()
    .click({ position: { x: 5, y: 5 } });
  await page.keyboard.press(key);
}
const undo = (page: Page) => pressInEditor(page, "ControlOrMeta+Z");
const redo = (page: Page) => pressInEditor(page, "ControlOrMeta+Shift+Z");

test.describe("undo in the query editor", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.evaluate(({ key, records }) => localStorage.setItem(key, JSON.stringify(records)), {
      key: SAVED_QUERIES_KEY,
      records: [SAVED_REPORT, CRLF_REPORT, LONG_REPORT, OTHER_LONG_REPORT],
    });
    await page.locator('input[type="email"]').fill("user@libredb.org");
    await page.locator('input[type="password"]').fill("test-user");
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("/");
    await expect(page.locator(".monaco-editor").first()).toBeVisible({ timeout: 15_000 });
    await page.waitForFunction(() => ((window as unknown as MonacoWindow).monaco?.editor.getEditors().length ?? 0) > 0);
  });

  test("one undo brings back the typed text a saved query replaced, and one redo the saved query", async ({ page }) => {
    await typeInEditor(page, TYPED);
    await loadSavedQuery(page, SAVED_REPORT);

    await undo(page);
    expect(await editorValue(page)).toBe(TYPED);
    await redo(page);
    expect(await editorValue(page)).toBe(SAVED_REPORT.query);
  });

  test("each saved query keeps its own line endings, and undo and redo bring back every text exactly", async ({
    page,
  }) => {
    await page.locator(".monaco-editor .view-lines").first().click();
    await page.keyboard.type("SELECT 1,");
    await page.keyboard.press("Enter");
    await page.keyboard.type("2");
    await page.keyboard.press("Escape");
    const typed = await editorValue(page);
    // LF, then CRLF, then LF again: Monaco keeps an undo step as offsets, which a change of line endings moves.
    await loadSavedQuery(page, SAVED_REPORT);
    await loadSavedQuery(page, CRLF_REPORT);
    await loadSavedQuery(page, LONG_REPORT);

    for (const text of [CRLF_REPORT.query, SAVED_REPORT.query, typed]) {
      await undo(page);
      expect(await editorValue(page)).toBe(text);
    }
    for (const text of [SAVED_REPORT.query, CRLF_REPORT.query, LONG_REPORT.query]) {
      await redo(page);
      expect(await editorValue(page)).toBe(text);
    }
  });

  test("a loaded text puts the caret at its start, so Run still means its first statement", async ({ page }) => {
    await typeInEditor(page, TYPED);
    await loadSavedQuery(page, SAVED_REPORT);
    expect(
      await page.evaluate(() => (window as unknown as MonacoWindow).monaco!.editor.getEditors()[0].getPosition()),
    ).toEqual({ lineNumber: 1, column: 1 });
  });

  test("a loaded text is shown from its first line, wherever the text before it was scrolled to", async ({ page }) => {
    const scrollTop = () =>
      page.evaluate(() => (window as unknown as MonacoWindow).monaco!.editor.getEditors()[0].getScrollTop());
    await loadSavedQuery(page, LONG_REPORT);
    await pressInEditor(page, "ControlOrMeta+End");
    await expect.poll(scrollTop).toBeGreaterThan(500);

    await loadSavedQuery(page, OTHER_LONG_REPORT);
    await expect.poll(scrollTop).toBe(0);
  });

  test("one undo brings back the text Clear took out", async ({ page }) => {
    await typeInEditor(page, TYPED);
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect.poll(() => editorValue(page)).toBe("");

    await undo(page);
    expect(await editorValue(page)).toBe(TYPED);
  });

  test("undo in a second tab never shows the first tab's text", async ({ page }) => {
    await typeInEditor(page, TYPED);
    await page.getByRole("button", { name: "New tab" }).click();
    await expect.poll(() => editorValue(page)).toBe("");
    await undo(page);
    expect(await editorValue(page)).toBe("");

    await typeInEditor(page, "SELECT second");
    for (let press = 0; press < 20; press++) {
      await undo(page);
      expect(await editorValue(page)).not.toContain("typed_and_not_saved");
    }
    expect(await editorValue(page)).toBe("");
  });

  test("undo in a new tab does not show a first tab that was cleared before the switch", async ({ page }) => {
    // Both tabs hold the empty text, so the switch writes nothing the buffer does not already hold.
    await typeInEditor(page, TYPED);
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect.poll(() => editorValue(page)).toBe("");
    await page.getByRole("button", { name: "New tab" }).click();
    await expect(page.getByRole("tab", { name: "Query 2" })).toHaveAttribute("aria-selected", "true");
    await undo(page);
    expect(await editorValue(page)).toBe("");
  });
});
