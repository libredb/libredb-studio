/**
 * The last answer in a browser (#3882, #3891): it stays when the next question is refused and when the page is
 * reloaded, the conversation goes on from it, and an answer that is being written is found again with Stop.
 */
import { ask, box, ended, expect, lastSent, openSample, says, test, turn } from "./helpers/agent-panel";

test("a refused question and a reload leave the last answer, and the next question continues it", async ({
  page,
  model,
}) => {
  model.play(says("There are six tables."));
  await openSample(page);
  await ask(page, "What is in this database?");
  await ended(page, "What is in this database?");

  const refusal = { status: 503, json: { error: "The model did not answer." } };
  await page.route("**/api/agent/runs", (route) => route.fulfill(refusal), { times: 1 });
  await ask(page, "Which one is the largest?");
  await expect(page.getByRole("alert").filter({ hasText: "The model did not answer." })).toBeVisible();
  await expect(turn(page, "What is in this database?")).toContainText("There are six tables.");
  await expect(box(page)).toHaveValue("Which one is the largest?");

  await page.reload();
  await expect(turn(page, "What is in this database?")).toContainText("There are six tables.", { timeout: 30_000 });
  await expect(box(page)).toHaveValue("Which one is the largest?");

  model.play(says("The largest one is salary."));
  await box(page).press("Enter");
  await ended(page, "Which one is the largest?");
  await expect(turn(page, "Which one is the largest?")).toContainText("The largest one is salary.");
  await expect(page.getByRole("article")).toHaveCount(2);
  expect(lastSent(model)).toContain("What is in this database?");
});

test("a reload while an answer is written shows the text so far, and Stop ends it", async ({ page, model }) => {
  // About a minute of text, which Stop ends.
  model.play(() => ({ text: `The beginning. ${"More words. ".repeat(600)}`, pieceDelayMs: 100 }));
  await openSample(page);
  await ask(page, "Describe every table at length");
  const answer = turn(page, "Describe every table at length");
  await expect(answer).toContainText("The beginning.", { timeout: 30_000 });

  await page.reload();
  await expect(answer).toContainText("The beginning.", { timeout: 30_000 });
  await expect(answer).toHaveAttribute("data-state", "working");
  await page.getByTestId("agent-stop").click();
  await expect(answer).toHaveAttribute("data-state", "stopped", { timeout: 20_000 });
  await expect(answer).toContainText("The beginning.");
  await expect(answer).toContainText("Stopped. Nothing was changed.");
  await expect(page.getByTestId("agent-send")).toBeVisible();
});
