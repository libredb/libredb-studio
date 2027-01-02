import { expect, test } from "@playwright/test";

// The provider install screen in off mode (#3539): this server keeps no server store and sets no install switch, so the
// page Admin, Engines names why the screen is read-only, in the server's words, and renders no install control.
// Store mode, which needs the registry and a server store, is exercised end to end on a cluster instead.
test.describe("Provider install screen, off mode", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.locator('input[type="email"]').fill("admin@libredb.org");
    await page.locator('input[type="password"]').fill("test-admin");
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL("**/admin/**");
  });

  test("names why the screen is read-only and offers no install control", async ({ page }) => {
    await page.goto("/admin/providers");
    const content = page.getByTestId("admin-content-providers");
    await expect(content.getByRole("heading", { name: "Provider packages" })).toBeVisible({ timeout: 10000 });
    await expect(content.getByRole("heading", { name: "Provider set" })).toBeVisible();
    await expect(content.getByTestId("provider-install-unavailable")).toHaveText(
      "Installing providers needs a server store. Set STORAGE_PROVIDER to sqlite, libredb or postgres, then LIBREDB_PROVIDER_INSTALL=store with LIBREDB_PROVIDER_INSTALL_DIR, and restart Studio.",
    );
    await expect(content.getByRole("heading", { name: "Catalog" })).toHaveCount(0);
    const set = content.getByRole("region", { name: "Provider set" });
    await expect(set.getByRole("button")).toHaveCount(0);
  });
});
