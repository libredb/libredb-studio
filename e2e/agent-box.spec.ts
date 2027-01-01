/**
 * The question that is not sent yet (#3891): a change of width keeps it, and it carries the text of the tab. And the
 * panel around it, hidden and shown.
 */
import {
  ask,
  box,
  ended,
  expect,
  lastSent,
  openSample,
  panel,
  says,
  strip,
  test,
  turn,
  typeInEditor,
  widthOf,
} from "./helpers/agent-panel";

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

test("a hidden panel leaves a strip that says what became of the question, and comes back as it was", async ({
  page,
  model,
}) => {
  model.play(() => ({ text: "Nine.", delayMs: 3_000 }));
  await openSample(page);
  await page.getByRole("separator").last().focus();
  await page.keyboard.press("ArrowLeft");
  const wide = await widthOf(panel(page));
  expect(wide).toBeGreaterThan(400);

  await ask(page, "How many departments?");
  await page.getByRole("button", { name: "Hide the agent" }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => widthOf(strip(page))).toBeLessThan(45);
  await expect(page.getByRole("button", { name: "Show the agent. Working" })).toBeFocused();
  await page.getByRole("button", { name: "Show the agent. Answer ready" }).click({ timeout: 30_000 });
  await ended(page, "How many departments?");
  await expect(page.getByRole("button", { name: "Hide the agent" })).toBeFocused();
  await expect.poll(() => widthOf(panel(page))).toBe(wide);

  await page.keyboard.press("Enter");
  await page.reload();
  await expect(page.getByRole("button", { name: "Show the agent", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(panel(page)).toHaveCount(0);
  // What stays hidden is the panel, whatever the window does.
  await page.setViewportSize({ width: 1900, height: 900 });
  await expect.poll(() => widthOf(strip(page))).toBeLessThan(45);
  await page.keyboard.press("Control+k");
  await page.getByText("Ask the agent", { exact: true }).click();
  await expect(box(page)).toBeFocused();
  await expect.poll(() => widthOf(panel(page))).toBe(400);
  await page.reload();
  await expect(panel(page)).toBeVisible({ timeout: 30_000 });
});

test("the panel is hidden by dragging its edge, and a smaller window alone does not hide it", async ({ page }) => {
  await page.setViewportSize({ width: 1900, height: 900 });
  await openSample(page);
  await expect(panel(page)).toBeVisible();
  const drag = async (to: number) => {
    const edge = await page.getByRole("separator").last().boundingBox();
    if (edge === null) throw new Error("The panel has no edge.");
    await page.mouse.move(edge.x + edge.width / 2, 400);
    await page.mouse.down();
    await page.mouse.move(to, 400, { steps: 8 });
    await page.mouse.up();
  };
  await drag(1590);
  await expect.poll(() => widthOf(panel(page))).toBeLessThan(330);
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(panel(page)).toBeVisible();
  expect(await widthOf(panel(page))).toBeGreaterThanOrEqual(299);

  await drag(995);
  await expect(strip(page)).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
  await drag(600);
  await expect(panel(page)).toBeVisible();
  await expect(strip(page)).toHaveCount(0);
});
