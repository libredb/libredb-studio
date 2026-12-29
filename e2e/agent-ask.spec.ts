/**
 * From the editor into the conversation and back (#3892), in the real editor: a selection that is asked about and
 * replaced, and a failed query that the agent repairs. Both by mouse and by keyboard only, each as one step of Undo.
 */
import type { Page } from "@playwright/test";
import {
  box,
  editorValue,
  ended,
  expect,
  openSample,
  openSourceTab,
  panel,
  says,
  test,
  turn,
} from "./helpers/agent-panel";

const BROKEN = "SELECT dept_nme FROM department";
const FIXED = "SELECT dept_name FROM department";
const TEXT = `SELECT 1;\n${BROKEN};\nSELECT 3;`;
const REPAIRED = `SELECT 1;\n${FIXED};\nSELECT 3;`;
const fenced = (query: string) => `The column is called dept_name.\n\n\`\`\`sql\n${query}\n\`\`\``;

type MonacoWindow = { monaco: { editor: { getEditors(): { setValue(text: string): void; focus(): void }[] } } };

async function openWith(page: Page, text: string): Promise<void> {
  await openSample(page);
  await expect.poll(() => editorValue(page), { timeout: 30_000 }).toBe("");
  // The page listens to the editor a moment after the editor is there, and a text written before that is not heard.
  await expect(async () => {
    await page.evaluate((value) => {
      const [editor] = (window as unknown as MonacoWindow).monaco.editor.getEditors();
      editor.setValue(value);
      editor.focus();
    }, text);
    await expect(page.getByRole("button", { name: "Attach Query 1" })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}

const chip = (page: Page, place: string) => panel(page).getByRole("button", { name: `Remove ${place}` });
const replace = (page: Page) => panel(page).getByRole("button", { name: /^Replace / });
const focused = (page: Page) =>
  page.evaluate(() => {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element?.textContent ?? "";
  });

/** Presses `key` until what has the focus reads `label`, and then Enter. */
async function pressUntil(page: Page, key: string, label: string): Promise<void> {
  for (let step = 0; step < 60; step += 1) {
    await page.keyboard.press(key);
    if ((await focused(page)).trim() === label) {
      await page.keyboard.press("Enter");
      return;
    }
  }
  throw new Error(`${key} never reached ${label}`);
}

async function expectReplaced(page: Page): Promise<void> {
  await expect.poll(() => editorValue(page)).toBe(REPAIRED);
  await expect(page.getByText("Replaced in Query 1. Undo brings the old text back.")).toBeVisible();
  await expect(replace(page)).toHaveCount(0);
  // The focus is in the editor already.
  await page.keyboard.press("ControlOrMeta+Z");
  await expect.poll(() => editorValue(page)).toBe(TEXT);
  await expect(replace(page)).toBeVisible();
}

test("a selection is asked about and replaced by mouse, and one keystroke takes the button away", async ({
  page,
  model,
}) => {
  model.play(says(fenced("dept_name")));
  await openWith(page, TEXT);
  await page.locator(".view-lines").getByText("dept_nme").first().dblclick();
  await page.getByRole("button", { name: "Ask about selection" }).click();
  await expect(chip(page, "Query 1, line 2")).toBeVisible();
  await expect(box(page)).toBeFocused();
  await page.keyboard.type("What is it called?");
  await page.getByTestId("agent-send").click();
  await ended(page, "What is it called?");
  await expect(turn(page, "What is it called?")).toContainText("with Query 1, line 2");

  await replace(page).click();
  await expectReplaced(page);
  await page.keyboard.type("x");
  await expect(replace(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Z");
  await expect(replace(page)).toHaveText("Replace selection");
});

test("a selection is asked about and replaced by keyboard", async ({ page, model }) => {
  model.play(says(fenced(`${FIXED};`)));
  await openWith(page, TEXT);
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+End");
  await expect(page.getByRole("button", { name: "Attach Query 1, line 2" })).toBeVisible();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Run Query" })).toBeVisible();
  await pressUntil(page, "ArrowDown", "Ask about selection");
  await expect(box(page)).toBeFocused();
  await expect(chip(page, "Query 1, line 2")).toBeVisible();
  await page.keyboard.type("Repair it");
  await page.keyboard.press("Enter");
  await ended(page, "Repair it");
  await expect(replace(page)).toBeVisible();
  await pressUntil(page, "Shift+Tab", "Replace selection");
  await expectReplaced(page);
});

test("a failed query is repaired by mouse, and only that query of the tab is replaced", async ({ page, model }) => {
  model.play(says(fenced(FIXED)));
  await openWith(page, TEXT);
  await page.locator(".view-lines").getByText("dept_nme").first().click();
  await page.getByRole("button", { name: "RUN", exact: true }).click();
  await page.getByRole("button", { name: "Fix with agent" }).click();
  await ended(page, "Fix this error.");
  await expect(turn(page, "Fix this error.")).toContainText("with the error in Query 1, line 2");
  await replace(page).click();
  await expectReplaced(page);
});

test("a failed query is repaired by keyboard", async ({ page, model }) => {
  model.play(says(fenced(FIXED)));
  await openWith(page, TEXT);
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByRole("button", { name: "Fix with agent" })).toBeVisible();
  // The editor keeps Tab for itself until this key gives it back.
  await page.keyboard.press("Control+M");
  await pressUntil(page, "Tab", "Fix with agent");
  await ended(page, "Fix this error.");
  await expect(replace(page)).toBeVisible();
  await expect(box(page)).toBeFocused();
  await pressUntil(page, "Shift+Tab", "Replace my query");
  await expectReplaced(page);
});

test("its tab comes to the front first, from another query and from the source of an object", async ({
  page,
  model,
}) => {
  model.play(says(fenced(FIXED)));
  await openWith(page, BROKEN);
  await page.getByRole("button", { name: "Attach Query 1" }).click();
  await expect(box(page)).toBeFocused();
  await page.keyboard.type("Repair it");
  await page.keyboard.press("Enter");
  await ended(page, "Repair it");

  await page.keyboard.press("ControlOrMeta+Shift+X");
  await expect(page.getByRole("tab", { name: "Query 2" })).toHaveAttribute("aria-selected", "true");
  await replace(page).click();
  await expect(page.getByRole("tab", { name: "Query 1" })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => editorValue(page)).toBe(FIXED);
  await page.keyboard.press("ControlOrMeta+Z");
  await expect.poll(() => editorValue(page)).toBe(BROKEN);

  await openSourceTab(page);
  await replace(page).click();
  await expect(page.getByRole("tab", { name: "Query 1" })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => editorValue(page)).toBe(FIXED);
  await page.keyboard.press("ControlOrMeta+Z");
  await expect.poll(() => editorValue(page)).toBe(BROKEN);
});

test("on a phone: the sheet from the editor, a control of the results, attach, replace, and Undo at once", async ({
  page,
  model,
}) => {
  model.play(says(fenced(FIXED)));
  await openWith(page, TEXT);
  await page.setViewportSize({ width: 390, height: 844 });
  const sheet = page.getByTestId("agent-sheet");
  await page.getByRole("button", { name: "Ask about this query" }).click();
  await expect(chip(page, "Query 1")).toBeVisible();
  await chip(page, "Query 1").click();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await page.locator(".view-lines").getByText("SELECT 1").first().click();
  await page.getByRole("button", { name: "RUN", exact: true }).click();
  await page.getByRole("button", { name: "Ask about this result" }).click();
  await expect(chip(page, "the result of Query 1")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await page.locator(".view-lines").getByText("dept_nme").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  await page.getByRole("button", { name: "Attach Query 1, line 2" }).click();
  await expect(box(page)).toBeFocused();
  await page.keyboard.type("Repair it");
  await page.getByTestId("agent-send").click();
  await ended(page, "Repair it");
  // The tree is under the sheet now, and the editor is out of view.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Schema", exact: true }).click();
  await expect(page.locator(".view-lines")).toBeHidden();
  await page.getByRole("button", { name: "Agent", exact: true }).click();
  await replace(page).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".view-lines")).toBeVisible();
  await expect.poll(() => editorValue(page)).toBe(REPAIRED);
  await page.keyboard.press("ControlOrMeta+Z");
  await expect.poll(() => editorValue(page)).toBe(TEXT);
});
