/**
 * A connection added after a storage mode request failed is still listed after a reload (#3780). Runs only under
 * chromium-passkey, whose server keeps the workspace in store mode (STORAGE_PROVIDER=sqlite); see playwright.config.ts.
 *
 * The page reads GET /api/storage/config before it shows anything. The editor used to read it a second time, with the
 * account's owner header, and took a failure of that second read for local mode: nothing was pushed, and the next
 * load's pull replaced the browser copy. The route below fails the first request that names the owner, as that second
 * read did.
 */
import { expect, test, type APIRequestContext, type Page, type PlaywrightWorkerArgs } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";

const PASSWORD = "storage-mode-e2e-password";
const ADDED = "Added while unread";

test.describe.configure({ timeout: 120_000 });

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

async function createUser(api: APIRequestContext): Promise<string> {
  const email = `storage-mode-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const created = await api.post("/api/admin/accounts", { data: { email, password: PASSWORD, role: "user" } });
  expect(created.status()).toBe(201);
  return email;
}

async function signInWithPassword(page: Page, email: string): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/$/);
}

test("a connection added after a storage mode request failed is still listed after a reload", async ({
  page,
  playwright,
  baseURL,
}) => {
  const api = await adminApi(playwright, originOf(baseURL));
  const email = await createUser(api);
  await api.dispose();
  await signInWithPassword(page, email);

  // No database is reached: the dialog's probe answers as a reachable server does.
  await page.route("**/api/db/test-connection", (route) => route.fulfill({ json: { success: true, latency: 1 } }));
  const isStorageConfig = (url: URL) => url.pathname === "/api/storage/config";
  const namedOwner: boolean[] = [];
  let failed = 0;
  await page.route(isStorageConfig, (route) => {
    const named = route.request().headers()["x-libredb-workspace-owner"] !== undefined;
    namedOwner.push(named);
    return named && failed++ === 0 ? route.abort("connectionreset") : route.continue();
  });

  await page.goto("/");
  await openConnectionDialog(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole("button", { name: "PostgreSQL", exact: true }).click();
  await dialog.locator("#name").fill(ADDED);
  await dialog.locator("#host").fill("127.0.0.1");
  await dialog.locator("#port").fill("1");
  await dialog.locator("#user").fill("studio");
  await dialog.locator("#password").fill("studio");
  await dialog.locator("#database").fill("studio");
  // The reload waits for the push: a push that has not left is recorded nowhere outside a hold.
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/storage/connections" && response.request().method() === "PUT",
    { timeout: 15_000 },
  );
  await dialog.getByRole("button", { name: "Establish Connection" }).click();
  expect((await saved).status()).toBe(200);
  expect(namedOwner).toEqual([false]);

  await page.unroute(isStorageConfig);
  await page.reload();
  await expect(page.getByText(ADDED).first()).toBeVisible({ timeout: 15_000 });
});
