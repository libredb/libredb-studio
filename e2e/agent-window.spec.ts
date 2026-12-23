/**
 * What the agent's panel does with the window the model is served with (#3884): under 16,384 tokens nothing can be sent
 * and the panel says why, and once the server serves enough the same page sends.
 */
import { ask, box, ended, expect, openSample, ROOM, says, test } from "./helpers/agent-panel";

test("16,383 tokens cannot send, and 32,768 can and says nothing, on the same page", async ({ page, model }) => {
  model.window = 16_383;
  model.play(says("There are six tables in this database."));
  const notice = page.getByTestId("agent-window-notice");
  // The server keeps the window it read for five seconds, so the first page may still be told the one before.
  await expect(async () => {
    await openSample(page);
    await expect(notice).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(notice).toContainText(
    "The model server gives this model 16,383 tokens. The agent starts at 16,384 and is tested from 32,768. With 16,383, part of your question can be lost without an error.",
  );
  await notice.getByRole("button", { name: "How to fix it" }).click();
  await expect(notice).toContainText("Set OLLAMA_CONTEXT_LENGTH=32768 on the Ollama server and restart it.");
  await box(page).fill("What is in this database?");
  await box(page).press("Enter");
  await expect(page.getByTestId("agent-send")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByRole("article")).toHaveCount(0);

  model.window = ROOM;
  const check = notice.getByRole("button", { name: "Check again" });
  await expect(async () => {
    if (await check.isVisible()) await check.click({ timeout: 1_000 });
    await expect(notice).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  // The button that was pressed is gone, and the focus is on the question it was in the way of.
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("What is in this database?");
  expect(model.requests).toEqual([]);

  await ask(page, "What is in this database?");
  await ended(page, "What is in this database?");
  expect(model.turns.length).toBeGreaterThan(0);
});
