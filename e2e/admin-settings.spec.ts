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
import {
  type APIRequestContext,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test as base,
} from "@playwright/test";
import { decodeJwt, SignJWT } from "jose";
import config from "../playwright.config";
import type { SettingsAnswer, SettingsSave } from "../src/lib/settings/answer";
import { type StandInModelServer, startStandInModelServer } from "../tests/helpers/stand-in-model-server";
import { ask, ended, openSample, panel, readsAndSays, strip, turn } from "./helpers/agent-panel";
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
  { readonly nothingSaved: void; readonly anotherPerson: (origin?: string) => Promise<Page> },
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
  /** Opens a browser of its own for one more person, on the server at `origin` where that is another one. */
  anotherPerson: async ({ browser, baseURL }, provide) => {
    const contexts: BrowserContext[] = [];
    await provide(async (origin = baseURL) => {
      const context = await browser.newContext({ baseURL: origin });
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
const modelCard = (page: Page) => page.getByRole("form", { name: "AI model" });
const agentCard = (page: Page) => page.getByRole("form", { name: "Agent", exact: true });
const address = (page: Page) => page.getByRole("textbox", { name: "API address" });
const modelName = (page: Page) => page.getByRole("textbox", { name: "Model", exact: true });
/** The field of the key has no role, as every field that hides its text. */
const keyField = (page: Page) => page.getByLabel("API key", { exact: true });
const agentSwitch = (page: Page) => page.getByRole("combobox", { name: "Agent", exact: true });
const mcpCard = (page: Page) => page.getByRole("form", { name: "MCP", exact: true });
const mcpAddress = (page: Page) => page.getByRole("textbox", { name: "MCP address" });
const tokenLabel = (page: Page) => page.getByRole("textbox", { name: "Token label" });
const turnOnMcp = (page: Page) => page.getByRole("button", { name: "Turn on MCP" });
const uploadLimit = (page: Page) => page.getByRole("textbox", { name: "Largest upload" });
/** The line under the heading of the page: which version is in force, and who saved it. */
const savedLast = (page: Page) => page.getByText(/^Version \d+, saved by /);
/** The value of a setting and where it comes from, in the table of all settings. */
const listed = (page: Page, name: string) =>
  page
    .getByRole("row")
    .filter({ has: page.getByText(name, { exact: true }) })
    .getByRole("cell");

const SAVED = /Saved\. Version (\d+) is in force\./;

/** Saves a card and answers the version that is in force then. */
async function saveCard(card: Locator): Promise<number> {
  await card.getByRole("button", { name: /^Save / }).click();
  await expect(card).toContainText(SAVED);
  return Number(SAVED.exec(await card.innerText())?.[1]);
}

async function choose(field: Locator, option: string): Promise<void> {
  await field.click();
  await field.page().getByRole("option", { name: option, exact: true }).click();
}

const testConnection = (page: Page) => modelCard(page).getByRole("button", { name: "Test connection" }).click();

/** What an MCP client of a person's own is told when it asks at `address` for the tools. */
async function askForTools(address: string, token: string): Promise<{ status: number; body: string }> {
  const response = await fetch(address, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  return { status: response.status, body: await response.text() };
}

/** Asks the agent about the sample, and waits for the answer that `model` gives after a query. */
async function askAboutSample(page: Page, model: StandInModelServer): Promise<void> {
  const question = "How many departments are there?";
  model.play(readsAndSays("SELECT count(*) FROM department", "There are nine departments."));
  await openSample(page);
  await ask(page, question);
  await ended(page, question);
  await expect(turn(page, question)).toContainText("There are nine departments.");
}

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
  await expect(listed(page, "LLM_API_KEY")).toHaveText("Not setChange it under AI model");
  await expect(listed(page, "LLM_MODEL")).toHaveText(/DefaultChange it under AI model$/);
  await page.getByRole("searchbox", { name: "Search settings" }).fill("JWT_SECRET");
  await expect(listed(page, "JWT_SECRET")).toHaveText("SetEnvironment");
  await page.getByRole("searchbox", { name: "Search settings" }).fill("");
  const shown = await page.content();
  for (const secret of [SERVER.JWT_SECRET, SERVER.ADMIN_PASSWORD]) expect(shown).not.toContain(secret);
});

test("without a model an administrator finds the agent hidden, with the way to set one, and a user finds none", async ({
  page,
  anotherPerson,
}) => {
  const person = await anotherPerson();
  const told = person.waitForResponse((response) => response.url().endsWith("/api/agent/config") && response.ok());
  await person.goto("/login");
  await signIn(person, USER);
  await (await told).finished();
  await expect(person.getByText("Sample (LibreDB)", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await expect(strip(person)).toHaveCount(0);
  await expect(panel(person)).toHaveCount(0);

  await openSettings(page, ADMIN);
  await page.getByRole("button", { name: "Editor" }).click();
  await page.waitForURL("/");
  await expect(strip(page)).toBeVisible({ timeout: 20_000 });
  await expect(panel(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Show the agent" }).click();
  await expect(panel(page)).toContainText("No model is set up on this server.");
  await expect(panel(page)).toContainText("No AI provider is chosen. An administrator chooses one on Admin, Settings");
  await expect(panel(page)).not.toContainText("Gemini");
  await page.getByRole("link", { name: "Set up a model" }).click();
  await page.waitForURL("**/admin/settings");
  await expect(modelCard(page)).toBeVisible({ timeout: 20_000 });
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
  await expect(savedLast(page)).toContainText(`saved by ${ADMIN.email} on`);

  await runQuery(person, "prefix articles:");
  await expect(person.getByText(/Too many requests\. Try again in \d+s\./).first()).toBeVisible();

  await page.getByRole("button", { name: "Use default for Database requests" }).click();
  await expect(limit).toBeFocused();
  await saveCard(rateLimits(page));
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
  await saveCard(fileLimits(page));
  await page.reload();
  await expect(uploadLimit(page)).toHaveValue("1024");
  await expect(uploadLimit(page)).toHaveAccessibleDescription(/1024 bytes/);
  await expect(download).toHaveValue(SERVER.OBJECT_DOWNLOAD_MAX_BYTES);

  // A copy of it waits behind the variable until somebody removes it.
  await page.getByRole("button", { name: "Copy to Studio: File limits" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Copy to Studio" }).click();
  const held = "Studio holds the same value. It is used once OBJECT_DOWNLOAD_MAX_BYTES is gone from the environment.";
  await expect(fileLimits(page)).toContainText(held);
  await expect(download).toBeDisabled();
  await page.getByRole("button", { name: "Remove it: the saved value of Largest download" }).click();
  await expect(fileLimits(page)).toContainText(SAVED);
  await expect(fileLimits(page)).not.toContainText(held);
});

test("a second administrator changes the address while the first types a model, and nobody loses anything", async ({
  page,
  admin,
  anotherPerson,
}) => {
  const other: Account = { email: `second-${randomUUID()}@libredb.org`, password: randomUUID() };
  await admin.addAdministrator(other);
  await openSettings(page, ADMIN);
  const second = await anotherPerson();
  await openSettings(second, other);

  await modelName(page).fill("typed-meanwhile");
  await address(second).fill("http://127.0.0.1:1/v1");
  const version = await saveCard(modelCard(second));

  await testConnection(page);
  await expect(modelCard(page)).toContainText(`Nothing was tested: the stored settings are at version ${version} now.`);
  await page.getByRole("button", { name: "Save AI model" }).click();
  await expect(modelCard(page)).toContainText(
    `Version ${version} was saved by ${other.email} while you were typing. Your text is still here: check it and save again.`,
  );
  await expect(modelName(page)).toHaveValue("typed-meanwhile");
  await expect(address(page)).toHaveValue("http://127.0.0.1:1/v1");

  await saveCard(modelCard(page));
  await second.reload();
  await expect(modelName(second)).toHaveValue("typed-meanwhile");
  await expect(address(second)).toHaveValue("http://127.0.0.1:1/v1");
  await expect(savedLast(second)).toContainText(`saved by ${ADMIN.email} on`);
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
  await tab.waitForLoadState();
  await signIn(tab, ADMIN);
  await expect(tab.getByRole("heading", { name: "All settings" })).toBeVisible({ timeout: 20_000 });
  await expect(uploadLimit(tab)).toHaveValue("");
  await tab.close();

  await expect(uploadLimit(page)).toHaveValue("8192");
  await saveCard(fileLimits(page));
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

test("an old sign-in keeps closed what a key or a token is bound to, and nothing else", async ({
  page,
  context,
  admin,
}) => {
  await openSettings(page, ADMIN);
  const session = (await context.cookies()).find(({ name }) => name === "auth-token");
  if (session === undefined) throw new Error("The browser holds no session.");
  // The same session, signed in 11 minutes ago.
  const value = await signedSession(decodeJwt(session.value), now() - 660, 3600);
  await context.addCookies([{ ...session, value }]);
  await page.reload();

  const needsSignIn = "Changing the key, the provider or the address needs a sign-in from the last 10 minutes.";
  await expect(modelCard(page)).toContainText(needsSignIn);
  await expect(mcpCard(page)).toContainText(
    "Changing the address or the label needs a sign-in from the last 10 minutes.",
  );
  const provider = page.getByRole("combobox", { name: "Model provider" });
  const guarded = [provider, address(page), keyField(page), mcpAddress(page), tokenLabel(page)];
  for (const field of guarded) await expect(field).toBeDisabled();
  await modelName(page).fill("any-model");
  await saveCard(modelCard(page));
  await uploadLimit(page).fill("2048");
  await saveCard(fileLimits(page));

  await expect(turnOnMcp(page)).toBeDisabled();
  await expect(turnOnMcp(page)).toHaveAccessibleDescription(
    /Turning it on now also saves the address or the label, which needs that sign-in\./,
  );
  // With both stored, turning it on saves neither.
  const url = `${new URL(page.url()).origin}/api/mcp`;
  await admin.save({ set: { LIBREDB_MCP_URL: url, LIBREDB_MCP_TOKEN_LABEL: `label-${randomUUID()}` } });
  await page.reload();
  await turnOnMcp(page).click();
  await expect(mcpCard(page)).toContainText(`Ready. Clients connect to ${url}.`);
  await page.getByRole("button", { name: "Turn off MCP" }).click();
  await expect(mcpCard(page)).toContainText("MCP is off.");

  await modelCard(page).getByRole("button", { name: "Sign in again" }).click();
  await signIn(page, ADMIN);
  await expect(page.getByRole("heading", { name: "All settings" })).toBeVisible({ timeout: 20_000 });
  for (const field of guarded) await expect(field).toBeEnabled();
  await expect(modelCard(page)).not.toContainText(needsSignIn);
});

test.describe("with a model that asks for a key", () => {
  let key: string;
  let model: StandInModelServer;
  test.beforeEach(async () => {
    key = randomUUID();
    model = await startStandInModelServer({ states: "ollama", key });
  });
  test.afterEach(() => model.stop());

  test("a model, the agent and MCP are set up and changed, and the key is shown nowhere", async ({
    page,
    anotherPerson,
  }) => {
    test.setTimeout(90_000);
    const answers: Promise<string>[] = [];
    page.on("response", (response) => {
      if (new URL(response.url()).pathname.startsWith("/api/")) {
        // An answer the browser gave up on has no text.
        answers.push(response.text().catch(() => ""));
      }
    });
    const expectNoKey = async () => {
      expect(await page.content()).not.toContain(key);
      expect(page.url()).not.toContain(key);
      const kept = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
      expect(kept).not.toContain(key);
    };
    const ready = `Set up. Studio asks ${model.model} at an OpenAI-compatible server.`;
    const card = modelCard(page);
    const history = page.getByRole("region", { name: "History" });
    const line = (version: number) =>
      history.getByRole("listitem").filter({ has: page.getByText(`Version ${version}`, { exact: true }) });

    const person = await anotherPerson();

    await test.step("the model is tested before it is saved", async () => {
      await openSettings(page, ADMIN);
      await expect(card).toContainText("Gemini API key is required.");
      await expect(agentCard(page)).toContainText("The agent does not run, because the AI model is not ready.");
      await choose(page.getByRole("combobox", { name: "Model provider" }), "OpenAI-compatible server (custom)");
      await address(page).fill(model.baseUrl);
      await modelName(page).fill(model.model);

      await keyField(page).fill(randomUUID());
      await testConnection(page);
      await expect(card).toContainText(
        "The server refused the key (HTTP 401). Check the key, and that it may use this model.",
      );
      // What the server itself says to a wrong key.
      await expect(card).not.toContainText("Incorrect API key provided");
      await keyField(page).fill(key);
      await testConnection(page);
      await expect(card).toContainText(
        "The model works: it answered piece by piece and called the tool it was offered. Nothing is saved yet.",
      );
      await expect(card).not.toContainText(ready);

      await saveCard(card);
      await expect(card).toContainText(ready);
      await expect(keyField(page)).toHaveValue("");
      await expect(keyField(page)).toHaveAccessibleDescription(/A key is saved\. It is never shown\./);
      await expect(agentCard(page)).toContainText("On. People can ask the agent about the operator's connections");
      await expect(listed(page, "LLM_API_KEY")).toContainText("SetSaved here");
      await expectNoKey();
    });

    await test.step("the agent answers with it", async () => {
      await page.getByRole("button", { name: "Editor" }).click();
      await page.waitForURL("/");
      await askAboutSample(page, model);
      await expectNoKey();
    });

    await test.step("the agent is switched off for everybody, and on again", async () => {
      await person.goto("/login");
      await signIn(person, USER);
      await expect(panel(person)).toBeVisible({ timeout: 20_000 });
      const load = async () => {
        const told = person.waitForResponse((response) => response.url().endsWith("/api/agent/config"));
        await person.reload();
        await (await told).finished();
        await expect(person.getByText("Sample (LibreDB)", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
      };

      await page.goto("/admin/settings");
      await choose(agentSwitch(page), "Off");
      await expect(agentSwitch(page)).toHaveAccessibleDescription(/Once saved, a question under way ends/);
      const off = await saveCard(agentCard(page));
      await expect(agentCard(page)).toContainText("The agent is off. Choose On and save to turn it on.");
      await expect(line(off)).toContainText(`Saved by ${ADMIN.email} on`);
      await expect(line(off)).toContainText("AgentLIBREDB_AGENT_ENABLED");
      await load();
      await expect(panel(person)).toHaveCount(0);

      await choose(agentSwitch(page), "Default: On");
      await saveCard(agentCard(page));
      await load();
      await expect(panel(person)).toBeVisible();
    });

    const first = await test.step("MCP is turned on, and a new label ends the tokens made before", async () => {
      const mcp = mcpCard(page);
      const suggested = `${new URL(page.url()).origin}/api/mcp`;
      await expect(mcp).toContainText("MCP is off.");
      await expect(mcpAddress(page)).toHaveValue("");
      await expect(mcpAddress(page)).toHaveAccessibleDescription(
        new RegExp(`Suggested: ${suggested}, the address in your browser\\. Turn on takes it`),
      );
      await expect(mcp).not.toContainText("Not saved yet.");
      await expect(mcp.getByRole("button", { name: "Save MCP" })).toBeDisabled();
      await turnOnMcp(page).click();
      await expect(mcp).toContainText(SAVED);
      await expect(mcp).toContainText(`Ready. Clients connect to ${suggested}.`);
      await expect(mcpAddress(page)).toHaveValue(suggested);
      await expect(tokenLabel(page)).toHaveValue(/^studio-\d{4}-\d{2}-\d{2}-[a-z0-9]{4}$/);

      await person.goto("/settings/mcp");
      await person.getByRole("button", { name: "Create token" }).click();
      const token = await person.getByTestId("mcp-token-value").innerText();
      const tools = await askForTools(suggested, token);
      expect(tools.status, tools.body).toBe(200);
      expect(tools.body).toContain("list_connections");

      await tokenLabel(page).fill(`label-${randomUUID()}`);
      await mcp.getByRole("button", { name: "Save MCP" }).click();
      const dialog = page.getByRole("alertdialog", { name: "End every MCP token?" });
      await expect(dialog).toContainText("Every MCP token made so far stops working. Change it?");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(tokenLabel(page)).toHaveAccessibleDescription(/Not saved yet\./);
      expect((await askForTools(suggested, token)).status).toBe(200);
      await mcp.getByRole("button", { name: "Save MCP" }).click();
      await dialog.getByRole("button", { name: "Change it" }).click();
      await expect(mcp).toContainText(SAVED);
      expect((await askForTools(suggested, token)).status).toBe(401);

      await mcp.getByRole("button", { name: "Turn off MCP" }).click();
      await expect(mcp).toContainText("MCP is off.");
      await expect(mcp).toContainText(SAVED);
      return Number(SAVED.exec(await mcp.innerText())?.[1]);
    });

    await test.step("another address needs the key again", async () => {
      await address(page).fill(model.baseUrl.replace("127.0.0.1", "localhost"));
      await expect(keyField(page)).toHaveAccessibleDescription(
        /The saved key was typed for another address\. Type it again\. Saving removes the saved key\./,
      );
      await keyField(page).fill(key);
      const moved = await saveCard(card);
      await expect(line(moved)).toContainText("In force");
      await expect(line(moved)).toContainText("API addressLLM_API_URL");
      await expectNoKey();
    });

    await test.step("going back to the first address takes the key with it", async () => {
      await page.getByRole("button", { name: `Go back to version ${first}`, exact: true }).click();
      const dialog = page.getByRole("alertdialog", { name: `Go back to version ${first}?` });
      await expect(dialog).toContainText(
        "Going back removes the saved key of the AI model: it was typed for another provider or address. Type it again afterwards.",
      );
      await expect(dialog.getByRole("list", { name: "Changed settings" }).getByRole("listitem")).toHaveCount(1);
      await expect(dialog.getByRole("listitem")).toContainText(model.baseUrl);
      await dialog.getByRole("button", { name: `Go back to version ${first}` }).click();
      await expect(history).toContainText(
        new RegExp(`Version \\d+ is in force, with the values of version ${first}\\.`),
      );
      await expect(history).toContainText(`Went back to version ${first} by ${ADMIN.email} on`);

      await expect(address(page)).toHaveValue(model.baseUrl);
      await testConnection(page);
      await expect(card).toContainText(
        "The server asks for a key (HTTP 401), and none is set for this address. Set the key and test again.",
      );
    });

    await test.step("a version that holds what is stored offers nothing", async () => {
      await page.getByRole("button", { name: `Go back to version ${first}`, exact: true }).click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("This version holds what is stored now.");
      await expect(dialog.getByRole("button")).toHaveText(["Close"]);
      await dialog.getByRole("button", { name: "Close" }).click();
      await expectNoKey();
    });

    const told = await Promise.all(answers);
    expect(told.some((text) => text.includes("LLM_API_KEY"))).toBe(true);
    expect(told.filter((text) => text.includes(key))).toEqual([]);
  });

  test("a model of the environment is copied into Studio, and works once its lines are gone", async ({
    anotherPerson,
  }, testInfo) => {
    const directory = testInfo.outputPath("copy");
    const lines = { LLM_PROVIDER: "custom", LLM_API_URL: model.baseUrl, LLM_MODEL: model.model, LLM_API_KEY: key };
    const before = await startOwnStudio({ ...SERVER, ...lines }, directory);
    try {
      const page = await anotherPerson(before.origin);
      await openSettings(page, ADMIN);
      await expect(keyField(page)).toBeDisabled();
      const steps = page.getByRole("region", { name: "From the environment into Studio" });
      await expect(steps.getByRole("list", { name: "Lines to copy first" })).toContainText("LLM_API_KEY");
      await steps.getByRole("button", { name: "Copy all to Studio" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Copy to Studio" }).click();
      await expect(steps).toContainText(
        /Version \d+ holds what you copied\. Nothing changed by it: go on with the lines that can go\./,
      );
      await expect(steps).toContainText("Delete LLM_API_KEY first, or together with LLM_PROVIDER and LLM_API_URL.");
      await expect(steps.getByRole("list", { name: "Lines to copy first" })).toHaveCount(0);
      expect(await page.content()).not.toContain(key);
    } finally {
      await before.stop();
    }

    const after = await startOwnStudio(SERVER, directory);
    try {
      const page = await anotherPerson(after.origin);
      await openSettings(page, ADMIN);
      await expect(address(page)).toBeEnabled();
      await expect(address(page)).toHaveValue(model.baseUrl);
      await expect(listed(page, "LLM_API_KEY")).toContainText("SetSaved here");
      await askAboutSample(page, model);
    } finally {
      await after.stop();
    }
  });
});

/** The page on a server that saves nothing: every setting is listed, no field can be used, and it says why. */
async function expectOnlyShown(page: Page, reason: string): Promise<void> {
  await expect(page.getByText(reason)).toBeVisible();
  for (const field of [uploadLimit(page), modelName(page), keyField(page), agentSwitch(page), tokenLabel(page)]) {
    await expect(field).toBeDisabled();
  }
  await expect(page.getByRole("button", { name: "Save File limits" })).toBeDisabled();
  await expect(page.getByRole("link", { name: /^Change it under/ })).toHaveCount(0);
  await expect(listed(page, "JWT_SECRET")).toHaveText("SetEnvironment");
}

test.describe("on a server that saves no settings", () => {
  let studio: OwnStudio | undefined;
  let model: StandInModelServer | undefined;
  test.afterEach(async () => {
    await studio?.stop();
    await model?.stop();
    studio = undefined;
    model = undefined;
  });

  test("without a store the page only shows, and says what makes it editable", async ({ page }, testInfo) => {
    model = await startStandInModelServer();
    const lines = { LLM_PROVIDER: "custom", LLM_API_URL: model.baseUrl, LLM_MODEL: model.model };
    studio = await startOwnStudio({ ...SERVER, ...lines, STORAGE_PROVIDER: "local" }, testInfo.outputPath("local"));
    await page.goto(`${studio.origin}/admin/settings`);
    await signIn(page, ADMIN);
    await expectOnlyShown(
      page,
      "Settings are read-only here because Studio keeps no data on the server. To edit settings on this page, set STORAGE_PROVIDER to sqlite or libredb, or to postgres with STORAGE_POSTGRES_URL, keep the data directory on a persistent volume, and restart Studio.",
    );
    await expect(listed(page, "STORAGE_PROVIDER")).toContainText("local");
    await expect(turnOnMcp(page)).toBeDisabled();
    // The model that is in use can be tested all the same.
    await testConnection(page);
    await expect(modelCard(page)).toContainText("The model works:");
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
      // Governance refuses a password, and the empty values keep out one the environment of the suite or a .env has.
      ADMIN_PASSWORD: "",
      USER_PASSWORD: "",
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
    await expect(mcpCard(page)).toContainText("this version of Studio does not run MCP under governance");
    await expect(turnOnMcp(page)).toHaveCount(0);
  });
});
