import { expect, type Locator, type Page, test } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";
import { type S3Stub, startS3Stub } from "./helpers/s3-stub";

/*
 * The s3 provider's connection dialog and object tree in a browser.
 *
 * The unit and integration tests drive the provider over a recorded transport, so they prove the code is right and
 * nothing about whether a user can reach it. What makes a new type-id SELECTABLE lives outside the provider, and the
 * dialog's fields for S3 are declarations, which is why this runs in a browser.
 *
 * Both refusals come from Studio's own connection checks, so no S3 server is needed: a link-local endpoint, refused
 * whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says, and plain HTTP to a host that is not this machine without the consent
 * box. The tree runs against a stub S3 server (e2e/helpers/s3-stub.ts). This file runs on the second server because
 * Test Connection spends the shared account's per-process rate-limit bucket.
 */

async function signInAndOpenDialog(page: Page) {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("user@libredb.org");
  await page.locator('input[type="password"]').fill("test-user");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/");
  await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 10000 });

  await openConnectionDialog(page);
  await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });
}

test.describe("S3 in the connection dialog", () => {
  test.beforeEach(async ({ page }) => signInAndOpenDialog(page));

  test("is offered as its own driver", async ({ page }) => {
    await expect(
      page.locator('[role="dialog"]').getByRole("button", { name: "S3-compatible object storage", exact: true }),
    ).toBeVisible();
  });

  test("selecting S3 prefills port 9000, shows its fields and offers no connection string", async ({ page }) => {
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByRole("button", { name: "S3-compatible object storage", exact: true }).click();

    await expect(dialog.locator('input[value="9000"]')).toBeVisible();
    for (const id of ["#host", "#user", "#password", "#database", "#region"]) {
      // oxlint-disable-next-line no-await-in-loop -- one field at a time, so a failure names its field.
      await expect(dialog.locator(id)).toBeVisible();
    }
    await expect(dialog.getByText("SSL / TLS", { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("Connect without TLS")).toBeVisible();
    await expect(dialog.getByText("Connection String", { exact: true })).toHaveCount(0);
  });

  test("a link-local endpoint is refused on Test Connection", async ({ page }) => {
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByRole("button", { name: "S3-compatible object storage", exact: true }).click();
    await dialog.locator("#host").fill("169.254.169.254");
    // The plain HTTP refusal is checked before the transport is built, so the consent box is ticked to reach the
    // link-local refusal; ticking it never lets the connection through to that address.
    await dialog.getByLabel("Connect without TLS").check();
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();

    await expect(dialog.getByTestId("connection-test-result")).toContainText(
      "Invalid host: this connection never reaches a link-local address or AWS's IPv6 instance metadata address, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says",
      { timeout: 15000 },
    );
  });

  test("plain HTTP to a host that is not this machine is refused without the consent box", async ({ page }) => {
    // The control for the test above: the same dialog without the consent box and with a routable private host
    // reaches the plain HTTP refusal instead, so the sentence in the test above comes from the link-local address,
    // not from the dialog.
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByRole("button", { name: "S3-compatible object storage", exact: true }).click();
    await dialog.locator("#host").fill("10.0.0.5");
    await dialog.locator("#user").fill("studio-browse");
    await dialog.locator("#password").fill("Zq9pw-not-a-secret");
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();

    const result = dialog.getByTestId("connection-test-result");
    await expect(result).toContainText("This connection would reach a host that is not this machine over plain HTTP", {
      timeout: 15000,
    });
    await expect(result).not.toContainText("Zq9pw-not-a-secret");
  });
});

test.describe("S3 in the object tree, against a stub server", () => {
  let stub: S3Stub;

  test.beforeAll(async () => {
    stub = await startS3Stub({
      sales: { "readme.txt": "sales by quarter", "2026/q1.csv": "id,total\n1,20\n", "2026/q2.csv": "id,total\n2,30\n" },
      archive: {},
      // One folder of more keys than one answer of the listing holds.
      logs: Object.fromEntries(Array.from({ length: 1200 }, (_, n) => [`app/line ${String(n).padStart(4, "0")}`, "x"])),
    });
  });

  test.afterAll(async () => {
    await stub.close();
  });

  /** Connects to the stub and opens the Buckets folder; answers the tree's row of a label. */
  async function openBuckets(page: Page): Promise<(label: string) => Locator> {
    await signInAndOpenDialog(page);
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByRole("button", { name: "S3-compatible object storage", exact: true }).click();
    await dialog.locator("#host").fill("127.0.0.1");
    await dialog.locator("#port").fill(String(stub.port));
    await dialog.locator("#user").fill("studio-browse");
    await dialog.locator("#password").fill("Zq9pw-not-a-secret");
    await dialog.getByRole("button", { name: "Establish Connection" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 20000 });

    const tree = page.getByRole("tree", { name: "Database objects" });
    const row = (label: string) =>
      tree
        .locator('[role="treeitem"]')
        .filter({ has: page.getByTestId("tree-row-label").getByText(label, { exact: true }) });
    await expect(row("Buckets")).toBeVisible({ timeout: 20000 });
    if ((await row("Buckets").getAttribute("aria-expanded")) !== "true") await row("Buckets").click();
    await expect(row("sales")).toBeVisible({ timeout: 20000 });
    return row;
  }

  test("a click on a bucket opens the first level of its keys", async ({ page }) => {
    const row = await openBuckets(page);
    await row("sales").click();

    const keysTab = page.getByRole("tab", { name: "Keys", exact: true });
    await expect(keysTab).toHaveAttribute("aria-selected", "true");
    await expect(keysTab).toBeFocused();
    const keys = page.getByTestId("key-browser");
    await expect(keys.getByLabel("Key prefix")).toHaveValue("sales/");
    // One level: the bucket's own object and its folder, and nothing from inside the folder.
    await expect(keys.getByText("readme.txt", { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(keys.getByText("2026/", { exact: true })).toBeVisible();
    await expect(keys.getByText("q1.csv")).toHaveCount(0);
    // Nothing read the bucket's Source document, the click's only answer before.
    expect(stub.unanswered).toEqual([]);
  });

  test("listing all of a folder reads each of its pages once", async ({ page }) => {
    const row = await openBuckets(page);
    await row("logs").click();
    const keys = page.getByTestId("key-browser");
    await keys.getByLabel("Key prefix").fill("logs/app/");
    await keys.getByLabel("Key prefix").press("Enter");
    await expect(keys.getByText("line 0000", { exact: true })).toBeVisible({ timeout: 20000 });
    await keys.getByRole("button", { name: "List all of this level" }).click();
    await expect(keys.getByText(/Listed 1,?200\b/)).toBeVisible({ timeout: 20000 });
    const asked = stub.requests.filter((line) => line.includes("/logs?") && line.includes("prefix=app%2F"));
    expect(new Set(asked).size).toBe(asked.length);
  });

  test("the second click of a double-click on a bucket opens none of the keys drawn under it", async ({ page }) => {
    const row = await openBuckets(page);
    const target = await row("sales").boundingBox();
    if (target === null) throw new Error("the bucket's row has no box");
    const [x, y] = [target.x + target.width / 2, target.y + target.height / 2];
    await page.mouse.click(x, y);
    const keys = page.getByTestId("key-browser");
    const readme = keys.getByRole("treeitem").filter({ hasText: "readme.txt" });
    await expect(readme).toBeVisible({ timeout: 20000 });
    // The browser counts the next press as the second of the same gesture; it lands on the row a reader sees there.
    const landed = await readme.boundingBox();
    if (landed === null) throw new Error("the key's row has no box");
    await page.mouse.move(landed.x + landed.width / 2, landed.y + landed.height / 2);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    // A key opens in a tab of its own at once, before anything is read: no tab, so the press opened nothing. The
    // same row opens one on a click of its own.
    const opened = page.getByRole("tab", { name: /readme\.txt/ });
    await expect(opened).toHaveCount(0);
    await page.waitForTimeout(600);
    await expect(opened).toHaveCount(0);
    await readme.click();
    await expect(opened).toHaveCount(1);
  });
});
