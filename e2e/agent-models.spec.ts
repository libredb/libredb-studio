/**
 * The supported models, asked in the panel a person uses instead of through the API (#3891).
 *
 * The figures in `docs/llms/` came from runs opened over HTTP. "The agent works with this model" and "a person gets an
 * answer out of this model in the product" are two claims, and this file measures the second: it signs in, opens the
 * embedded sample, types a question, presses Enter and waits for the answer on the screen.
 *
 * It asks whichever model the server is configured with, because the product has no picker. The loop over the models is
 * `scripts/agent-model-e2e.sh`, which sets the model, restarts the server and runs this file once for each.
 */
import { expect, test, type Page } from "@playwright/test";
import { ask, openSample, turn } from "./helpers/agent-panel";

/** Long by design: a suggested query of the slowest model took 195 seconds when it was measured. */
const ANSWER_TIMEOUT_MS = 300_000;

/*
  Only on request: it needs a local model server with the weights, which CI has not. `scripts/agent-model-e2e.sh` sets the
  variable, and nothing else does.
*/
const ENABLED = process.env.AGENT_MODEL_E2E === "1";

const EMAIL = process.env.E2E_EMAIL ?? "admin@libredb.org";
const PASSWORD = process.env.E2E_PASSWORD ?? "";

/** The questions the API was measured with. */
const QUESTIONS = [
  "What tables are in this database and how do they relate to each other?",
  "Why is the employee listing query slow?",
  "Where is this database's data incomplete or surprising?",
  "What is currently happening on this database?",
  "Which part of the company costs us the most in salary?",
] as const;

async function signIn(page: Page): Promise<void> {
  await page.goto("/login");
  // The page has more than one field of each type.
  await page.locator('input[type="email"]').first().fill(EMAIL);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
}

/** Asks one question and holds the answer to the bar of the runs behind `docs/llms/`: the goal verifier's "answered". */
async function expectAnswer(page: Page, question: string): Promise<void> {
  const taken = page.waitForResponse(
    (response) => response.url().endsWith("/api/agent/runs") && response.request().method() === "POST",
    { timeout: 60_000 },
  );
  await ask(page, question);
  const { runId } = (await (await taken).json()) as { runId: string };
  await expect(turn(page, question)).not.toHaveAttribute("data-state", "working", { timeout: ANSWER_TIMEOUT_MS });

  const told = await page.request.get(`/api/agent/runs/${runId}`);
  const { record } = (await told.json()) as {
    record: { events: { kind: string; goalVerdict?: { unmet?: string[] } }[] };
  };
  const unmet = record.events.find(({ kind }) => kind === "run-finished")?.goalVerdict?.unmet ?? [];
  // Which bar was missed stands in the failure.
  await expect(turn(page, question), `unmet: ${unmet.join(", ") || "-"}`).toHaveAttribute("data-state", "answered");
}

test.describe("a model, asked in the panel", () => {
  test.skip(!ENABLED, "set AGENT_MODEL_E2E=1 with a local model server to drive this");

  /*
    Not `serial`, which leaves out every test after the first that fails: a model that misses one question is still asked
    the others. One server has one model, so the script runs them with `--workers=1`.
  */
  test.describe.configure({ timeout: ANSWER_TIMEOUT_MS + 120_000 });

  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await openSample(page);
  });

  for (const question of QUESTIONS) {
    test(`it reads and answers: ${question}`, ({ page }) => expectAnswer(page, question));
  }

  test("it suggests a query, or says why it cannot", async ({ page }) => {
    await page.getByTestId("agent-permission").click();
    await page.getByRole("menuitemradio", { name: /^Only suggests queries/ }).click();
    await expectAnswer(page, QUESTIONS[0]);
  });
});
