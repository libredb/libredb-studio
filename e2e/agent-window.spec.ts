/**
 * What the agent's panel does with the window the model is served with (#3884): under 16,384 tokens nothing can be sent
 * and the panel says why, and once the server serves enough the same page sends. Runs only under chromium-agent, whose
 * server's model is the stand-in this file starts; see playwright.config.ts.
 */
import { expect, test, type Page } from "@playwright/test";
import { type StandInModelServer, startStandInModelServer } from "../tests/helpers/stand-in-model-server";

const EMAIL = "admin@libredb.org";
const PASSWORD = "test-admin";

let model: StandInModelServer;

// One stand-in for the file, so its tests take turns.
test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  model = await startStandInModelServer({ port: Number(process.env.E2E_AGENT_MODEL_PORT ?? 3017), states: "ollama" });
});

test.afterAll(async () => {
  await model.stop();
});

/** Signs in and opens the agent on the embedded sample, with a question in the box. */
async function askOnSample(page: Page, question: string): Promise<void> {
  await page.goto("/login");
  await page.locator('input[type="email"]').first().fill(EMAIL);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
  await page.goto("/");
  const sample = page.getByText("Sample (Employees)").first();
  await expect(sample).toBeVisible({ timeout: 60_000 });
  await sample.click();
  await page.getByTestId("agent-objective").fill(question);
}

/** The server keeps the window it read for five seconds, so the first press after a change may still read the old one. */
async function checkUntilTheNoticeIsGone(page: Page): Promise<void> {
  const check = page.getByTestId("agent-window-check");
  await expect(async () => {
    if (await check.isVisible()) await check.click({ timeout: 1_000 });
    await expect(page.getByTestId("agent-window-notice")).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

test("16,383 tokens cannot send, and 32,768 can, on the same page", async ({ page }) => {
  model.window = 16_383;
  model.play(() => ({ text: "There are six tables in this database." }));
  await askOnSample(page, "What is in this database?");

  const notice = page.getByTestId("agent-window-notice");
  await expect(notice.locator("p").first()).toHaveText(
    "The model server gives this model 16,383 tokens. The agent starts at 16,384 and is tested from 32,768. With 16,383, part of your question can be lost without an error.",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("agent-start")).toBeDisabled();
  await notice.getByText("How to fix it").click();
  await expect(page.getByTestId("agent-window-fix").locator("p")).toHaveText(
    "Set OLLAMA_CONTEXT_LENGTH=32768 on the Ollama server and restart it.",
  );
  expect(model.requests).toEqual([]);

  model.window = 32_768;
  await checkUntilTheNoticeIsGone(page);
  // The button that was pressed is gone, and the focus is on the question it was in the way of.
  await expect(page.getByTestId("agent-objective")).toBeFocused();
  await expect(page.getByTestId("agent-objective")).toHaveValue("What is in this database?");
  await page.getByTestId("agent-mode-planning").click();
  await page.getByTestId("agent-start").click();

  await expect(page.getByText("There are six tables in this database.").first()).toBeVisible({ timeout: 60_000 });
  expect(model.turns.length).toBeGreaterThan(0);
});
