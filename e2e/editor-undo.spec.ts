/**
 * Text that Studio puts into the open tab is one step of the editor's undo history (#3880), and the history of one tab
 * is never reachable from another, on the same connection or on another one. Asserted in the real editor, because a stand-in has no undo stack.
 *
 * Runs under playwright.config.ts's "chromium" project, whose server keeps its storage in the browser, so the saved
 * queries a test writes to `localStorage` are what the Saved tab lists.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";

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
/** One for the second embedded sample, whose tabs offer Format, with line breaks that Format does not write. */
const LONG_REPORT_TO_FORMAT = {
  ...longReport("editor-undo-to-format", "third"),
  connectionType: "sqlite",
  query: longReport("", "third").query.replaceAll("\n  ", "\r\n"),
};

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

async function editorMounted(page: Page): Promise<void> {
  await expect(page.locator(".monaco-editor").first()).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(() => ((window as unknown as MonacoWindow).monaco?.editor.getEditors().length ?? 0) > 0);
}

async function seedSavedQueries(page: Page): Promise<void> {
  await page.goto("/login");
  await page.evaluate(({ key, records }) => localStorage.setItem(key, JSON.stringify(records)), {
    key: SAVED_QUERIES_KEY,
    records: [SAVED_REPORT, CRLF_REPORT, LONG_REPORT, OTHER_LONG_REPORT, LONG_REPORT_TO_FORMAT],
  });
}

/** What the browser keeps of the open tabs, by the storage key of their connection. */
async function storedTabs(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() =>
    Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith("libredb_workspace_tabs_v1:"))),
  );
}

// The two embedded samples an administrator opens. The first is the one every account starts on.
const FIRST = { name: "Sample (LibreDB)", storedAs: "libredb_workspace_tabs_v1:seed:libredb-embedded-sample" };
const SECOND = { name: "Sample (Employees)", storedAs: "libredb_workspace_tabs_v1:seed:sqlite-embedded-sample" };

/** Opens a connection from the sidebar and waits for the tabs it was left with, which its stored entry shows. */
async function openConnection(page: Page, connection: typeof FIRST): Promise<void> {
  await page.getByText(connection.name, { exact: true }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: connection.name })).toBeVisible();
  await expect.poll(async () => connection.storedAs in (await storedTabs(page))).toBe(true);
}

async function signInAsAdministrator(page: Page): Promise<void> {
  await seedSavedQueries(page);
  await page.locator('input[type="email"]').fill("admin@libredb.org");
  await page.locator('input[type="password"]').fill("test-admin");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL(/\/admin/);
  await page.goto("/");
  await editorMounted(page);
  await openConnection(page, FIRST);
}

/** Collects the body of every request that runs a query. */
function sentQueries(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/db\/(multi-)?query$/.test(request.url())) sent.push(request.postData() ?? "");
  });
  return sent;
}

/** A page whose Monaco takes the line endings of this platform for a new text. */
async function pageOn(browser: Browser, platform: "Windows" | "Linux"): Promise<Page> {
  const system = platform === "Windows" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  const context = await browser.newContext({
    userAgent: `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36`,
  });
  return context.newPage();
}

/** The two loads that change the line endings of an editor that has held no line break yet. */
const CHANGED_ENDINGS = [
  { platform: "Linux", report: CRLF_REPORT },
  { platform: "Windows", report: SAVED_REPORT },
] as const;

