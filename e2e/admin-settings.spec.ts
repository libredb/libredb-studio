/**
 * Admin, Settings as people live it: an administrator on a server where nothing is set up, a person who works in the
 * editor meanwhile, a second administrator, and the servers on which the page only shows.
 *
 * It runs under chromium-settings alone, whose server keeps its settings in a store of its own, sets no model and gives
 * one setting in the environment (playwright.config.ts). Each test starts with nothing saved, whatever ran before it.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { type APIRequestContext, type BrowserContext, expect, type Page, test as base } from "@playwright/test";
import { decodeJwt, SignJWT } from "jose";
import config from "../playwright.config";
import type { SettingsAnswer, SettingsSave } from "../src/lib/settings/answer";
import { startStandInModelServer } from "../tests/helpers/stand-in-model-server";
import { ask, ended, openSample, readsAndSays, turn } from "./helpers/agent-panel";
import { type OwnStudio, startOwnStudio } from "./helpers/studio-server";

/** The environment of the server these tests run against. */
const SERVER: Readonly<Record<string, string>> = (() => {
  const servers = Array.isArray(config.webServer) ? config.webServer : [];
  const { baseURL } = config.projects?.find(({ name }) => name === "chromium-settings")?.use ?? {};
  const env = servers.find(({ url }) => url === baseURL)?.env;
  if (env === undefined) throw new Error("playwright.config.ts has no server for chromium-settings.");
  return env;
})();

interface Account {
  readonly email: string;
  readonly password: string;
}

const ADMIN: Account = { email: SERVER.ADMIN_EMAIL, password: SERVER.ADMIN_PASSWORD };
const USER: Account = { email: SERVER.USER_EMAIL, password: SERVER.USER_PASSWORD };
const SETTINGS = "/api/admin/settings";

/** The routes as the administrator, for what a test needs before it begins. */
interface AdminRoutes {
  save(change: Pick<SettingsSave, "set" | "unset">): Promise<void>;
  /** Takes back every setting an earlier test saved. */
  clear(): Promise<void>;
  addAdministrator(account: Account): Promise<void>;
}

function adminRoutes(request: APIRequestContext, origin: string): AdminRoutes {
  const post = async (route: string, data: unknown): Promise<void> => {
    const answer = await request.post(route, { data, headers: { origin } });
    expect(answer.ok(), await answer.text()).toBe(true);
  };
  const read = async (): Promise<SettingsAnswer> => {
    const answer = await request.get(SETTINGS);
    expect(answer.ok(), await answer.text()).toBe(true);
    return answer.json();
  };
  const save: AdminRoutes["save"] = async (change) => {
    const { record } = await read();
    await post(SETTINGS, { baseVersion: record.version, ...change } satisfies SettingsSave);
  };
  return {
    save,
    clear: async () => {
      const stored = (await read()).settings.filter((row) => row.stored !== null).map(({ name }) => name);
      if (stored.length > 0) await save({ unset: stored });
    },
    addAdministrator: (account) => post("/api/admin/accounts", { ...account, role: "admin" }),
  };
}

const test = base.extend<
  { readonly nothingSaved: void; readonly anotherPerson: () => Promise<Page> },
  { readonly admin: AdminRoutes }
>({
  admin: [
    async ({ playwright }, provide, { project }) => {
      const origin = String(project.use.baseURL);
      const request = await playwright.request.newContext({ baseURL: origin });
      const answer = await request.post("/api/auth/login", { data: ADMIN, headers: { origin } });
      expect(answer.ok(), await answer.text()).toBe(true);
      await provide(adminRoutes(request, origin));
      await request.dispose();
    },
    { scope: "worker" },
  ],
  nothingSaved: [
    async ({ admin }, provide) => {
      await admin.clear();
      await provide();
    },
    { auto: true },
  ],
  /** Opens a browser of its own for one more person. */
  anotherPerson: async ({ browser, baseURL }, provide) => {
    const contexts: BrowserContext[] = [];
    await provide(async () => {
      const context = await browser.newContext({ baseURL });
      contexts.push(context);
      return context.newPage();
    });
    for (const context of contexts) await context.close();
  },
});

/** Fills in the sign-in page that `page` shows. */
async function signIn(page: Page, { email, password }: Account): Promise<void> {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();
}

/** Signs in where the settings page asks for it, and waits until the page shows the settings. */
async function openSettings(page: Page, account: Account): Promise<void> {
  await page.goto("/admin/settings");
  await signIn(page, account);
  await expect(page.getByRole("heading", { name: "All settings" })).toBeVisible({ timeout: 20_000 });
}

