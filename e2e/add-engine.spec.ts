/**
 * Adding an engine from New Connection on a server that keeps its data in SQLite: an administrator finds an engine that
 * is not in use, adds it, and connects to one after the restart. A choice applies at a start, so the test starts a
 * server of its own three times over one store.
 */
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";
import { startOwnStudio } from "./helpers/studio-server";

const ADMIN = { email: "admin@engines.test", password: randomUUID() };
const USER = { email: "user@engines.test", password: randomUUID() };
const SERVER = {
  JWT_SECRET: randomBytes(36).toString("base64"),
  ADMIN_EMAIL: ADMIN.email,
  ADMIN_PASSWORD: ADMIN.password,
  USER_EMAIL: USER.email,
  USER_PASSWORD: USER.password,
  STORAGE_PROVIDER: "sqlite",
  // The empty values keep out those the environment of the suite or a .env has.
  LIBREDB_ENABLED_PROVIDERS: "",
  LIBREDB_PROVIDER_INSTALL: "",
};

async function signIn(page: Page, origin: string, { email, password }: typeof ADMIN): Promise<void> {
  await page.goto(`${origin}/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL((url) => url.pathname !== "/login");
}

/** New Connection of the server at `origin`, and its engine list. */
async function openPicker(page: Page, origin: string) {
  await page.goto(origin);
  await openConnectionDialog(page);
  const picker = page.getByTestId("connection-engine-picker");
  await expect(picker).toBeVisible();
  return { picker, search: picker.getByRole("searchbox", { name: "Search engines" }) };
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("an administrator adds an engine from New Connection and connects to one after the restart", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const directory = testInfo.outputPath("store");

  // What this test starts from: a connection of SQLite, and then the choice of PostgreSQL alone.
  const first = await startOwnStudio(SERVER, directory);
  try {
    await signIn(page, first.origin, ADMIN);
    const headers = { origin: first.origin };
    const old = { id: "old-file", name: "Old file", type: "sqlite", database: "old.db", createdAt: new Date() };
    const stored = await page.request.put(`${first.origin}/api/storage/connections`, {
      headers,
      data: { data: [old] },
    });
    expect(stored.status()).toBe(200);
    const { newest } = (await (await page.request.get(`${first.origin}/api/admin/engines`)).json()) as {
      newest: number;
    };
    const saved = await page.request.post(`${first.origin}/api/admin/engines`, {
      headers,
      data: { from: newest, inUse: ["@libredb/provider-postgres"] },
    });
    expect(saved.status()).toBe(200);
  } finally {
    await first.stop();
  }

  const second = await startOwnStudio(SERVER, directory);
  try {
    const { picker, search } = await openPicker(page, second.origin);
    await expect(picker.locator("fieldset button")).toHaveText(["PostgreSQL"]);
    await picker.getByRole("button", { name: /^\d+ engines not in use$/ }).click();
    await expect(picker.getByText("An added engine can be used after Studio restarts.")).toBeVisible();

    // The notice of a saved connection opens the dialog a second time, and the keyboard goes into it and stays.
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await page.getByTitle("Old file", { exact: true }).click();
    const notice = page.locator("[data-sonner-toast]", { hasText: "Old file: SQLite is on this server" });
    await notice.getByRole("button", { name: "Add engine" }).click();
    await expect(search).toHaveValue("SQLite");
    await expect(notice).toHaveCount(0);
    const dialog = page.getByRole("dialog");
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await picker.getByRole("button", { name: "Add SQLite", exact: true }).press("Enter");
    const added = picker.getByText("Restart Studio to use SQLite.");
    await expect(added).toBeFocused();
    await expect(picker.getByRole("link", { name: "All engines" })).toHaveAttribute("href", "/admin/providers");

    const phone = await browser.newContext({ viewport: { width: 375, height: 812 } });
    const other = await phone.newPage();
    await signIn(other, second.origin, USER);
    await other.getByRole("button", { name: "DB", exact: true }).click();
    await other.getByRole("button", { name: "Add", exact: true }).click();
    await other.getByRole("searchbox", { name: "Search engines" }).fill("sqlite");
    const theirs = other.getByTestId("connection-engine-picker");
    await expect(theirs.locator("output")).toHaveText(
      "SQLite is on this server and not in use. An administrator can add it.",
    );
    await expect(theirs.getByRole("button", { name: /^Add / })).toHaveCount(0);
    expect(await sideways(other)).toBe(0);
    await phone.close();

    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await page.getByRole("button", { name: "DB", exact: true }).click();
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const row = picker.getByRole("button", { name: /^\d+ engines not in use$/ });
    await row.click();
    const controls = picker.locator("button", { hasText: /^Add$|engines not in use$/ }).or(picker.locator("a"));
    await expect(controls.nth(20)).toBeVisible();
    await expect(picker.getByRole("link", { name: "All engines" })).toHaveCount(1);
    const heights = await controls.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    expect(await sideways(page)).toBe(0);
    await page.setViewportSize({ width: 1280, height: 720 });
  } finally {
    await second.stop();
  }

  const third = await startOwnStudio(SERVER, directory);
  try {
    const { picker } = await openPicker(page, third.origin);
    await picker.getByRole("button", { name: "SQLite", exact: true }).click();
    await page.locator("#name").fill("Added file");
    await page.locator("#database").fill(path.join(directory, "added.db"));
    await page.getByRole("button", { name: "Establish Connection" }).click();
    await expect(picker).toHaveCount(0);
    await expect(page.getByTitle("Added file", { exact: true })).toBeVisible();
  } finally {
    await third.stop();
  }
});
