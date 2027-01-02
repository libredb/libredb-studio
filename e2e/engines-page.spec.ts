/**
 * Admin, Engines on a new server that keeps its data in SQLite and installs nothing: it begins with a short list, an
 * administrator chooses two engines, the restart loads them alone, and the way back brings every engine again. A choice
 * applies at a start, so the test starts a server of its own twice over one store.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { startOwnStudio } from "./helpers/studio-server";

const ADMIN = { email: "admin@engines.test", password: randomUUID() };
/** What a new server offers, in the order of the picker. */
const FIRST = ["MongoDB", "MySQL", "PostgreSQL", "Redis", "SQLite", "LibreDB"];
const SERVER = {
  JWT_SECRET: randomBytes(36).toString("base64"),
  ADMIN_EMAIL: ADMIN.email,
  ADMIN_PASSWORD: ADMIN.password,
  STORAGE_PROVIDER: "sqlite",
  // The empty values keep out those the environment of the suite or a .env has.
  LIBREDB_ENABLED_PROVIDERS: "",
  LIBREDB_PROVIDER_INSTALL: "",
  SEED_CONFIG_PATH: "",
  SEED_DISCOVERY_PATH: "",
  SEED_KUBERNETES_DISCOVERY_PATH: "",
};

async function signIn(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/login`);
  await page.locator('input[type="email"]').fill(ADMIN.email);
  await page.locator('input[type="password"]').fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("**/admin/**");
}

async function openEngines(page: Page, origin: string): Promise<Locator> {
  await page.goto(`${origin}/admin/overview`);
  await page.getByRole("link", { name: "Engines" }).click();
  await page.waitForURL("**/admin/providers");
  const card = page.getByRole("region", { name: "Engines", exact: true });
  await expect(card.getByRole("checkbox").first()).toBeVisible();
  return card;
}

/** The names on the cards of New Connection. */
async function offered(page: Page, origin: string): Promise<string[]> {
  await page.goto(origin);
  await page
    .getByRole("button", { name: /new connection|add connection/i })
    .first()
    .click();
  const picker = page.getByTestId("connection-engine-picker");
  await expect(picker).toBeVisible();
  return picker.locator("fieldset button").allInnerTexts();
}

test("a new server begins with its first engines, a saved choice of two is what the next start loads, and the way back brings every engine", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const directory = testInfo.outputPath("store");

  const first = await startOwnStudio(SERVER, directory);
  try {
    await signIn(page, first.origin);
    expect(await offered(page, first.origin)).toEqual(FIRST);
    // The others stand below the cards in one closed row, where an administrator can add them.
    await expect(page.getByRole("button", { name: /^\d+ engines not in use$/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    const card = await openEngines(page, first.origin);
    await expect(card.getByText(/^6 of \d+ engines are in use\./)).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Earlier choices" }).getByText("6 engines, the list a new server begins with."),
    ).toBeVisible();
    for (const name of ["LibreDB", "MongoDB", "MySQL", "Redis"]) {
      await card.getByRole("checkbox", { name: new RegExp(`^${name}`) }).uncheck();
    }
    await expect(card.getByText(/^2 of \d+ engines ticked\./)).toBeVisible();

    const save = card.getByRole("button", { name: "Save" });
    await save.click();
    const saved = "Version 2 is saved. Restart Studio to apply it; until then version 1 is in use.";
    await expect(card.getByRole("region", { name: "Waits for a restart" })).toContainText(saved);
    await expect(card.locator("[aria-live]").filter({ hasText: saved })).toBeVisible();
    await expect(save).toBeFocused();
    await expect(card.getByRole("heading", { name: "In use after the restart", exact: true })).toBeVisible();
  } finally {
    await first.stop();
  }

  // The key of the sessions is the same, so the administrator is still signed in.
  const second = await startOwnStudio(SERVER, directory);
  try {
    const card = await openEngines(page, second.origin);
    await expect(
      card.getByText(/^2 of \d+ engines are in use\. A change applies when Studio restarts\.$/),
    ).toBeVisible();
    await expect(card.getByRole("region", { name: "In use", exact: true }).getByRole("checkbox")).toHaveCount(2);
    expect(await offered(page, second.origin)).toEqual(["PostgreSQL", "SQLite"]);

    await page.goto(`${second.origin}/admin/providers`);
    const earlier = page.getByRole("region", { name: "Earlier choices" });
    const back = earlier.getByRole("button", { name: "Go back to before version 1" });
    await back.click();
    const dialog = page.getByRole("alertdialog", { name: "Go back to every engine?" });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await dialog.getByRole("button", { name: "Go back" }).click();
    await expect(earlier.locator("[aria-live]")).toHaveText(
      "Version 3 is saved. Restart Studio to apply it; until then version 2 is in use.",
    );
    await expect(earlier.getByRole("listitem").first()).toContainText(/Every engine\. \d+ added\./);

    await page.setViewportSize({ width: 375, height: 812 });
    const sideways = () =>
      page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await sideways()).toBe(0);
    const rows = await card.locator("label").evaluateAll((labels) => labels.map((row) => row.getBoundingClientRect()));
    expect(rows.length).toBeGreaterThan(20);
    expect(Math.min(...rows.map(({ height }) => height))).toBeGreaterThanOrEqual(44);
    // In sight from the top of the list, without scrolling to its end.
    await card.getByRole("searchbox").scrollIntoViewIfNeeded();
    await expect(card.getByRole("button", { name: "Save" })).toBeInViewport();
  } finally {
    await second.stop();
  }
});
