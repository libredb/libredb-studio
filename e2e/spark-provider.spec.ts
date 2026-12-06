import net from "node:net";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { ApiErrorCode } from "../src/lib/api/error-codes";
import { plaintextSecretRefusal } from "../src/lib/db/http/endpoint";
import { openConnectionDialog } from "./helpers/connection-dialog";

/**
 * What a user sees in the connection dialog when choosing Apache Spark.
 *
 * No assertion here reaches Spark: the paste is read by the package's reader on Studio's server, the form's own rules
 * refuse before Test Connection sends anything (each refusal proves it by counting the requests to the test route), the
 * plaintext-token and nothing-listening refusals come from the real route, which the provider raises before or at its
 * first socket, and the one refusal that needs a Spark server (the version floor) is answered by route interception.
 * It runs on the second server (the chromium-spark project of playwright.config.ts) for the reason
 * snowflake-provider.spec.ts does.
 *
 * Apache Spark is served from its provider package, which this spec may not import (tests/unit/package-imports.test.ts),
 * so each word it expects is a literal copied from the package, its source named beside it.
 */

/** The engine's name and the dialog's words for its fields: packages/provider-spark/libredb-provider.json. */
const SPARK_DIALOG = Object.freeze({
  label: "Apache Spark",
  hostHint:
    "The host of the Spark Connect server, or of a TLS proxy in front of it. Spark Connect listens on 15002 unless the server was started on another port. Paste an sc:// address with Paste URL.",
  catalogPlaceholder: "server default (spark_catalog)",
  namespacePlaceholder: "catalog default",
});

/** The field refusals: `SPARK_FIELD_SENTENCES` in packages/provider-spark/src/connection-options.ts. */
const SPARK_FIELD_SENTENCES = Object.freeze({
  catalogFormat: "Catalog takes one catalog name without dots, as spark.sql.catalog.<name> names it. Nothing was sent.",
  namespaceFormat:
    "Namespace takes a Spark SQL namespace: parts joined by dots, each a letter or _ followed by letters, digits or _, or written in backticks with a backtick doubled; at most 8 parts. Nothing was sent.",
});

/** The failures: `SPARK_ERROR_SENTENCES` in packages/provider-spark/src/errors.ts. */
const SPARK_ERROR_SENTENCES = Object.freeze({
  notConnected: (host: string, port: number) =>
    `No Spark Connect server answered at ${host}:${port}. Start it with sbin/start-connect-server.sh, or check Host and Port (15002 by default).`,
  versionTooOld: (version: string) =>
    `This server runs Spark ${version}. Studio connects to Spark 4.1 and later, the first release that splits large results into chunks Studio can read.`,
});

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

async function chooseSpark(page: Page) {
  const dialog = await openDialog(page);
  await dialog.getByRole("button", { name: SPARK_DIALOG.label, exact: true }).click();
  await expect(dialog.locator("#host")).toBeVisible();
  return dialog;
}

/** Counts the requests Test Connection would send, so a refusal can be shown to send none. */
function countTestRequests(page: Page): () => number {
  let count = 0;
  page.on("request", (request) => {
    if (request.url().includes("/api/db/test-connection")) count += 1;
  });
  return () => count;
}

