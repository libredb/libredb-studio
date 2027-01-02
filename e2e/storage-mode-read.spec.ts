/**
 * What a page does while a read of the account's server storage fails: a connection added after a storage mode request
 * failed is still listed after a reload (#3780), and a browser that has not read the account's rows never replaces them
 * (#3802). Also what it does with a connection this server cannot store. Runs only under chromium-passkey, whose server keeps the workspace in store mode (STORAGE_PROVIDER=sqlite);
 * see playwright.config.ts.
 *
 * For the first case: the page reads GET /api/storage/config before it shows anything. The editor used to read it a
 * second time, with the account's owner header, and took a failure of that second read for local mode: nothing was
 * pushed, and the next load's pull replaced the browser copy. Its route fails the first request that names the owner,
 * as that second read did.
 */
import { expect, test, type APIRequestContext, type Page, type PlaywrightWorkerArgs } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";

const PASSWORD = "storage-mode-e2e-password";
const ADDED = "Added while unread";
/** What the account already holds on the server when a fresh browser signs in. */
const ON_SERVER = {
  id: "on-the-server",
  name: "Saved on the server",
  type: "postgres",
  host: "127.0.0.1",
  port: 1,
  user: "studio",
  database: "studio",
  createdAt: "2026-12-01T00:00:00.000Z",
};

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

