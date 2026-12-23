/**
 * The last answer in a browser (#3882): it stays when the next question is refused and when the page is reloaded, the
 * conversation goes on from it, and a run that was working is found again with Stop. Runs only under chromium-agent,
 * whose server's model is the stand-in this file starts; see playwright.config.ts.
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
  // The server keeps the window it read for five seconds, and the next file's model states another one.
  await new Promise((resolve) => setTimeout(resolve, 5_500));
});

/** Signs in and opens the agent on the embedded sample. */
async function openAgent(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator('input[type="email"]').first().fill(EMAIL);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
  await page.goto("/");
  const sample = page.getByText("Sample (Employees)").first();
  await expect(sample).toBeVisible({ timeout: 60_000 });
  await sample.click();
}

/** Types a question and sends it with Enter, once the window has been read and Start is offered. */
async function ask(page: Page, question: string): Promise<void> {
  await page.getByTestId("agent-objective").fill(question);
  await expect(page.getByTestId("agent-start")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("agent-objective").press("Enter");
}

const answer = (page: Page, text: string) => page.getByTestId("agent-rail-panel").getByText(text).first();

test("a refused question and a reload leave the last answer, and the next question continues it", async ({ page }) => {
  model.play(() => ({ text: "There are six tables." }));
  await openAgent(page);
  await ask(page, "What is in this database?");
  await expect(answer(page, "There are six tables.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("agent-run-status")).toHaveText("succeeded");

  const refusal = { status: 503, json: { error: "The model did not answer." } };
  await page.route("**/api/agent/runs", (route) => route.fulfill(refusal), { times: 1 });
  await ask(page, "Which one is the largest?");
  await expect(page.getByTestId("agent-error")).toHaveText("The model did not answer.");
  await expect(answer(page, "There are six tables.")).toBeVisible();
  await expect(page.getByTestId("agent-objective")).toHaveValue("Which one is the largest?");
  await expect(page.getByTestId("agent-thread-ended")).toHaveCount(0);

  await page.reload();
  await expect(answer(page, "There are six tables.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("agent-thread-ended")).toHaveCount(0);

  model.play(() => ({ text: "The largest one is salary." }));
  await ask(page, "Which one is the largest?");
  await expect(answer(page, "The largest one is salary.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("agent-thread-steps")).toContainText("What is in this database?");
  expect(
    model.turns
      .at(-1)
      ?.messages.map(({ text }) => text)
      .join("\n"),
  ).toContain("What is in this database?");
});

test("a reload while a run works finds the run again, and Stop ends it", async ({ page }) => {
  // About twelve seconds of text: long enough for the reload, and Stop takes effect when the turn is over.
  model.play(() => ({ text: "word ".repeat(340), pieceDelayMs: 100 }));
  await openAgent(page);
  await ask(page, "Describe every table at length");
  await expect(page.getByTestId("agent-stop")).toBeVisible({ timeout: 60_000 });

  await page.reload();

  await expect(page.getByTestId("agent-objective-summary")).toContainText("Describe every table at length", {
    timeout: 60_000,
  });
  await page.getByTestId("agent-stop").click();
  await expect(page.getByTestId("agent-run-status")).toHaveText("cancelled", { timeout: 60_000 });
});
