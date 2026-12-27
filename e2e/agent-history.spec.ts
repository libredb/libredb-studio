/** History opens an earlier conversation of the database, which then goes on (#3891). */
import {
  ask,
  box,
  editorValue,
  ended,
  expect,
  lastSent,
  openSample,
  panel,
  SAMPLE,
  says,
  test,
  turn,
} from "./helpers/agent-panel";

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

test("History opens the database of a conversation too, and its query runs there", async ({ page, model }) => {
  const QUESTION = "Which departments does the sample have?";
  const QUERY = "SELECT dept_name FROM department ORDER BY dept_name";
  const SECOND = "Second Database";
  const header = (name: string) => panel(page).getByTitle(name, { exact: true });
  const table = page.getByRole("treeitem", { name: /^department\b/ });
  model.play(says(`These.\n\n\`\`\`sql\n${QUERY}\n\`\`\``));
  await openSample(page);
  await expect(table).toBeVisible({ timeout: 30_000 });
  await ask(page, QUESTION);
  await ended(page, QUESTION);

  await page.getByRole("button", { name: SECOND }).first().click();
  await expect(header(SECOND)).toBeVisible();
  await expect(turn(page, QUESTION)).toHaveCount(0);
  await expect(table).toHaveCount(0);

  await panel(page).getByRole("button", { name: "History" }).click();
  await expect(page.getByText("No conversations about this database yet.")).toBeVisible();
  await page
    .getByRole("button", { name: /^Which departments does the sample have\?/ })
    .first()
    .click();
  await expect(turn(page, QUESTION)).toContainText("These.");
  await expect(table).toBeVisible();
  await expect(header(SAMPLE)).toBeVisible();
  // The server answers a further question only on the conversation's own database.
  await ask(page, "And how many are there?");
  await ended(page, "And how many are there?");

  await turn(page, QUESTION)
    .getByRole("button", { name: /^Open in new tab/ })
    .click();
  await expect.poll(() => editorValue(page)).toBe(QUERY);
  await page.getByRole("button", { name: "RUN", exact: true }).click();
  await expect(page.getByText("Customer Service").first()).toBeVisible({ timeout: 20_000 });
});
