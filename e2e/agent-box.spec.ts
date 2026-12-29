/** The question that is not sent yet (#3891): a change of width keeps it, and it carries the text of the tab. */
import { box, ended, expect, lastSent, openSample, panel, says, test, turn, typeInEditor } from "./helpers/agent-panel";

test("a change of width keeps the typed text, and the sheet gives the focus back", async ({ page }) => {
  await openSample(page);
  await box(page).fill("Which customers spent");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(box(page)).toHaveCount(0);
  const opener = page.getByRole("button", { name: "Ask about this query" });
  await opener.click();
  await expect(page.getByTestId("agent-sheet")).toBeVisible();
  await expect(box(page)).toHaveValue("Which customers spent");
  await box(page).fill("Which customers spent the most?");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("agent-sheet")).toHaveCount(0);
  await expect(opener).toBeFocused();

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(box(page)).toHaveValue("Which customers spent the most?");
});

test("the palette gives the box the focus, and what is attached there is read by the model and named", async ({
  page,
  model,
}) => {
  model.play(says("It reads every department."));
  await openSample(page);
  await typeInEditor(page, "SELECT dept_name FROM department");
  // Inside the editor the keys begin a chord of the editor's own.
  await panel(page).getByRole("button", { name: "History" }).focus();
  await page.keyboard.press("Control+k");
  await page.getByText("Ask the agent", { exact: true }).click();
  await expect(box(page)).toBeFocused();
  await expect(page.getByRole("list", { name: "Attached to your question" })).toHaveCount(0);
  await page.getByRole("button", { name: "Attach Query 1" }).click();
  await expect(page.getByRole("list", { name: "Attached to your question" })).toHaveText("Query 1");
  await expect(box(page)).toBeFocused();
  expect(model.turns).toEqual([]);

  await page.keyboard.type("What does it do?");
  await page.keyboard.press("Enter");
  await ended(page, "What does it do?");
  expect(lastSent(model)).toContain("SELECT dept_name FROM department");
  await expect(turn(page, "What does it do?")).toContainText("with Query 1");
  await expect(page.getByRole("list", { name: "Attached to your question" })).toHaveCount(0);
  await page.reload();
  await expect(turn(page, "What does it do?")).toContainText("with Query 1", { timeout: 30_000 });
});
