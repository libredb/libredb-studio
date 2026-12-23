/** The first answer with its rows, without a click, and rows the server let go of (#3891). */
import { ask, box, ended, expect, openSample, readsAndSays, says, test, turn } from "./helpers/agent-panel";

const SQL = "SELECT dept_no, dept_name FROM department ORDER BY dept_no";

test("Enter brings the rows with nothing chosen first, and the next question keeps them", async ({ page, model }) => {
  model.play(readsAndSays(SQL, "There are **nine** departments."));
  await openSample(page);
  await ask(page, "Which departments are there?");
  await ended(page, "Which departments are there?");

  // The roles and names a screen reader is given: a log, the question as a heading, a result with a table.
  const first = `
    - article "Which departments are there?":
      - heading "Which departments are there?" [level=3]
      - paragraph:
        - text: There are
        - strong: nine
        - text: departments.
      - group "Result":
        - table:
          - rowgroup:
            - row "dept_no dept_name"
          - rowgroup:
            - row "d001 Marketing"
        - button "Show all 9 rows"
        - button "Query"
  `;
  await expect(page.getByRole("log", { name: "Conversation" })).toMatchAriaSnapshot(first);
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("");

  model.play(says("Marketing comes first."));
  await ask(page, "And the first one?");
  await ended(page, "And the first one?");
  await expect(turn(page, "And the first one?")).toContainText("Marketing comes first.");
  await expect(page.getByRole("log", { name: "Conversation" })).toMatchAriaSnapshot(first);
});

test("rows the server let go of are read again by a press, by the query of the answer", async ({ page, model }) => {
  model.play(readsAndSays(SQL, "There are nine."));
  await openSample(page);
  // What the server answers once it holds the rows of a result no more.
  const released = { status: 410, json: { error: "This result is no longer held.", reason: "released" } };
  await page.route("**/api/agent/runs/*/artifacts/*", (route) => route.fulfill(released));
  await ask(page, "Which departments are there?");
  const answer = turn(page, "Which departments are there?");
  await expect(answer).toContainText("The rows are no longer held.", { timeout: 30_000 });
  await expect(answer.getByRole("table")).toHaveCount(0);

  await answer.getByRole("button", { name: "Read the rows again" }).click();
  await expect(answer.getByRole("cell", { name: "Marketing" })).toBeVisible();
  await expect(answer).toContainText(/Read again at \d\d:\d\d\. They may differ from the answer above\./);
});
