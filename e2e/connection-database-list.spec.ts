/**
 * The List button beside a connection's Database box, against a real PostgreSQL in a real browser: the names it shows
 * are the databases the typed login can open, a name picked there is the one the connection opens, and a connection
 * saved with the box empty shows the same databases in the object tree.
 *
 * The unit tests hold the button, the hook and the route each against a stand-in for the next. Only here do the names
 * come from a server, and only a browser has the heights the menu and the phone's drawer are laid out by.
 *
 * THE DESCRIBE TITLE IS LOAD-BEARING FOR CI SELECTION, as in e2e/statement-timeout.spec.ts: this spec needs a Docker
 * daemon, and .github/workflows/ci.yml runs `--grep "Functional smoke"` in the one job that has one. It owns its
 * container, on a port Docker picks, and signs in as the admin for the reason that spec gives.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";

const PG_CONTAINER = `libredb-database-list-e2e-pg-${randomBytes(4).toString("hex")}`;
/** Set once the container is up. */
let pgPort = 0;

/** The login every connection here is typed with: no superuser, so what it may open is what its grants say. */
const ROLE = "reader";
const PG_PASSWORD = "database-list-e2e";

/** What the role can open. A fourth database, `closed`, refuses it and is never offered. */
const DATABASES = ["crm", "postgres", "shop"];

/** Enough databases that the menu is taller than its bound, so its last name is reached by a scroll only. */
const TENANTS = Array.from({ length: 20 }, (_, i) => `tenant_${String(i + 1).padStart(2, "0")}`);

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function dockerAvailable(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** The host port Docker published for the container's 5432, from `docker port`'s `127.0.0.1:49153`. */
function publishedPort(container: string): number {
  const binding = docker(["port", container, "5432/tcp"]).trim().split("\n")[0] ?? "";
  const port = Number(binding.slice(binding.lastIndexOf(":") + 1));
  if (!Number.isInteger(port) || port <= 0) throw new Error(`Docker published no port for ${container}: "${binding}"`);
  return port;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Each statement on its own, since PostgreSQL creates no database inside a transaction. Over TCP inside the container,
 * where only the real server listens, never the temporary one the image's first start runs.
 */
function psql(...statements: string[]): void {
  docker([
    "exec",
    PG_CONTAINER,
    "psql",
    "-h",
    "127.0.0.1",
    "-U",
    "postgres",
    "-v",
    "ON_ERROR_STOP=1",
    ...statements.flatMap((sql) => ["-c", sql]),
  ]);
}

async function startSeededPostgres(): Promise<void> {
  docker([
    "run",
    "-d",
    "--rm",
    "--name",
    PG_CONTAINER,
    "--memory",
    "512m",
    "--cpus=1",
    "-e",
    `POSTGRES_PASSWORD=${PG_PASSWORD}`,
    "-p",
    "127.0.0.1::5432",
    "postgres:16-alpine",
  ]);
  pgPort = publishedPort(PG_CONTAINER);
  let lastError: unknown;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      psql("SELECT 1");
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      // oxlint-disable-next-line no-await-in-loop -- a poll: each attempt waits for the one before it.
      await sleep(1000);
    }
  }
  if (lastError !== undefined) throw new Error(`postgres did not answer within 60s: ${String(lastError)}`);
  psql(
    `CREATE ROLE ${ROLE} LOGIN PASSWORD '${PG_PASSWORD}'`,
    "CREATE DATABASE crm",
    "CREATE DATABASE shop",
    "CREATE DATABASE closed",
    "REVOKE CONNECT ON DATABASE closed FROM PUBLIC",
  );
}

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("admin@libredb.org");
  await page.locator('input[type="password"]').fill("test-admin");
  await page.getByRole("button", { name: "Sign In" }).click();
  // The admin lands on the Admin Dashboard; the editor is one navigation away.
  await page.waitForURL(/\/admin/);
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Query 1" })).toBeVisible({ timeout: 15_000 });
}