const rateLimits = (page: Page) => page.getByRole("form", { name: "Rate limits" });
const fileLimits = (page: Page) => page.getByRole("form", { name: "File limits" });
const uploadLimit = (page: Page) => page.getByRole("textbox", { name: "Largest upload" });
/** The value of a setting and where it comes from, in the table of all settings. */
const listed = (page: Page, name: string) =>
  page
    .getByRole("row")
    .filter({ has: page.getByText(name, { exact: true }) })
    .getByRole("cell");

const SAVED = /Saved\. Version \d+ is in force\./;

type MonacoWindow = { monaco?: { editor: { getEditors(): { setValue(value: string): void }[] } } };

/** Puts `text` into the editor and runs it. */
async function runQuery(page: Page, text: string): Promise<void> {
  await page.waitForFunction(() => (window as unknown as MonacoWindow).monaco?.editor.getEditors()[0] !== undefined);
  await page.evaluate(
    (query) => (window as unknown as MonacoWindow).monaco?.editor.getEditors()[0].setValue(query),
    text,
  );
  await page.getByRole("button", { name: "RUN", exact: true }).click();
}

/** A session as the server signs it, for a sign-in no test can wait for or make. */
function signedSession(claims: Record<string, unknown>, issuedAt: number, lifetime: number): Promise<string> {
  return new SignJWT({ ...claims, signedInAt: issuedAt })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + lifetime)
    .sign(new TextEncoder().encode(SERVER.JWT_SECRET));
}

const now = () => Math.floor(Date.now() / 1000);

test("on the first start an administrator finds what is set, what is missing and what applies", async ({ page }) => {
  await page.goto("/");
  await signIn(page, ADMIN);
  await page.waitForURL("**/admin/overview");
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "All settings" })).toBeVisible({ timeout: 20_000 });

  await expect(page.getByText("Saved here", { exact: true })).toHaveCount(0);
  await expect(uploadLimit(page)).toHaveValue("");
  await expect(uploadLimit(page)).toHaveAccessibleDescription(/Default: 2147483648 bytes/);
  await expect(rateLimits(page).getByRole("button", { name: "Save Rate limits" })).toBeDisabled();

  await page.getByRole("searchbox", { name: "Search settings" }).fill("LLM_");
  await expect(listed(page, "LLM_API_KEY")).toHaveText("Not set");
  await expect(listed(page, "LLM_MODEL")).toHaveText(/Default$/);
  await page.getByRole("searchbox", { name: "Search settings" }).fill("JWT_SECRET");
  await expect(listed(page, "JWT_SECRET")).toHaveText("SetEnvironment");
  await page.getByRole("searchbox", { name: "Search settings" }).fill("");
  const shown = await page.content();
  for (const secret of [SERVER.JWT_SECRET, SERVER.ADMIN_PASSWORD]) expect(shown).not.toContain(secret);
});

test("a limit holds for a person at once, and is taken back just as fast", async ({ page, anotherPerson }) => {
  const person = await anotherPerson();
  await person.goto("/login");
  await signIn(person, USER);
  await person.getByText("Sample (LibreDB)", { exact: true }).first().click();
  await runQuery(person, "prefix users:");
  await expect(person.getByText("Ada").filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });

  await openSettings(page, ADMIN);
  const limit = page.getByRole("textbox", { name: "Database requests", exact: true });
  await limit.fill("1");
  await expect(limit).toHaveAccessibleDescription(/Not saved yet\. 1 request/);
  await limit.press("Enter");
  await expect(rateLimits(page)).toContainText(SAVED);
  await expect(page.getByText(`saved by ${ADMIN.email} on`)).toBeVisible();

  await runQuery(person, "prefix articles:");
  await expect(person.getByText(/Too many requests\. Try again in \d+s\./).first()).toBeVisible();

  await page.getByRole("button", { name: "Use default for Database requests" }).click();
  await expect(rateLimits(page)).toContainText(SAVED);
  await expect(limit).toHaveValue("");
  await runQuery(person, "prefix articles:");
  await expect(person.getByText("Embedded by design").filter({ visible: true }).first()).toBeVisible();
});