/** The Paste URL box, drawn while the Paste URL control is open. */
function pasteBox(dialog: Locator): Locator {
  return dialog.getByPlaceholder(/postgres:\/\//);
}

/** Opens Paste URL when it is closed, writes the address into its box and applies it with Parse. */
async function pasteAddress(dialog: Locator, text: string) {
  if ((await pasteBox(dialog).count()) === 0) await dialog.getByRole("button", { name: "Paste URL" }).click();
  await pasteBox(dialog).fill(text);
  await dialog.getByRole("button", { name: "Parse", exact: true }).click();
}

/** The SSL mode as the SSL / TLS toggle shows it: its badge names any mode but disable, upper-cased. */
async function expectSslMode(dialog: Locator, mode: string) {
  const toggle = dialog.getByRole("button", { name: /SSL \/ TLS/ });
  if (mode === "disable") await expect(toggle).toHaveText(/^\s*SSL \/ TLS\s*$/);
  else await expect(toggle).toContainText(mode.toUpperCase());
}

/** The answer the test route gives a ConnectionError, carrying the version refusal. */
function versionRefusalResponse() {
  return {
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({
      success: false,
      error: SPARK_ERROR_SENTENCES.versionTooOld("3.5.9"),
      code: ApiErrorCode.CONNECTION_ERROR,
      statusCode: 503,
      retryable: true,
    }),
  };
}

/** A port on 127.0.0.1 this spec bound and released, so nothing listens on it. */
async function releasedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

test.describe("Apache Spark in the connection dialog", () => {
  test("1. is selectable with its fields in order, their labels and hints, Port 15002, no User and no Read-only", async ({
    page,
  }) => {
    const dialog = await chooseSpark(page);
    for (const [id, label] of [
      ["host", "Host"],
      ["port", "Port"],
      ["password", "Token"],
      ["database", "Catalog"],
      ["schema", "Namespace"],
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one field at a time, so a failure names its box.
      await expect(dialog.locator(`label[for="${id}"]`)).toHaveText(label);
    }
    await expect(dialog.locator("#port")).toHaveValue("15002");
    await expect(dialog.locator("#user")).toHaveCount(0);
    await expect(dialog.getByText("Read-only", { exact: false })).toHaveCount(0);
    await expect(dialog.getByText(SPARK_DIALOG.hostHint)).toBeVisible();
    await expect(dialog.locator("#database")).toHaveAttribute("placeholder", SPARK_DIALOG.catalogPlaceholder);
    await expect(dialog.locator("#schema")).toHaveAttribute("placeholder", SPARK_DIALOG.namespacePlaceholder);
    await expect(dialog.getByText("SSL / TLS")).toBeVisible();
    // By its button: the Token hint names an SSH tunnel too.
    await expect(dialog.getByRole("button", { name: "SSH Tunnel" })).toBeVisible();
  });

  test("2. an sc:// paste fills Host and Port and sets SSL / TLS off", async ({ page }) => {
    const dialog = await chooseSpark(page);
    await pasteAddress(dialog, "sc://spark.example.internal:15003");
    await expect(dialog.locator("#host")).toHaveValue("spark.example.internal");
    await expect(dialog.locator("#port")).toHaveValue("15003");
    await expectSslMode(dialog, "disable");
  });

  test("4. a malformed Namespace and a Catalog holding a dot are refused before Test Connection sends anything", async ({
    page,
  }) => {
    const sent = countTestRequests(page);
    const dialog = await chooseSpark(page);
    await dialog.locator("#host").fill("spark.example.internal");
    await dialog.locator("#schema").fill("a..b");
    await dialog.getByRole("button", { name: "Test Connection" }).click();
    await expect(dialog.getByText(SPARK_FIELD_SENTENCES.namespaceFormat)).toBeVisible();
    await dialog.locator("#schema").fill("");
    await dialog.locator("#database").fill("spark.catalog");
    await dialog.getByRole("button", { name: "Test Connection" }).click();
    await expect(dialog.getByText(SPARK_FIELD_SENTENCES.catalogFormat)).toBeVisible();
    expect(sent()).toBe(0);
  });

  test("5. a token with SSL disabled to a remote host is refused by the real route before any socket", async ({
    page,
  }) => {
    const dialog = await chooseSpark(page);
    await dialog.locator("#host").fill("spark.example.internal");
    await dialog.locator("#password").fill("e2e-test-value");
    await dialog.getByRole("button", { name: "Test Connection" }).click();
    const sentence = plaintextSecretRefusal({
      host: "spark.example.internal",
      tunnelled: false,
      tls: false,
      hasSecret: true,
      secretLabel: "token",
    });
    await expect(dialog.getByText(sentence ?? "")).toBeVisible({ timeout: 15000 });
  });

  test("6. a port nothing listens on answers the not-connected sentence from the real route", async ({ page }) => {
    const port = await releasedPort();
    const dialog = await chooseSpark(page);
    await dialog.locator("#host").fill("127.0.0.1");
    await dialog.locator("#port").fill(String(port));
    await dialog.getByRole("button", { name: "Test Connection" }).click();
    await expect(dialog.getByText(SPARK_ERROR_SENTENCES.notConnected("127.0.0.1", port))).toBeVisible({
      timeout: 15000,
    });
  });

  test("7. the version refusal, the one answer that needs a server, by route interception", async ({ page }) => {
    await page.route("**/api/db/test-connection", (route) => route.fulfill(versionRefusalResponse()));
    const dialog = await chooseSpark(page);
    await dialog.locator("#host").fill("127.0.0.1");
    await dialog.getByRole("button", { name: "Test Connection" }).click();
    await expect(dialog.getByText(SPARK_ERROR_SENTENCES.versionTooOld("3.5.9"))).toBeVisible();
  });
});