/** The address and the login typed into the open dialog, with the Database box left empty. */
async function typeAddressAndLogin(dialog: Locator, name: string): Promise<void> {
  await dialog.getByRole("button", { name: "PostgreSQL", exact: true }).click();
  await dialog.locator("#name").fill(name);
  await dialog.locator("#host").fill("127.0.0.1");
  await dialog.locator("#port").fill(String(pgPort));
  await dialog.locator("#user").fill(ROLE);
  await dialog.locator("#password").fill(PG_PASSWORD);
  await expect(dialog.locator("#database")).toHaveValue("");
}

const listButton = (dialog: Locator) => dialog.getByRole("button", { name: /^List names for / });

test.describe("Functional smoke: a database picked from the server's own list", () => {
  // In order and in one worker: the tests share one server, and the second adds databases to it.
  test.describe.configure({ mode: "serial" });
  test.skip(!dockerAvailable(), "Docker daemon not available - the database list E2E needs its own PostgreSQL");

  test.beforeAll(async () => {
    test.setTimeout(180_000); // includes a possible postgres image pull
    await startSeededPostgres();
  });

  test.afterAll(() => {
    try {
      docker(["rm", "-fv", PG_CONTAINER]);
    } catch {
      // Already gone.
    }
  });

  test("a picked name is opened, and an empty box opens every database in the tree", async ({ page }) => {
    test.setTimeout(90_000);
    await signIn(page);
    await openConnectionDialog(page);
    const dialog = page.locator('[role="dialog"]');
    await typeAddressAndLogin(dialog, "Listed PG");

    await listButton(dialog).click();
    await expect(page.getByRole("menuitem")).toHaveText(DATABASES, { timeout: 15_000 });
    await page.getByRole("menuitem", { name: "shop", exact: true }).click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(dialog.locator("#database")).toHaveValue("shop");

    await dialog.getByRole("button", { name: "Test Connection" }).click();
    await expect(dialog.getByTestId("connection-test-result")).toContainText("Connected successfully", {
      timeout: 15_000,
    });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    await openConnectionDialog(page);
    await typeAddressAndLogin(dialog, "Whole PG");
    await dialog.getByRole("button", { name: "Establish Connection" }).click();
    await expect(dialog).toHaveCount(0, { timeout: 15_000 });
    for (const name of DATABASES) {
      // oxlint-disable-next-line no-await-in-loop -- one row at a time, so a failure names its database.
      await expect(page.getByRole("treeitem", { name, exact: true })).toBeVisible({ timeout: 15_000 });
    }
    await expect(page.getByRole("treeitem", { name: "closed" })).toHaveCount(0);
  });

  test("the menu fits a phone's drawer, scrolls, and its last name is picked", async ({ page }) => {
    test.setTimeout(90_000);
    psql(...TENANTS.map((name) => `CREATE DATABASE ${name}`));
    await signIn(page);
    await openConnectionDialog(page);
    await page.setViewportSize({ width: 390, height: 844 });
    // A narrow window draws the form again in a drawer: type only once it is there.
    const drawer = page.locator('[data-slot="drawer-content"]');
    await expect(drawer).toBeVisible();
    await typeAddressAndLogin(drawer, "Phone PG");

    await listButton(drawer).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText([...DATABASES, ...TENANTS], { timeout: 15_000 });
    await expect(menu).toBeInViewport({ ratio: 1 });

    const last = menu.getByRole("menuitem", { name: "tenant_20", exact: true });
    // The control: it is below the menu's edge until the menu scrolls.
    await expect(last).not.toBeInViewport();
    await menu.hover();
    await page.mouse.wheel(0, 2000);
    await expect(last).toBeInViewport({ ratio: 1 });
    await last.click();
    await expect(menu).toHaveCount(0);
    await expect(drawer.locator("#database")).toHaveValue("tenant_20");
  });
});
