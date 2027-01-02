/**
 * A server that kept its connections in the browser moves to a store of its own (docs/STORAGE.md, "Moving from local to
 * server storage"): the store is new, so it begins with a short list of engines, and a connection of another engine is
 * stored with its password, marked as not in use, and opens once its engine is added and Studio has restarted.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { startOwnStudio } from "./helpers/studio-server";

const ADMIN = { email: "admin@move.test", password: randomUUID() };
const SERVER = {
  JWT_SECRET: randomBytes(36).toString("base64"),
  ADMIN_EMAIL: ADMIN.email,
  ADMIN_PASSWORD: ADMIN.password,
  // The empty values keep out those the environment of the suite or a .env has.
  LIBREDB_ENABLED_PROVIDERS: "",
  LIBREDB_PROVIDER_INSTALL: "",
  SEED_CONFIG_PATH: "",
  SEED_DISCOVERY_PATH: "",
  SEED_KUBERNETES_DISCOVERY_PATH: "",
};
const AT = "2027-01-02T10:00:00.000Z";
const CONNECTIONS = [
  {
    id: "orders",
    name: "Orders",
    type: "postgres",
    host: "db.invalid",
    port: 5432,
    user: "app",
    password: randomUUID(),
    database: "orders",
    createdAt: AT,
  },
  {
    id: "events",
    name: "Events",
    type: "kafka",
    host: "events.invalid",
    port: 9092,
    user: "app",
    password: randomUUID(),
    createdAt: AT,
  },
];

async function signIn(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/login`);
  await page.locator('input[type="email"]').fill(ADMIN.email);
  await page.locator('input[type="password"]').fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("**/admin/**");
}

const stored = (page: Page) =>
  page.evaluate(async () => {
    const { connections } = (await (await fetch("/api/storage")).json()) as { connections?: Record<string, string>[] };
    return (connections ?? []).map(({ id, password }) => [id, password]);
  });

test("connections of the browser reach the new store, also one of an engine it does not begin with", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const directory = testInfo.outputPath("store");

  // The browser holds its work under the address of the server, and a server of the suite has another port at each start.
  // So the work is put where the server with a store is served, before anybody signs in there.
  const first = await startOwnStudio({ ...SERVER, STORAGE_PROVIDER: "sqlite" }, directory);
  try {
    await page.goto(`${first.origin}/login`);
    await page.evaluate((list) => localStorage.setItem("libredb_connections", JSON.stringify(list)), CONNECTIONS);
    await signIn(page, first.origin);
    await page.goto(first.origin);
    await expect(page.getByText("Events")).toBeVisible();
    await expect(page.getByText("Not in use")).toHaveCount(1);
    await expect
      .poll(() => stored(page))
      .toEqual(expect.arrayContaining(CONNECTIONS.map(({ id, password }) => [id, password])));

    await page.goto(`${first.origin}/admin/providers`);
    await expect(
      page.getByText("1 connection cannot be opened, because its engine is not in use: Apache Kafka (1)."),
    ).toBeVisible();
    const card = page.getByRole("region", { name: "Engines", exact: true });
    await card.getByRole("checkbox", { name: /^Apache Kafka/ }).check();
    await card.getByRole("button", { name: "Save" }).click();
    await expect(card.getByRole("region", { name: "Waits for a restart" })).toContainText("Version 2 is saved.");
  } finally {
    await first.stop();
  }

  const second = await startOwnStudio({ ...SERVER, STORAGE_PROVIDER: "sqlite" }, directory);
  try {
    await page.goto(second.origin);
    await expect(page.getByText("Events")).toBeVisible();
    await expect(page.getByText("Not in use")).toHaveCount(0);
  } finally {
    await second.stop();
  }
});