test("a value of the environment is locked and names its variable, and the field beside it is free", async ({
  page,
}) => {
  await openSettings(page, ADMIN);
  const download = page.getByRole("textbox", { name: "Largest download" });
  await expect(download).toBeDisabled();
  await expect(download).toHaveValue(SERVER.OBJECT_DOWNLOAD_MAX_BYTES);
  await expect(download).toHaveAccessibleDescription(
    /1048576 bytes.*Set by OBJECT_DOWNLOAD_MAX_BYTES in the environment\./,
  );

  await uploadLimit(page).fill("1024");
  await page.getByRole("button", { name: "Save File limits" }).click();
  await expect(fileLimits(page)).toContainText(SAVED);
  await page.reload();
  await expect(uploadLimit(page)).toHaveValue("1024");
  await expect(uploadLimit(page)).toHaveAccessibleDescription(/1024 bytes/);
  await expect(download).toHaveValue(SERVER.OBJECT_DOWNLOAD_MAX_BYTES);
});

test("a second administrator saves in between, and nobody loses anything", async ({ page, admin, anotherPerson }) => {
  const other: Account = { email: `second-${randomUUID()}@libredb.org`, password: randomUUID() };
  await admin.addAdministrator(other);
  await openSettings(page, ADMIN);
  const second = await anotherPerson();
  await openSettings(second, other);

  await uploadLimit(page).fill("4096");
  const imports = (of: Page) => of.getByRole("textbox", { name: "Connection imports", exact: true });
  await imports(second).fill("25");
  await second.getByRole("button", { name: "Save Rate limits" }).click();
  await expect(rateLimits(second)).toContainText(SAVED);

  await page.getByRole("button", { name: "Save File limits" }).click();
  await expect(fileLimits(page)).toContainText(
    `was saved by ${other.email} while you were typing. Your text is still here: check it and save again.`,
  );
  await expect(uploadLimit(page)).toHaveValue("4096");
  await expect(imports(page)).toHaveValue("25");

  await page.getByRole("button", { name: "Save File limits" }).click();
  await expect(fileLimits(page)).toContainText(SAVED);
  await second.reload();
  await expect(uploadLimit(second)).toHaveValue("4096");
  await expect(imports(second)).toHaveValue("25");
  await expect(second.getByText(`saved by ${ADMIN.email} on`)).toBeVisible();
});

test("a session that ends while something is typed leaves the text, and a new tab signs in again", async ({
  page,
  context,
}) => {
  await openSettings(page, ADMIN);
  await uploadLimit(page).fill("8192");

  // The same session, issued two hours ago for one hour: no test can wait until a session runs out.
  const session = (await context.cookies()).find(({ name }) => name === "auth-token");
  if (session === undefined) throw new Error("The browser holds no session.");
  const value = await signedSession(decodeJwt(session.value), now() - 7200, 3600);
  await context.addCookies([{ ...session, value }]);

  await page.getByRole("button", { name: "Save File limits" }).click();
  await expect(fileLimits(page)).toContainText(
    "Your session has ended. Your text is still here: sign in again in a new tab, then come back and save it.",
  );
  await expect(uploadLimit(page)).toHaveValue("8192");

  const opened = context.waitForEvent("page");
  await fileLimits(page).getByRole("link", { name: "Sign in again in a new tab" }).click();
  const tab = await opened;
  await signIn(tab, ADMIN);
  await expect(tab.getByRole("heading", { name: "All settings" })).toBeVisible({ timeout: 20_000 });
  await expect(uploadLimit(tab)).toHaveValue("");
  await tab.close();

  await expect(uploadLimit(page)).toHaveValue("8192");
  await page.getByRole("button", { name: "Save File limits" }).click();
  await expect(fileLimits(page)).toContainText(SAVED);
});

