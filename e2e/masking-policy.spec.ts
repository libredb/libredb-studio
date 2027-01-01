/**
 * End-to-end reproduction of #2573: deployment-wide display masking policy in server storage mode.
 *
 * Runs under `chromium-passkey` (STORAGE_PROVIDER=sqlite). Two separate browser contexts sign in
 * as an admin and a non-admin user:
 *   1. Non-admin sees `email` masked under the default policy and gets 403 on PUT /api/masking-policy.
 *   2. Admin opens /admin/security, switches "Enable Data Masking Globally" off, and clicks Save Config.
 *   3. Non-admin runs a query in their separate browser context without reloading or toggling anything
 *      and sees `jane@example.com` in clear.
 *   4. Admin turns masking back on, adds a custom pattern for `custom_code`, and saves; non-admin's
 *      next query masks both `email` and `custom_code`.
 */
import { expect, test, type APIRequestContext, type Page, type PlaywrightWorkerArgs } from "@playwright/test";
import { DEFAULT_MASKING_CONFIG } from "@/lib/data-masking";

const USER_PASSWORD = "masking-policy-e2e-password";
const CONNECTION = {
  id: "masking-e2e-pg",
  name: "Masking E2E PG",
  type: "postgres",
  host: "127.0.0.1",
  port: 5432,
  user: "studio",
  database: "studio",
  createdAt: "2026-12-01T00:00:00.000Z",
};

test.describe.configure({ mode: "serial", timeout: 120_000 });

function originOf(baseURL: string | undefined): string {
  if (!baseURL) throw new Error("the chromium-passkey project sets baseURL");
  return new URL(baseURL).origin;
}

async function adminApi(playwright: PlaywrightWorkerArgs["playwright"], origin: string): Promise<APIRequestContext> {
  const api = await playwright.request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
  const signedIn = await api.post("/api/auth/login", { data: { email: "admin@libredb.org", password: "test-admin" } });
  expect(signedIn.status()).toBe(200);
  return api;
}

async function signIn(page: Page, email: string, password: string, expectedUrl: RegExp): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(expectedUrl, { timeout: 20_000 });
}

test("admin masking policy changes apply to a non-admin user in a separate browser context", async ({
  browser,
  playwright,
  baseURL,
}) => {
  const origin = originOf(baseURL);
  const api = await adminApi(playwright, origin);
  const userEmail = `masking-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const created = await api.post("/api/admin/accounts", {
    data: { email: userEmail, password: USER_PASSWORD, role: "user" },
  });
  expect(created.status()).toBe(201);

  // Seed one connection for the non-admin user so they can run a query immediately.
  const userApi = await playwright.request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
  expect(
    (await userApi.post("/api/auth/login", { data: { email: userEmail, password: USER_PASSWORD } })).status(),
  ).toBe(200);
  expect((await userApi.put("/api/storage/connections", { data: { data: [CONNECTION] } })).status()).toBe(200);

  // Non-admin attempting to write the deployment masking policy gets 403.
  const forbidden = await userApi.put("/api/masking-policy", {
    data: { policy: { ...DEFAULT_MASKING_CONFIG, enabled: false } },
  });
  expect(forbidden.status()).toBe(403);
  await userApi.dispose();

  const adminContext = await browser.newContext({ baseURL: origin });
  const userContext = await browser.newContext({ baseURL: origin });
  try {
    const adminPage = await adminContext.newPage();
    const userPage = await userContext.newPage();

    // Stub the user's DB endpoints so the test verifies the full masking policy pipeline
    // without requiring a live Postgres container.
    await userPage.route("**/api/db/health", (route) =>
      route.fulfill({ json: { status: "healthy", latency: 1, version: "PostgreSQL 16" } }),
    );
    await userPage.route("**/api/db/objects/**", (route) => route.fulfill({ json: { objects: [], containers: [] } }));
    await userPage.route("**/api/db/query", (route) =>
      route.fulfill({
        json: {
          rows: [{ email: "jane@example.com", custom_code: "secret-42" }],
          fields: ["email", "custom_code"],
          rowCount: 1,
          executionTime: 2,
        },
      }),
    );

    await signIn(adminPage, "admin@libredb.org", "test-admin", /\/admin\//);
    await signIn(userPage, userEmail, USER_PASSWORD, /\/$/);

    // 1. User selects the seeded connection and runs a query under default policy:
    //    email is masked, custom_code is clear.
    await expect(userPage.locator(".monaco-editor").first()).toBeVisible({ timeout: 20_000 });
    const connItem = userPage.getByText(CONNECTION.name).first();
    await expect(connItem).toBeVisible({ timeout: 20_000 });
    await connItem.click();
    await userPage.waitForFunction(
      () =>
        ((window as unknown as { monaco?: { editor: { getEditors(): unknown[] } } }).monaco?.editor.getEditors()
          .length ?? 0) > 0,
    );
    await userPage.evaluate(() => {
      const monaco = (window as unknown as { monaco?: { editor: { getEditors(): { setValue(v: string): void }[] } } })
        .monaco;
      monaco?.editor.getEditors()[0]?.setValue("SELECT email, custom_code FROM users");
    });
    await userPage.getByRole("button", { name: "RUN", exact: true }).click();
    await expect(userPage.getByText("secret-42").first()).toBeVisible({ timeout: 15_000 });
    await expect(userPage.getByText("jane@example.com")).toHaveCount(0);

    // 2. Admin disables masking globally and clicks Save Config.
    await adminPage.goto("/admin/security");
    const globalSwitch = adminPage.getByLabel("Enable Data Masking Globally");
    await expect(globalSwitch).toBeVisible({ timeout: 15_000 });
    await globalSwitch.click();
    await expect(adminPage.getByText(/Unsaved changes/)).toBeVisible();
    await adminPage.getByRole("button", { name: "Save Config" }).click();
    await expect(adminPage.getByText(/Unsaved changes/)).toHaveCount(0, { timeout: 10_000 });

    // 3. User runs query again without reloading: sees jane@example.com in clear.
    await userPage.getByRole("button", { name: "RUN", exact: true }).click();
    await expect(userPage.getByText("jane@example.com").first()).toBeVisible({ timeout: 15_000 });
    await expect(userPage.getByText("secret-42").first()).toBeVisible();

    // 4. Admin re-enables masking, adds a custom pattern for custom_code, and saves.
    await globalSwitch.click();
    await adminPage.getByRole("button", { name: "Add Pattern" }).click();
    await adminPage.getByLabel("Name").fill("Custom Code");
    await adminPage.getByLabel("Column Patterns (one per line)").fill("custom_code");
    await adminPage.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await adminPage.getByRole("button", { name: "Save Config" }).click();
    await expect(adminPage.getByText(/Unsaved changes/)).toHaveCount(0, { timeout: 10_000 });

    // 5. User runs query again: both email and custom_code are masked.
    await userPage.getByRole("button", { name: "RUN", exact: true }).click();
    await expect(userPage.getByText("jane@example.com")).toHaveCount(0, { timeout: 15_000 });
    await expect(userPage.getByText("secret-42")).toHaveCount(0, { timeout: 15_000 });
  } finally {
    // Always restore default policy so subsequent specs on the shared SQLite server see defaults.
    await api.put("/api/masking-policy", { data: { policy: DEFAULT_MASKING_CONFIG } });
    await adminContext.close();
    await userContext.close();
    await api.dispose();
  }
});
