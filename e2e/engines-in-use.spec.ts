/**
 * A server whose LIBREDB_ENABLED_PROVIDERS names two engines, the way a person meets it: the login page and New
 * Connection offer those two, and an engine the list leaves out is named as on this server and not in use wherever a
 * search, a pasted address or a saved connection asks for it.
 *
 * Runs under playwright.config.ts's "chromium-unknown-provider-seed" project: the engines in use are the server's own, so
 * on a shared server every other spec would lose its engine.
 */
import { expect, test, type Page } from "@playwright/test";
import { notInUseTypeSentence } from "../src/lib/db/type-id-sentences";

const CONNECTIONS_KEY = "libredb_connections";
const KAFKA = {
  id: "not-in-use",
  name: "Events",
  type: "kafka",
  host: "broker.example",
  port: 9092,
  createdAt: "2026-12-01T10:00:00.000Z",
};

function row(page: Page, name: string) {
  return page.getByRole("button").filter({ has: page.getByTitle(name, { exact: true }) });
}

async function openNewConnection(page: Page) {
  await page
    .getByRole("button", { name: /new connection|add connection/i })
    .first()
    .click();
  const picker = page.getByTestId("connection-engine-picker");
  await expect(picker).toBeVisible();
  return picker;
}

test.describe("a server with two engines in use", () => {
  test.describe.configure({ timeout: 90_000 });

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.locator('input[type="email"]').fill("user@libredb.org");
    await page.locator('input[type="password"]').fill("test-user");
  });

  async function signIn(page: Page) {
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("/");
    await expect(page.getByRole("tab", { name: "Query 1" })).toBeVisible({ timeout: 15_000 });
  }

  test("the login page draws the engines in use alone", async ({ page }) => {
    await expect(page.getByText("PostgreSQL", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("SQLite", { exact: true }).first()).toBeVisible();
    await expect(page.getByText("Apache Kafka", { exact: true })).toHaveCount(0);
  });

  test("New Connection offers the two, and a search for another names it", async ({ page }) => {
    await signIn(page);
    const picker = await openNewConnection(page);
    await expect(picker.locator("fieldset button")).toHaveText(["PostgreSQL", "SQLite"]);

    const search = page.getByRole("searchbox", { name: "Search engines" });
    await search.fill("kafka");
    await expect(picker.locator("output")).toHaveText(notInUseTypeSentence("Apache Kafka"));
    await search.fill("redpanda");
    await expect(picker.locator("output")).toHaveText(
      "Redpanda is opened with Apache Kafka, which is on this server and not in use. An administrator can add it.",
    );
    await expect(picker.locator("fieldset button")).toHaveCount(0);
  });

  test("a pasted address of another engine is named and fills no form", async ({ page }) => {
    await signIn(page);
    await openNewConnection(page);
    await page.getByRole("button", { name: "Paste URL" }).click();
    const box = page.getByPlaceholder("scheme://user:pass@host:port/database");
    await box.fill("couchbase://db.internal");
    await page.getByRole("button", { name: "Parse", exact: true }).click();

    await expect(page.getByTestId("connection-test-message")).toHaveText(
      "This address is for Couchbase, which is on this server and not in use. An administrator can add it.",
    );
    await expect(box).toHaveValue("couchbase://db.internal");
    await expect(page.getByTestId("connection-engine-chosen-name")).toHaveCount(0);
    await expect(page.locator("#name")).toHaveValue("");
  });

  test("a saved connection of another engine is listed as not in use, is refused by name, and can be deleted", async ({
    page,
  }) => {
    await signIn(page);
    await page.evaluate(
      ({ key, record }) => {
        const stored = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[];
        localStorage.setItem(key, JSON.stringify([...stored, record]));
      },
      { key: CONNECTIONS_KEY, record: KAFKA },
    );
    await page.reload();

    const sentence = notInUseTypeSentence("Apache Kafka");
    const events = row(page, KAFKA.name);
    await expect(events.getByTitle(sentence)).toHaveText(/Not in use/, { timeout: 15_000 });
    await events.hover();
    await expect(events.getByRole("button", { name: "Edit connection" })).toHaveCount(0);

    await events.click();
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Engine not in use" });
    await expect(toast).toContainText(`${KAFKA.name}: ${sentence}`);

    await events.hover();
    await events.getByRole("button", { name: "Delete connection" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(events).toHaveCount(0);
  });
});
