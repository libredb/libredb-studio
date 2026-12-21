import { readFileSync } from "node:fs";
import { bundledPackage } from "../scripts/bundled-set.mjs";
import { expect, type Page, test } from "@playwright/test";
import { type RabbitMQStub, startRabbitMQStub } from "./helpers/rabbitmq-stub";
import { openConnectionDialog } from "./helpers/connection-dialog";

/**
 * The RabbitMQ provider in a browser (#1656, #424 gates 2 and 5). The dialog's fields for RabbitMQ are the RabbitMQ
 * provider package's manifest's connection data, its labels, hints and field rules read here as data from the working
 * directory, the repository root Playwright runs from (core imports no provider package), so what a person can type is
 * checked where they type it: the Management port, the AMQP port and the Path prefix, the consent box drawn only while SSL mode is disable, no TLS server name and no SSH
 * tunnel, and two refusals Test Connection answers before any socket. The tree and a detail run against a stub
 * management API replaying the 4.3.6 capture (e2e/helpers/rabbitmq-stub.ts). Stream reads in the browser are the
 * manual live pass on the pinned broker, recorded in the PR, because a read needs an AMQP broker. It runs on the
 * second server, as every spec that connects does, and signs in as the admin for the reason
 * e2e/neo4j-provider.spec.ts gives.
 */
interface FieldText {
  readonly field: string;
  readonly text: string;
}
const manifest = JSON.parse(readFileSync(bundledPackage(process.cwd(), "provider-rabbitmq").manifestFile, "utf8")) as {
  readonly engines: readonly {
    readonly connection: {
      readonly dialog: { readonly labels: readonly FieldText[]; readonly hints: readonly FieldText[] };
      readonly fieldRules: readonly { readonly field: string; readonly format: { readonly sentence: string } | null }[];
    };
  }[];
};
const CONNECTION = manifest.engines[0]?.connection;
/** The text the manifest states for `field` in `list`, refused by name when it states none. */
function stated(list: readonly FieldText[] | undefined, field: string, what: string): string {
  const text = list?.find((entry) => entry.field === field)?.text;
  if (text === undefined) throw new Error(`the RabbitMQ package's manifest states no ${what} for ${field}`);
  return text;
}
const label = (field: string): string => stated(CONNECTION?.dialog.labels, field, "label");
const hint = (field: string): string => stated(CONNECTION?.dialog.hints, field, "hint");
const API_PATH_SENTENCE = CONNECTION?.fieldRules.find((rule) => rule.field === "apiPath")?.format?.sentence;
const READER_PASSWORD = ["e2e", "reader", "pass"].join("-");
let stub: RabbitMQStub;

test.beforeAll(async () => {
  stub = await startRabbitMQStub();
});

test.afterAll(async () => {
  await stub.close();
});

async function openDialog(page: Page) {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("admin@libredb.org");
  await page.locator('input[type="password"]').fill("test-admin");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL(/\/admin/);
  await page.goto("/");
  await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 10_000 });
  await openConnectionDialog(page);
  const dialog = page.locator('[role="dialog"]');
  await expect(dialog).toBeVisible({ timeout: 5000 });
  await dialog.getByRole("button", { name: "RabbitMQ", exact: true }).click();
  return dialog;
}

function row(page: Page, label: string) {
  return page
    .locator('[role="treeitem"]')
    .filter({ has: page.getByTestId("tree-row-label").getByText(label, { exact: true }) })
    .first();
}

