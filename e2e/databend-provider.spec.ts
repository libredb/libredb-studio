import { expect, type Page, test } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";

/**
 * What a user sees in the connection dialog when choosing Databend (design 6.1 to 6.3).
 *
 * What a new type-id needs in order to be SELECTABLE lives outside the provider, as declarations (`DatabaseUIConfig`,
 * `selectableTypes`, the paste handler), which is why this runs in a browser. No assertion here reaches a Databend
 * server: the paste is parsed in the browser, and the form's field checks refuse before Test Connection sends
 * anything, which each refusal test proves by counting the requests to the test route, so no Databend is needed. It
 * runs on the second server all the same (the chromium-databend project of playwright.config.ts): each test signs in
 * and opens the dialog, which spends the shared account's query budget, and on the shared server three specs after it
 * met that budget's refusal. Every label and sentence it expects is the package manifest's
 * (packages/provider-databend/libredb-provider.json), written here as the etcd and S3 specs write theirs.
 */
/** The package manifest's display name, its default port, the Warehouse label and the Warehouse hint. */
const LABEL = "Databend";
const DEFAULT_PORT = "8000";
const WAREHOUSE_LABEL = "Warehouse";
const WAREHOUSE_HINT =
  "Databend Cloud: the warehouse= value of the DSN from Connect. A suspended warehouse resumes on the first statement, opening the connection included, because it reads the object tree, and is billed while it runs; with Warehouse set, Studio sends no background health checks. Self-hosted: leave empty unless your cluster routes requests by warehouse.";
/** The package manifest's field rules: the User required sentence and the Warehouse format sentence. */
const USER_REQUIRED =
  "User is required: Databend signs in every request as a SQL user, root on a fresh self-hosted node. Nothing was sent.";
const WAREHOUSE_FORMAT =
  "Warehouse must be 1 to 63 letters, digits, hyphens or underscores, as the warehouse is named in Databend Cloud. Nothing was sent.";
const DSN = "databend://cloudapp@tenant.gw.example.com:443/studio_demo?warehouse=wh-small";

async function openDialog(page: Page) {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("user@libredb.org");
  await page.locator('input[type="password"]').fill("test-user");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/");
  await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 10000 });

  await openConnectionDialog(page);
  const dialog = page.locator('[role="dialog"]');
  await expect(dialog).toBeVisible({ timeout: 5000 });
  return dialog;
}

async function paste(page: Page, text: string) {
  const dialog = page.locator('[role="dialog"]');
  await dialog.getByRole("button", { name: "Paste URL" }).click();
  await dialog.getByPlaceholder(/databend:\/\//).fill(text);
  await dialog.getByRole("button", { name: "Parse", exact: true }).click();
}

/** Counts the requests Test Connection would send, so a refusal can be shown to send none. */
function countTestRequests(page: Page): () => number {
  let count = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/db/test-connection")) count += 1;
  });
  return () => count;
}

test.describe("Databend in the connection dialog", () => {
  test("is offered as its own driver and prefills port 8000", async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.getByRole("button", { name: LABEL, exact: true }).click();
    await expect(dialog.locator("#port")).toHaveValue(DEFAULT_PORT);
    await expect(dialog.getByText("Connection String", { exact: true })).toHaveCount(0);
  });

  test("draws Host, Port, User, Password, Database and Warehouse, and the SSL / TLS panel", async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.getByRole("button", { name: LABEL, exact: true }).click();
    for (const id of ["host", "port", "user", "password", "database", "warehouse"]) {
      // oxlint-disable-next-line no-await-in-loop -- one locator at a time, so a failure names its box.
      await expect(dialog.locator(`#${id}`)).toBeVisible();
    }
    await expect(dialog.locator('label[for="warehouse"]')).toHaveText(WAREHOUSE_LABEL);
    await expect(dialog.getByTestId("warehouse-hint")).toHaveText(WAREHOUSE_HINT);
    await expect(dialog.getByText("SSL / TLS", { exact: true })).toBeVisible();
  });

  test("a databend:// paste fills Host, Port, SSL, User and Database, and leaves Warehouse empty", async ({ page }) => {
    const dialog = await openDialog(page);
    await paste(page, DSN);
    await expect(dialog.getByTestId("connection-test-result")).toHaveAttribute("data-tone", "success");
    await expect(dialog.locator("#host")).toHaveValue("tenant.gw.example.com");
    await expect(dialog.locator("#port")).toHaveValue("443");
    await expect(dialog.locator("#user")).toHaveValue("cloudapp");
    await expect(dialog.locator("#database")).toHaveValue("studio_demo");
    // Studio's URL form reads no query parameter of a Databend DSN, so warehouse= is not applied (gap
    // databend/pasteDsnParameters, closing at m18a-parity-sweep).
    await expect(dialog.locator("#warehouse")).toHaveValue("");
    // The databend:// scheme is TLS, verified as BendSQL verifies it; the panel's badge names the mode in force.
    await expect(dialog.getByRole("button", { name: /SSL \/ TLS/ })).toContainText("VERIFY-SYSTEM");
  });

  test("an empty User is refused naming the field, before anything is sent", async ({ page }) => {
    const sent = countTestRequests(page);
    const dialog = await openDialog(page);
    await dialog.getByRole("button", { name: LABEL, exact: true }).click();
    await dialog.locator("#host").fill("databend.internal");
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();
    const result = dialog.getByTestId("connection-test-result");
    await expect(result).toHaveText(USER_REQUIRED);
    await expect(result).toContainText("User");
    expect(sent()).toBe(0);
  });

  test("a valid form sends one Test Connection, so the refusal counts below are not vacuous", async ({ page }) => {
    const sent = countTestRequests(page);
    // Answered in the browser, so no server is reached; the counter still sees the request.
    await page.route("**/api/db/test-connection", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true }) }),
    );
    const dialog = await openDialog(page);
    await dialog.getByRole("button", { name: LABEL, exact: true }).click();
    await dialog.locator("#host").fill("databend.internal");
    await dialog.locator("#user").fill("root");
    await dialog.locator("#warehouse").fill("wh-prod");
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();
    await expect.poll(sent).toBe(1);
    await expect(dialog.getByTestId("connection-test-result")).not.toContainText("Warehouse");
  });

  test("a Warehouse outside the naming rule is refused naming the field, before anything is sent", async ({ page }) => {
    const sent = countTestRequests(page);
    const dialog = await openDialog(page);
    await dialog.getByRole("button", { name: LABEL, exact: true }).click();
    await dialog.locator("#host").fill("databend.internal");
    await dialog.locator("#user").fill("root");
    await dialog.locator("#warehouse").fill("wh.prod");
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();
    const result = dialog.getByTestId("connection-test-result");
    await expect(result).toHaveText(WAREHOUSE_FORMAT);
    await expect(result).toContainText("Warehouse");
    await expect(result).not.toContainText("wh.prod");
    expect(sent()).toBe(0);
  });
});
