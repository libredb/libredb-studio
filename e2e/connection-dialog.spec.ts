import { expect, type Page, test } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";

/**
 * The address and the login of a connection are on screen without a scroll: once an engine is searched for and chosen,
 * on a wide window's dialog and a phone's drawer, and when a saved connection is opened for editing.
 *
 * What fits is a matter of real heights, which the component tests' DOM has none of, so this runs in a browser. No
 * database is needed: nothing here tests or opens a connection.
 */
const CONNECTIONS_KEY = "libredb_connections";

const SAVED = {
  id: "connection-dialog-saved",
  name: "Saved PostgreSQL",
  type: "postgres",
  host: "db.example",
  port: 5432,
  user: "reader",
  database: "app",
  createdAt: "2026-12-27T10:00:00.000Z",
};

/** The address and the login, whole and on screen. */
async function expectAddressAndLoginOnScreen(page: Page): Promise<void> {
  for (const id of ["host", "password"]) {
    // oxlint-disable-next-line no-await-in-loop -- one box at a time, so a failure names its box.
    await expect(page.locator(`#${id}`)).toBeInViewport({ ratio: 1 });
  }
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("user@libredb.org");
  await page.locator('input[type="password"]').fill("test-user");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/");
  await expect(page.getByRole("tab", { name: "Query 1" })).toBeVisible({ timeout: 15_000 });
}

test.describe("The connection dialog's address fields", () => {
  for (const viewport of [
    { width: 1440, height: 900, shell: "dialog-content" },
    { width: 390, height: 844, shell: "drawer-content" },
  ]) {
    test(`the Host and Password boxes are on screen once an engine is searched for and chosen, at ${viewport.width} px`, async ({
      page,
    }) => {
      await signIn(page);
      await openConnectionDialog(page);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      // A narrow window draws the form again in a drawer, which starts with an empty search: type only once it is there.
      await expect(page.locator(`[data-slot="${viewport.shell}"]`)).toBeVisible();

      await page.getByRole("searchbox", { name: "Search engines" }).fill("postgre sql");
      // The list is what the search found, and not the whole list, which holds PostgreSQL's card as well.
      await expect(page.getByRole("button", { name: "MySQL", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "PostgreSQL", exact: true }).click();

      await expectAddressAndLoginOnScreen(page);
      await expect(page.getByRole("button", { name: "Change engine" })).toBeFocused();
    });
  }

  test("an existing connection opens for editing with its address and password on screen", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page);
    await page.evaluate(
      ({ key, record }) => {
        const stored = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[];
        localStorage.setItem(key, JSON.stringify([...stored, record]));
      },
      { key: CONNECTIONS_KEY, record: SAVED },
    );
    await page.reload();

    const row = page.getByRole("button").filter({ has: page.getByTitle(SAVED.name, { exact: true }) });
    await row.hover();
    await row.getByRole("button", { name: "Edit connection" }).click();

    await expect(page.locator("#host")).toHaveValue(SAVED.host);
    await expectAddressAndLoginOnScreen(page);
  });
});
