/**
 * A query of the agent opens in a tab of its own (#3881), also when the tab in front shows the source of an object. No
 * tab that was open changes, and nothing runs.
 */
import type { Page } from "@playwright/test";
import { ask, editorValue, ended, expect, openSample, panel, says, test, typeInEditor } from "./helpers/agent-panel";

const TYPED = "SELECT typed_and_not_saved";
const SUGGESTED = "SELECT dept_name FROM department";

const tab = (page: Page, name: string) => page.getByRole("tab", { name });

async function expectInFront(page: Page, name: string, query: string): Promise<void> {
  await expect(tab(page, name)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => editorValue(page)).toBe(query);
}

/** Opens the tab that shows how a view of the sample is defined. */
async function openSourceTab(page: Page): Promise<void> {
  await page.getByRole("treeitem", { name: /^Views/ }).click();
  await page.getByRole("treeitem", { name: /current_dept_emp/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "View Source" }).click();
  await expect(page.getByTestId("object-source-view")).toContainText("CREATE VIEW", { timeout: 20_000 });
}

test("Open in new tab leaves the typed text alone and runs nothing, also from a source tab", async ({
  page,
  model,
}) => {
  model.play(says(`This lists them.\n\n\`\`\`sql\n${SUGGESTED}\n\`\`\``));
  await openSample(page);
  await typeInEditor(page, TYPED);
  const ran: string[] = [];
  page.on("request", (request) => {
    if (/\/(query|multi-query)$/.test(request.url())) ran.push(request.url());
  });
  await page.getByTestId("agent-permission").click();
  await page.getByRole("menuitemradio", { name: /^Only suggests queries/ }).click();
  await ask(page, "Which departments are there?");
  await ended(page, "Which departments are there?");
  await expectInFront(page, "Query 1", TYPED);
  const open = panel(page).getByRole("button", { name: /^Open in new tab/ });
  await open.click();

  await expectInFront(page, "Query 2", SUGGESTED);
  await tab(page, "Query 1").click();
  await expectInFront(page, "Query 1", TYPED);

  await openSourceTab(page);
  await open.click();
  await expectInFront(page, "Query 4", SUGGESTED);
  await expect(page.getByRole("tab")).toHaveCount(4);
  expect(ran).toEqual([]);
});
