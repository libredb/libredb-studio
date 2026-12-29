/**
 * The tabs are stored half a second after their last change, and a person can be gone by then: to another connection,
 * or by closing or loading the page again. What was typed last is there all the same on return, and a deleted
 * connection leaves none of it behind.
 *
 * Runs under playwright.config.ts's "chromium" project, whose server keeps its storage in the browser, so the two
 * connections written to `localStorage` are what the sidebar lists. No database answers them, and none is needed.
 */
import { expect, test, type Page } from "@playwright/test";

const [FIRST, SECOND] = ["First store", "Second store"].map((name, index) => ({
  id: `last-change-${index + 1}`,
  name,
  type: "postgres",
  host: "127.0.0.1",
  port: 9,
  user: "nobody",
  password: "none",
  database: "none",
  createdAt: "2026-12-29T01:00:00.000Z",
}));
const TYPED = "SELECT 'typed last'";

type MonacoWindow = {
  monaco?: { editor: { getEditors(): { getValue(): string; setValue(text: string): void }[] } };
};

const editorValue = (page: Page) =>
  page.evaluate(() => (window as unknown as MonacoWindow).monaco?.editor.getEditors()[0]?.getValue());

const storedTabs = (page: Page, id: string) =>
  page.evaluate((key) => localStorage.getItem(key), `libredb_workspace_tabs_v1:${id}`);

const row = (page: Page, name: string) =>
  page.getByRole("button").filter({ has: page.getByTitle(name, { exact: true }) });

async function openConnection(page: Page, name: string): Promise<void> {
  await row(page, name).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

async function type(page: Page, text: string): Promise<void> {
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.insertText(text);
}

test.describe("the last change of the tabs", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.evaluate(
      (records) => localStorage.setItem("libredb_connections", JSON.stringify(records)),
      [FIRST, SECOND],
    );
    await page.locator('input[type="email"]').fill("user@libredb.org");
    await page.locator('input[type="password"]').fill("test-user");
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("/");
    await expect(page.locator(".monaco-editor").first()).toBeVisible({ timeout: 15_000 });
    await openConnection(page, FIRST.name);
    await expect.poll(() => storedTabs(page, FIRST.id)).not.toBeNull();
  });

  test("is there when its connection is left at once and opened again", async ({ page }) => {
    await type(page, TYPED);
    await openConnection(page, SECOND.name);
    await expect.poll(() => editorValue(page)).toBe("");
    await openConnection(page, FIRST.name);
    await expect.poll(() => editorValue(page)).toBe(TYPED);
  });

  test("is there when the page is loaded again at once", async ({ page }) => {
    await type(page, TYPED);
    await page.reload();
    await expect.poll(() => editorValue(page), { timeout: 15_000 }).toBe(TYPED);
  });

  test("goes with its connection when that is deleted", async ({ page }) => {
    await row(page, FIRST.name).hover();
    await row(page, FIRST.name).getByRole("button", { name: "Delete connection" }).click();
    const confirm = page.getByRole("alertdialog").getByRole("button", { name: "Delete" });
    await expect(confirm).toBeVisible();
    // Under the open dialog, so that the deletion comes before the tabs are stored.
    await page.evaluate(
      (text) => (window as unknown as MonacoWindow).monaco!.editor.getEditors()[0].setValue(text),
      TYPED,
    );
    await confirm.click();
    await expect(page.getByRole("heading", { level: 1, name: SECOND.name })).toBeVisible();
    await expect.poll(() => storedTabs(page, SECOND.id)).not.toBeNull();
    expect(await storedTabs(page, FIRST.id)).toBeNull();
  });
});
