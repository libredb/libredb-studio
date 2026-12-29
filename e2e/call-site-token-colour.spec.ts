/**
 * A call site that names a neutral token on a primitive, such as `bg-fill` on the Save Query name input, paints that
 * token in both themes: the shadcn input adds `dark:bg-input/30`, which outranks the call site's class in the dark
 * theme unless the call site gives it its `dark:` twin (#3760). Each theme runs with the OS in both colour schemes,
 * which the class-based variant (#3756) keeps out of the result.
 * happy-dom computes no CSS, so the colour is checked here, in a real browser.
 */
import { expect, test, type Page } from "@playwright/test";

const FILL = {
  dark: "rgba(255, 255, 255, 0.05)",
  light: "rgba(9, 9, 11, 0.05)",
} as const;

test.describe("Call-site token colour on a primitive", () => {
  test.describe.configure({ timeout: 120_000 });
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const theme of ["dark", "light"] as const) {
    for (const colorScheme of ["dark", "light"] as const) {
      test(`the Save Query name input uses the fill token in the ${theme} theme with the OS in ${colorScheme} mode`, async ({
        page,
      }) => {
        await page.emulateMedia({ colorScheme });
        await page.addInitScript((stored) => window.localStorage.setItem("libredb-theme", stored), theme);
        await loginAsAdmin(page);

        await typeQuery(page, "SELECT 1");
        await page.getByRole("button", { name: "Save", exact: true }).first().click();

        const dialog = page.getByRole("dialog");
        const name = dialog.locator("#name");
        await expect(name).toBeVisible();
        await expect.poll(() => name.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(FILL[theme]);
        // Close with Cancel: the spec saves nothing.
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(dialog).toBeHidden();
      });
    }
  }
});

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto("/login");
  // The login page renders more than one field of each type. A bare type
  // selector is a strict-mode violation, same as e2e/agent-models.spec.ts.
  await page.locator('input[type="email"]').first().fill("admin@libredb.org");
  await page.locator('input[type="password"]').first().fill("test-admin");
  await page.locator('button[type="submit"]').first().click();
  // /admin redirects to /admin/overview; wait for that landing, or the goto below races the redirect.
  await page.waitForURL("**/admin/overview");
  await page.goto("/");
  await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 15_000 });
}

async function typeQuery(page: Page, sql: string): Promise<void> {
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
}