/** Adds a connection through the dialog. No database is reached: its probe answers as a reachable server does. */
async function addConnection(page: Page, name: string): Promise<void> {
  await page.route("**/api/db/test-connection", (route) => route.fulfill({ json: { success: true, latency: 1 } }));
  await openConnectionDialog(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await dialog.getByRole("button", { name: "PostgreSQL", exact: true }).click();
  await dialog.locator("#name").fill(name);
  await dialog.locator("#host").fill("127.0.0.1");
  await dialog.locator("#port").fill("1");
  await dialog.locator("#user").fill("studio");
  await dialog.locator("#password").fill("studio");
  await dialog.locator("#database").fill("studio");
  await dialog.getByRole("button", { name: "Establish Connection" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
}

/** Deletes a connection through its row in the sidebar. */
async function deleteConnection(page: Page, name: string): Promise<void> {
  const row = page.getByRole("button").filter({ has: page.getByTitle(name, { exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: "Delete connection" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
}

/** A new account that already holds `ON_SERVER`, and an API context signed in as it. */
async function accountWithConnection(
  playwright: PlaywrightWorkerArgs["playwright"],
  origin: string,
): Promise<{ email: string; api: APIRequestContext }> {
  const admin = await adminApi(playwright, origin);
  const email = await createUser(admin);
  await admin.dispose();
  const api = await playwright.request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
  expect((await api.post("/api/auth/login", { data: { email, password: PASSWORD } })).status()).toBe(200);
  const stored = await api.put("/api/storage/connections", { data: { data: [ON_SERVER] } });
  expect(stored.status()).toBe(200);
  return { email, api };
}

async function storedNames(api: APIRequestContext): Promise<string[]> {
  const rows = (await (await api.get("/api/storage")).json()) as { connections: { name: string }[] };
  return rows.connections.map(({ name }) => name);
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

  const isStorageConfig = (url: URL) => url.pathname === "/api/storage/config";
  const namedOwner: boolean[] = [];
  let failed = 0;
  await page.route(isStorageConfig, (route) => {
    const named = route.request().headers()["x-libredb-workspace-owner"] !== undefined;
    namedOwner.push(named);
    return named && failed++ === 0 ? route.abort("connectionreset") : route.continue();
  });

  await page.goto("/");
  // The reload waits for the push: a push that has not left is recorded nowhere outside a hold.
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/storage/connections" && response.request().method() === "PUT",
    { timeout: 60_000 },
  );
  await addConnection(page, ADDED);
  expect((await saved).status()).toBe(200);
  expect(namedOwner).toEqual([false]);

  await page.unroute(isStorageConfig);
  await page.reload();
  await expect(page.getByText(ADDED).first()).toBeVisible({ timeout: 15_000 });
});

test("a first pull that fails is stated, and what is added meanwhile joins the account's saved work", async ({
  page,
  playwright,
  baseURL,
}) => {
  const { email, api } = await accountWithConnection(playwright, originOf(baseURL));
  const isPull = (url: URL) => url.pathname === "/api/storage";
  await page.route(isPull, (route) => route.fulfill({ status: 503, json: { error: "down" } }));
  await signInWithPassword(page, email);

  const notice = page.getByTestId("storage-owner-hold");
  await expect(notice).toContainText("Your saved work could not be read yet.", { timeout: 15_000 });
  await addConnection(page, ADDED);
  // Longer than the push's debounce, so a push the page armed would have been sent.
  await page.waitForTimeout(1_000);
  expect(await storedNames(api)).toEqual([ON_SERVER.name]);

  await page.unroute(isPull);
  await expect(notice).toContainText("Your saved work is ready.", { timeout: 45_000 });
  await notice.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByText(ON_SERVER.name).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(ADDED).first()).toBeVisible();
  await expect.poll(() => storedNames(api)).toEqual([ON_SERVER.name, ADDED]);
  await api.dispose();
});

test("a fresh browser shows no workspace while the storage mode cannot be read", async ({
  page,
  playwright,
  baseURL,
}) => {
  const { email, api } = await accountWithConnection(playwright, originOf(baseURL));
  const isStorageConfig = (url: URL) => url.pathname === "/api/storage/config";
  await page.route(isStorageConfig, (route) => route.abort("connectionreset"));
  await signInWithPassword(page, email);
  await expect(page.getByRole("alert").filter({ hasText: "workspace is not shown" })).toBeVisible({ timeout: 15_000 });

  await page.unroute(isStorageConfig);
  await expect(page.getByText(ON_SERVER.name).first()).toBeVisible({ timeout: 45_000 });
  expect(await storedNames(api)).toEqual([ON_SERVER.name]);
  await api.dispose();
});

test("a connection this server cannot store is named and stays in the browser, and the others are saved", async ({
  page,
  playwright,
  baseURL,
}) => {
  const { email, api } = await accountWithConnection(playwright, originOf(baseURL));
  const unserved = {
    id: "unserved",
    name: "Kept in this browser",
    type: "acme-missing",
    region: "eu-1",
    password: "unserved-e2e-password",
    createdAt: "2026-12-01T00:00:00.000Z",
  };
  const local = { ...ON_SERVER, id: "local", name: "Saved from this browser" };
  const elsewhere = { ...ON_SERVER, id: "elsewhere", name: "Saved by another computer" };
  const row = page.getByTestId("storage-refused-connections");

  // Connections of local mode, which the account's first load on this browser sends.
  await page.goto("/login");
  await page.evaluate((list) => localStorage.setItem("libredb_connections", JSON.stringify(list)), [local, unserved]);
  await signInWithPassword(page, email);

  await expect(row).toContainText(
    '"Kept in this browser" was not stored on the server: this server does not serve its engine acme-missing.',
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("storage-sync-error")).toHaveCount(0);
  expect(await storedNames(api)).toEqual([ON_SERVER.name, local.name]);

  const stored = ((await (await api.get("/api/storage")).json()) as { connections: unknown[] }).connections;
  expect((await api.put("/api/storage/connections", { data: { data: [...stored, elsewhere] } })).status()).toBe(200);
  await page.reload();
  for (const name of [ON_SERVER.name, local.name, elsewhere.name, unserved.name]) {
    // oxlint-disable-next-line no-await-in-loop -- one check at a time on one page.
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  }
  await expect(row).toContainText(unserved.name);
  expect(await storedNames(api)).toEqual([ON_SERVER.name, local.name, elsewhere.name]);

  await deleteConnection(page, unserved.name);
  await expect(row).toHaveCount(0, { timeout: 15_000 });
  expect(await storedNames(api)).toEqual([ON_SERVER.name, local.name, elsewhere.name]);
  await api.dispose();
});