test.describe("RabbitMQ in the connection dialog", () => {
  test("prefills the Management port and draws the AMQP port and the Path prefix with their labels and hints", async ({
    page,
  }) => {
    const dialog = await openDialog(page);
    await expect(dialog.locator("#port")).toHaveValue("15672");
    for (const field of ["amqpPort", "apiPath"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one field at a time, so a failure names its field.
      await expect(dialog.locator(`#${field}`)).toBeVisible();
      // oxlint-disable-next-line no-await-in-loop -- one field at a time, so a failure names its field.
      await expect(dialog.getByText(label(field), { exact: true })).toBeVisible();
      // oxlint-disable-next-line no-await-in-loop -- one field at a time, so a failure names its field.
      await expect(dialog.locator(`#${field}-hint`)).toHaveText(hint(field));
    }
    // The Host row's two boxes carry the names the provider's sentences use.
    await expect(dialog.locator('label[for="host"]')).toHaveText(label("host"));
    await expect(dialog.locator('label[for="port"]')).toHaveText(label("port"));
    await expect(dialog.locator("#port-hint")).toHaveText(hint("port"));
  });

  test("offers no TLS server name, no connection string and no SSH tunnel", async ({ page }) => {
    const dialog = await openDialog(page);
    await expect(dialog.locator("#tlsServerName")).toHaveCount(0);
    await expect(dialog.getByText("Connection String", { exact: true })).toHaveCount(0);
    await expect(dialog.getByText("SSH Tunnel", { exact: true })).toHaveCount(0);
    await expect(dialog.getByText("SSL / TLS", { exact: true })).toBeVisible();
  });

  test("draws the consent box only while SSL mode is disable", async ({ page }) => {
    const dialog = await openDialog(page);
    const consent = dialog.getByLabel("Send the password without TLS", { exact: true });
    await expect(consent).toBeVisible();
    await expect(dialog.locator("#allowInsecureAuth-hint")).toHaveText(hint("allowInsecureAuth"));
    await dialog.getByText("SSL / TLS", { exact: true }).click();
    await dialog.getByRole("button", { name: "require", exact: true }).click();
    await expect(consent).toHaveCount(0);
    await dialog.getByRole("button", { name: "disable", exact: true }).click();
    await expect(consent).toBeVisible();
  });

  test("a password with TLS off to a host that is not this machine is refused on Test Connection before any socket", async ({
    page,
  }) => {
    const dialog = await openDialog(page);
    await dialog.locator("#host").fill("mq.example.invalid");
    await dialog.locator("#user").fill("studio-reader");
    await dialog.locator("#password").fill(READER_PASSWORD);
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();
    const result = dialog.getByTestId("connection-test-result");
    // The package's refusal points at the two ways out by the names a person sees: the dialog's SSL / TLS section
    // and the consent box, whose label the manifest states.
    await expect(result).toContainText("without TLS", { timeout: 15_000 });
    await expect(result).toContainText("SSL / TLS");
    await expect(result).toContainText(label("allowInsecureAuth"));
    await expect(result).not.toContainText(READER_PASSWORD);
  });

  test("a Path prefix that ends in /api is refused on Test Connection before any request", async ({ page }) => {
    const dialog = await openDialog(page);
    const before = stub.requests.length;
    await dialog.locator("#host").fill("127.0.0.1");
    await dialog.locator("#port").fill(String(stub.port));
    await dialog.locator("#user").fill("studio-reader");
    await dialog.locator("#password").fill(READER_PASSWORD);
    await dialog.locator("#apiPath").fill("/rabbitmq/api");
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();
    // The dialog's own Path prefix rule answers first, with the one sentence that names every shape it refuses.
    if (API_PATH_SENTENCE === undefined) throw new Error("the RabbitMQ package's manifest states no Path prefix rule");
    await expect(dialog.getByTestId("connection-test-result")).toContainText(API_PATH_SENTENCE, { timeout: 15_000 });
    expect(stub.requests.length).toBe(before);
  });
});

test.describe("RabbitMQ in the tree, against the replayed management API", () => {
  test("connects, opens / with its three folders, and shows a stream's nine columns", async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.locator("#host").fill("127.0.0.1");
    await dialog.locator("#port").fill(String(stub.port));
    await dialog.locator("#user").fill("studio-reader");
    await dialog.locator("#password").fill(READER_PASSWORD);
    await dialog.locator("#amqpPort").fill("5672");
    await dialog.getByRole("button", { name: "Establish Connection" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 20_000 });

    await expect(row(page, "/")).toBeVisible({ timeout: 20_000 });
    await expect(row(page, "billing")).toBeVisible();
    for (const folder of ["Streams", "Queues", "Exchanges"]) {
      // oxlint-disable-next-line no-await-in-loop -- one folder at a time, so a failure names its folder.
      await expect(row(page, folder).first()).toBeVisible({ timeout: 20_000 });
    }
    if ((await row(page, "Streams").getAttribute("aria-expanded")) !== "true") await row(page, "Streams").click();
    // Expanded, not clicked: a click runs the stream read, which needs an AMQP broker this stub does not open.
    await row(page, "st-orders").getByRole("button", { name: "Expand st-orders" }).click();
    for (const column of [
      "offset",
      "timestamp",
      "exchange",
      "routing_key",
      "headers",
      "properties",
      "payload",
      "payload_encoding",
      "payload_bytes",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one column at a time, so a failure names its column.
      await expect(page.getByText(column, { exact: true }).first()).toBeVisible({ timeout: 20_000 });
    }
    expect(stub.unrecorded).toEqual([]);
  });

  test("the default exchange sorts first under its broker label", async ({ page }) => {
    const dialog = await openDialog(page);
    await dialog.locator("#host").fill("127.0.0.1");
    await dialog.locator("#port").fill(String(stub.port));
    await dialog.locator("#user").fill("studio-reader");
    await dialog.locator("#password").fill(READER_PASSWORD);
    await dialog.locator("#amqpPort").fill("5672");
    await dialog.getByRole("button", { name: "Establish Connection" }).click();
    await expect(dialog).not.toBeVisible({ timeout: 20_000 });
    await row(page, "Exchanges").click();
    await expect(row(page, "(AMQP default)")).toBeVisible({ timeout: 20_000 });
    expect(stub.unrecorded).toEqual([]);
  });
});
