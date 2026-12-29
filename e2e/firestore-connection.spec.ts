import { expect, type Page, test } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";

/**
 * The Firestore connection dialog in a browser: the driver is offered, its three fields carry spec 4.1's labels and
 * hint, and Test Connection refuses before any socket an empty credential, a credential type Studio does not take and
 * a project id the id rule refuses. It runs on the second server, which sets no FIRESTORE_EMULATOR_HOST, so these are
 * the refusals a Google connection meets. Each expected sentence is the provider package's, written as the user reads
 * it.
 */

/**
 * The refusal of a credential type Studio does not take, the provider package's `unsupportedType` sentence (its
 * src/google/credentials.ts).
 */
const EXTERNAL_ACCOUNT_REFUSAL =
  'Credentials of type "external_account" are not supported: paste a service-account key JSON, an authorized-user JSON or an access token';

/** The project id rule's refusal, the provider package's `projectIdRefusal` (its src/names.ts). */
const PROJECT_ID_REFUSAL =
  "Project ID must be 6 to 30 lowercase letters, digits or hyphens, starting with a letter and not ending with a hyphen, optionally after a legacy domain prefix such as example.com:";

const EXTERNAL_ACCOUNT = JSON.stringify({
  type: "external_account",
  audience: "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/q",
  subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
  token_url: "https://sts.googleapis.com/v1/token",
  credential_source: { url: "http://169.254.169.254/token" },
});

async function openFirestore(page: Page) {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("user@libredb.org");
  await page.locator('input[type="password"]').fill("test-user");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/");
  await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 10_000 });
  await openConnectionDialog(page);
  const dialog = page.locator('[role="dialog"]');
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.getByRole("button", { name: "Firestore", exact: true }).click();
  return dialog;
}

test.describe("Firestore in the connection dialog", () => {
  test("offers three fields with spec 4.1's labels and the IAM hint, and no host, port or connection string", async ({
    page,
  }) => {
    const dialog = await openFirestore(page);
    for (const id of ["#database", "#schema", "#password"]) {
      // oxlint-disable-next-line no-await-in-loop -- one field at a time, so a failure names its id.
      await expect(dialog.locator(id)).toBeVisible();
    }
    await expect(dialog.getByText("Project ID", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Database ID", { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Security Rules do not apply/)).toBeVisible();
    await expect(dialog.getByText(/roles\/datastore\.viewer/)).toBeVisible();
    await expect(dialog.locator("#host")).toHaveCount(0);
    await expect(dialog.getByText("Connection String", { exact: true })).toHaveCount(0);
  });

  test("an empty credential is refused with the browser sentence", async ({ page }) => {
    const dialog = await openFirestore(page);
    await dialog.locator("#database").fill("demo-libredb");
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();
    await expect(dialog.getByTestId("connection-test-result")).toContainText(
      "Paste a service-account key JSON, an authorized-user JSON or an access token: the server's own Google identity is used only for operator-seeded connections",
      { timeout: 15_000 },
    );
  });

  test("an external_account credential is refused before any socket, and its URLs never reach the page", async ({
    page,
  }) => {
    const dialog = await openFirestore(page);
    await dialog.locator("#database").fill("demo-libredb");
    await dialog.locator("#password").fill(EXTERNAL_ACCOUNT);
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();
    const result = dialog.getByTestId("connection-test-result");
    await expect(result).toContainText(EXTERNAL_ACCOUNT_REFUSAL, { timeout: 15_000 });
    await expect(result).not.toContainText("169.254.169.254");
  });

  test("a project id the rule refuses is refused with the rule's sentence", async ({ page }) => {
    const dialog = await openFirestore(page);
    await dialog.locator("#database").fill("Bad_Project");
    await dialog.locator("#password").fill("ya29.e2e-token-value-0123456789");
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();
    await expect(dialog.getByTestId("connection-test-result")).toContainText(PROJECT_ID_REFUSAL, { timeout: 15_000 });
  });
});
