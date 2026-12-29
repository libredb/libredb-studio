/**
 * Typing in a results grid column filter changes the text where the caret is.
 *
 * Each keystroke used to replace the filter's input, whose caret then sat at the end of the value and whose IME
 * composition stayed behind as typed text (#3700), as the cell editor's did before #3698.
 * The rows come from a SELECT of literals on the zero-config "Sample (Employees)" connection, so no table is made.
 * Login and sample conventions match grid-edit-console.spec.ts.
 */
import { expect, test, type Page } from "@playwright/test";

const SAMPLE_APPEAR_TIMEOUT = 45_000;
const STATEMENT = "SELECT 1 AS id, 'abcdef' AS label UNION ALL SELECT 2, 'abXcdef' UNION ALL SELECT 3, 'zzz'";

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("admin@libredb.org");
  await page.locator('input[type="password"]').fill("test-admin");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("**/admin/overview");
  await page.goto("/");
  await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 15_000 });
}

async function runQuery(page: Page, sql: string): Promise<void> {
  await expect(page.locator(".monaco-editor").first()).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(
    () =>
      ((window as unknown as { monaco?: { editor: { getEditors(): unknown[] } } }).monaco?.editor.getEditors().length ??
        0) > 0,
  );
  await page.evaluate((query) => {
    const monaco = (window as unknown as { monaco?: { editor: { getEditors(): { setValue(v: string): void }[] } } })
      .monaco;
    if (!monaco) throw new Error("monaco global not found");
    monaco.editor.getEditors()[0].setValue(query);
  }, sql);
  await page.getByRole("button", { name: "RUN", exact: true }).click();
}

test.describe("Results grid column filter", () => {
  test.describe.configure({ timeout: 120_000 });

  test("typing in a column filter inserts at the caret and leaves no composing text behind (#3700)", async ({
    page,
  }) => {
    await loginAsAdmin(page);
    const sample = page.locator("text=Sample (Employees)").first();
    await expect(sample).toBeVisible({ timeout: SAMPLE_APPEAR_TIMEOUT });
    await sample.click();
    await runQuery(page, STATEMENT);
    await expect(page.getByText("abXcdef", { exact: true }).filter({ visible: true }).first()).toBeVisible({
      timeout: 20_000,
    });

    // The header's name carries the field as its title, so this is the `label` column's header and no other.
    const header = page.getByRole("columnheader").filter({ has: page.getByTitle("label", { exact: true }) });
    await header.getByTitle("Filter column").click();
    const filter = page.getByPlaceholder("Filter label...");
    await expect(filter).toBeFocused();
    await page.keyboard.type("ab");
    await expect(filter).toHaveValue("ab");

    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("XY");
    await expect(filter).toHaveValue("aXYb");

    // A composition through CDP's emulation of an input method: "k", then "ka", committed as one kana.
    // This suite runs Chromium only, which is what a CDP session needs.
    await page.keyboard.press("End");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "k", selectionStart: 1, selectionEnd: 1 });
    await cdp.send("Input.imeSetComposition", { text: "ka", selectionStart: 2, selectionEnd: 2 });
    await cdp.send("Input.insertText", { text: "\u304b" });
    await expect(filter).toHaveValue("aXYb\u304b");
    await expect(filter).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(filter).toBeHidden();
  });
});