test("a person without the role sees none of it", async ({ page }) => {
  await page.goto("/admin/settings");
  await signIn(page, USER);
  await page.waitForURL("/");
  await expect(page.getByText("Sample (LibreDB)", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "User menu" }).click();
  await expect(page.getByRole("menuitem", { name: "Logout" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Admin Dashboard" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "All settings" })).toHaveCount(0);
  const answer = await page.evaluate(async (route) => {
    const response = await fetch(route);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }, SETTINGS);
  expect(answer.status).toBe(403);
  expect(Object.keys(answer.body).sort()).toEqual(["code", "error"]);
});

test("the agent answers with the saved model, and its key is shown nowhere", async ({ page, admin }) => {
  const key = randomUUID();
  const model = await startStandInModelServer({ states: "ollama", key });
  try {
    // By the route the page saves with: the page has no card for the model yet.
    const set = { LLM_PROVIDER: "custom", LLM_API_URL: model.baseUrl, LLM_MODEL: model.model, LLM_API_KEY: key };
    await admin.save({ set });
    const answers: Promise<string>[] = [];
    page.on("response", (response) => {
      if (new URL(response.url()).pathname.startsWith("/api/")) {
        // An answer the browser gave up on has no text.
        answers.push(response.text().catch(() => ""));
      }
    });

    await openSettings(page, ADMIN);
    await expect(listed(page, "LLM_API_KEY")).toContainText("SetSaved here");
    await expect(listed(page, "LLM_API_URL")).toContainText(model.baseUrl);
    expect(await page.content()).not.toContain(key);

    model.play(readsAndSays("SELECT count(*) FROM department", "There are nine departments."));
    await page.getByRole("button", { name: "Editor" }).click();
    await openSample(page);
    await ask(page, "How many departments are there?");
    await ended(page, "How many departments are there?");
    await expect(turn(page, "How many departments are there?")).toContainText("There are nine departments.");

    expect(await page.content()).not.toContain(key);
    expect(page.url()).not.toContain(key);
    const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
    expect(kept).not.toContain(key);
    const told = await Promise.all(answers);
    expect(told.some((text) => text.includes("LLM_API_KEY"))).toBe(true);
    expect(told.filter((text) => text.includes(key))).toEqual([]);
  } finally {
    await model.stop();
  }
});

/** The page on a server that saves nothing: every setting is listed, no field can be used, and it says why. */
async function expectOnlyShown(page: Page, reason: string): Promise<void> {
  await expect(page.getByText(reason)).toBeVisible();
  for (const field of [uploadLimit(page), page.getByRole("textbox", { name: "Database requests", exact: true })]) {
    await expect(field).toBeDisabled();
  }
  await expect(page.getByRole("button", { name: "Save File limits" })).toBeDisabled();
  await expect(page.getByRole("link", { name: /^Change it under/ })).toHaveCount(0);
  await expect(listed(page, "JWT_SECRET")).toHaveText("SetEnvironment");
}

test.describe("on a server that saves no settings", () => {
  let studio: OwnStudio | undefined;
  test.afterEach(async () => {
    await studio?.stop();
    studio = undefined;
  });

  test("without a store the page only shows, and says what makes it editable", async ({ page }, testInfo) => {
    studio = await startOwnStudio({ ...SERVER, STORAGE_PROVIDER: "local" }, testInfo.outputPath("local"));
    await page.goto(`${studio.origin}/admin/settings`);
    await signIn(page, ADMIN);
    await expectOnlyShown(
      page,
      "Settings are read-only here because Studio keeps no data on the server. To edit settings on this page, set STORAGE_PROVIDER to sqlite, or to postgres with STORAGE_POSTGRES_URL, keep the data directory on a persistent volume, and restart Studio.",
    );
    await expect(listed(page, "STORAGE_PROVIDER")).toContainText("local");
  });

  test("under governance the page only shows, and says so", async ({ page }, testInfo) => {
    const directory = testInfo.outputPath("governance");
    await mkdir(directory, { recursive: true });
    const keyring = path.join(directory, "keyring.json");
    await writeFile(keyring, JSON.stringify({ version: 1, keys: [randomBytes(32).toString("base64url")] }));
    // Neither the identity provider nor the source answers: Studio starts all the same, and the page needs neither.
    const issuer = "http://127.0.0.1:1/issuer";
    const env = {
      JWT_SECRET: SERVER.JWT_SECRET,
      NEXT_PUBLIC_AUTH_PROVIDER: "oidc",
      OIDC_ISSUER: issuer,
      OIDC_CLIENT_ID: "studio",
      OIDC_CLIENT_SECRET: randomUUID(),
      OIDC_ROLE_CLAIM: "roles",
      OIDC_ADMIN_ROLES: "admin",
      OIDC_USER_ROLES: "user",
      GOVERNANCE_SOURCE: "postgres",
      GOVERNANCE_POSTGRES_URL: "postgresql://studio@127.0.0.1:1/governance?sslmode=disable",
      GOVERNANCE_INSTANCE_ID: "settings-journey",
      GOVERNANCE_ALLOWED_ENGINES: "postgres",
      GOVERNANCE_PRIVATE_KEYS_FILE: keyring,
      STORAGE_POSTGRES_SCHEMA: "studio",
    };
    studio = await startOwnStudio(env, directory);
    // Signed with the key of the server in place of a sign-in at an identity provider.
    const person = { role: "admin", username: ADMIN.email, idpSubject: randomUUID(), idpIssuer: issuer };
    const value = await signedSession(person, now(), 600);
    await page.context().addCookies([{ name: "auth-token", value, url: studio.origin }]);
    await page.goto(`${studio.origin}/admin/settings`);
    await expectOnlyShown(page, "Settings are read-only here while governance is on: GOVERNANCE_SOURCE is set.");
  });
});