test.describe("undo in the query editor", () => {
  test.beforeEach(async ({ page }) => {
    await seedSavedQueries(page);
    await page.locator('input[type="email"]').fill("user@libredb.org");
    await page.locator('input[type="password"]').fill("test-user");
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("/");
    await editorMounted(page);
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

  test("redo in a new tab does not show what was undone in the first", async ({ page }) => {
    await typeInEditor(page, TYPED);
    for (let press = 0; press < 30 && (await editorValue(page)) !== ""; press++) await undo(page);
    expect(await editorValue(page)).toBe("");

    await page.getByRole("button", { name: "New tab" }).click();
    await expect(page.getByRole("tab", { name: "Query 2" })).toHaveAttribute("aria-selected", "true");
    await redo(page);
    expect(await editorValue(page)).toBe("");
  });

  // The restore reads the open connection from the first answer, and Monaco starts from the second.
  for (const [last, held] of [
    ["the workspace", "**/api/connections/managed"],
    ["Monaco", "**/monaco/vs/loader.js"],
  ]) {
    test(`undo after a reload keeps the restored text when ${last} loads last`, async ({ page }) => {
      await typeInEditor(page, TYPED);
      await expect.poll(async () => Object.values(await storedTabs(page)).join()).toContain(TYPED);
      await page.route(held, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        await route.continue();
      });
      await page.reload();
      await editorMounted(page);
      await expect.poll(() => editorValue(page)).toBe(TYPED);

      await undo(page);
      expect(await editorValue(page)).toBe(TYPED);
    });
  }
});

test.describe("undo across a change of connection", () => {
  test("undo and redo never show the text of the other connection, and none is stored or run there", async ({
    page,
  }) => {
    await signInAsAdministrator(page);
    await typeInEditor(page, TYPED);
    await expect.poll(async () => (await storedTabs(page))[FIRST.storedAs]).toContain(TYPED);

    await openConnection(page, SECOND);
    await expect.poll(() => editorValue(page)).toBe("");
    await undo(page);
    expect(await editorValue(page)).toBe("");
    await redo(page);
    expect(await editorValue(page)).toBe("");

    const sent = sentQueries(page);
    await typeInEditor(page, "SELECT 2");
    await pressInEditor(page, "ControlOrMeta+Enter");
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    expect(sent.join()).not.toContain(TYPED);
    await expect.poll(async () => (await storedTabs(page))[SECOND.storedAs]).toContain("SELECT 2");
    expect((await storedTabs(page))[SECOND.storedAs]).not.toContain(TYPED);

    await openConnection(page, FIRST);
    await expect.poll(() => editorValue(page)).toBe(TYPED);
    await undo(page);
    expect(await editorValue(page)).toBe(TYPED);
  });

  test("Format is one undoable step and keeps the view where it was", async ({ page }) => {
    const scrollTop = () =>
      page.evaluate(() => (window as unknown as MonacoWindow).monaco!.editor.getEditors()[0].getScrollTop());
    await signInAsAdministrator(page);
    await openConnection(page, SECOND);
    await loadSavedQuery(page, LONG_REPORT_TO_FORMAT);
    await pressInEditor(page, "ControlOrMeta+End");
    await expect.poll(scrollTop).toBeGreaterThan(500);
    for (let press = 0; press < 2; press++) await page.keyboard.press("PageUp");
    await page.waitForTimeout(500);
    const before = await scrollTop();
    expect(before).toBeGreaterThan(500);

    await page.getByRole("button", { name: "Format", exact: true }).click();
    await expect.poll(() => editorValue(page)).toContain("\n  third_1,\n");
    await page.waitForTimeout(500);
    expect(await scrollTop()).toBe(before);

    await undo(page);
    expect(await editorValue(page)).toBe(LONG_REPORT_TO_FORMAT.query);
  });

  test("undo does not show a text that was cleared on the other connection", async ({ page }) => {
    await signInAsAdministrator(page);
    await typeInEditor(page, TYPED);
    await page.getByRole("button", { name: "Clear", exact: true }).click();
    await expect.poll(() => editorValue(page)).toBe("");

    await openConnection(page, SECOND);
    await undo(page);
    expect(await editorValue(page)).toBe("");
  });

  for (const { platform, report } of CHANGED_ENDINGS) {
    test(`a query loaded on one connection is gone from the empty tab of the other (${platform})`, async ({
      browser,
    }) => {
      const page = await pageOn(browser, platform);
      await signInAsAdministrator(page);
      await loadSavedQuery(page, report);

      await openConnection(page, SECOND);
      await expect.poll(() => editorValue(page)).toBe("");
      const sent = sentQueries(page);
      await pressInEditor(page, "ControlOrMeta+Enter");
      await typeInEditor(page, "SELECT 2");
      await pressInEditor(page, "ControlOrMeta+Enter");
      await expect.poll(() => sent.length).toBeGreaterThan(0);
      expect(sent.join()).not.toContain("_report");
      await page.context().close();
    });

    test(`a saved query that was undone can be loaded again (${platform})`, async ({ browser }) => {
      const page = await pageOn(browser, platform);
      await signInAsAdministrator(page);
      await loadSavedQuery(page, report);
      await undo(page);
      expect(await editorValue(page)).toBe("");
      await loadSavedQuery(page, report);
      await page.context().close();
    });
  }
});
