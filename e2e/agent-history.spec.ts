/** History opens an earlier conversation of the database, which then goes on (#3891). */
import { ask, box, ended, expect, lastSent, openSample, panel, says, test, turn } from "./helpers/agent-panel";

test("History opens an earlier conversation, and the next question continues it", async ({ page, model }) => {
  model.play(says("Six tables."));
  await openSample(page);
  await ask(page, "How many tables are there?");
  await ended(page, "How many tables are there?");

  await panel(page).getByRole("button", { name: "New" }).click();
  await expect(page.getByRole("article")).toHaveCount(0);
  model.play(says("It is a sample."));
  await ask(page, "What is this for?");
  await ended(page, "What is this for?");
  expect(lastSent(model)).not.toContain("How many tables are there?");

  await panel(page).getByRole("button", { name: "History" }).click();
  await expect(page.getByRole("searchbox", { name: "Find" })).toBeFocused();
  await page
    .getByRole("button", { name: /^How many tables are there\?/ })
    .first()
    .click();
  await expect(turn(page, "How many tables are there?")).toContainText("Six tables.");
  await expect(turn(page, "What is this for?")).toHaveCount(0);
  await expect(box(page)).toBeFocused();

  model.play(says("Salary."));
  await ask(page, "Which one is the largest?");
  await ended(page, "Which one is the largest?");
  await expect(page.getByRole("article")).toHaveCount(2);
  expect(lastSent(model)).toContain("How many tables are there?");
  expect(lastSent(model)).not.toContain("What is this for?");
});
