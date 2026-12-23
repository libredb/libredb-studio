/**
 * A query of the agent opens in a tab of its own (#3881): by the button and by the automatic hand-over, also when the tab
 * in front shows the source of an object. No tab that was open changes. Runs only under chromium-agent, whose server's
 * model is the stand-in this file starts; see playwright.config.ts.
 */
import { expect, test, type Page } from "@playwright/test";
import { type StandInModelServer, startStandInModelServer } from "../tests/helpers/stand-in-model-server";

const EMAIL = "admin@libredb.org";
const PASSWORD = "test-admin";

const TYPED = "SELECT typed_and_not_saved";
const SUGGESTED = "SELECT dept_name FROM department";
// Read by the primary key, so its plan is cheap enough for the hand-over to run it.
const ANSWER = "SELECT emp_no, first_name FROM employee WHERE emp_no = 10001";

let model: StandInModelServer;

// One stand-in for the file, so its tests take turns.
test.describe.configure({ mode: "serial", timeout: 120_000 });

test.beforeAll(async () => {
  model = await startStandInModelServer({ port: Number(process.env.E2E_AGENT_MODEL_PORT ?? 3017), states: "ollama" });
});

test.afterAll(async () => {
  await model.stop();
  // The server keeps the window it read for five seconds, and the next file's model states another one.
  await new Promise((resolve) => setTimeout(resolve, 5_500));
});

type MonacoWindow = { monaco?: { editor: { getEditors(): { getValue(): string }[] } } };

const editorValue = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => (window as unknown as MonacoWindow).monaco?.editor.getEditors()[0]?.getValue());

/** Signs in, opens the embedded sample and types a query that is not saved. */
async function openSampleAndType(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator('input[type="email"]').first().fill(EMAIL);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 });
  await page.goto("/");
  const sample = page.getByText("Sample (Employees)").first();
  await expect(sample).toBeVisible({ timeout: 60_000 });
  await sample.click();
  await expect.poll(() => editorValue(page), { timeout: 30_000 }).toBe("");
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.type(TYPED);
  await page.keyboard.press("Escape");
  await expect.poll(() => editorValue(page)).toBe(TYPED);
}

/** Opens the tab that shows how a view of the sample is defined. */
async function openSourceTab(page: Page): Promise<void> {
  await page.getByRole("treeitem", { name: /^Views/ }).click();
  await page.getByRole("treeitem", { name: /current_dept_emp/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "View Source" }).click();
  await expect(page.getByTestId("object-source-view")).toContainText("CREATE VIEW", { timeout: 20_000 });
}

const tab = (page: Page, name: string) => page.getByRole("tab", { name });

async function expectInFront(page: Page, name: string, query: string): Promise<void> {
  await expect(tab(page, name)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => editorValue(page)).toBe(query);
}

/** Types a question and sends it with Enter, once the window has been read and Start is offered. */
async function ask(page: Page, question: string): Promise<void> {
  await page.getByTestId("agent-objective").fill(question);
  await expect(page.getByTestId("agent-start")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("agent-objective").press("Enter");
}

test("Open in new tab leaves the typed text alone and runs nothing, also from a source tab", async ({ page }) => {
  model.play(() => ({ text: `This lists them.\n\n\`\`\`sql\n${SUGGESTED}\n\`\`\`` }));
  await openSampleAndType(page);
  const ran: string[] = [];
  page.on("request", (request) => {
    if (/\/(query|multi-query|handover)$/.test(request.url())) ran.push(request.url());
  });
  await ask(page, "Which departments are there?");
  const open = page.getByTestId("agent-rail-panel").getByRole("button", { name: /^Open in new tab/ });
  await open.click({ timeout: 60_000 });

  await expectInFront(page, "Query 2", SUGGESTED);
  await tab(page, "Query 1").click();
  await expectInFront(page, "Query 1", TYPED);

  await openSourceTab(page);
  await open.click();
  await expectInFront(page, "Query 4", SUGGESTED);
  await expect(page.getByRole("tab")).toHaveCount(4);
  expect(ran).toEqual([]);
});

test("the automatic hand-over reads into its own tab while the person is in another one", async ({ page }) => {
  model.play([
    { toolCalls: [{ name: "run_read_query", arguments: { sql: ANSWER } }] },
    { toolCalls: [{ name: "inspect_plan", arguments: { sql: ANSWER } }] },
    { toolCalls: [{ name: "present_answer", arguments: { artifact: "r1", presentation: { kind: "table" } } }] },
    {
      toolCalls: [
        {
          name: "compose_report",
          arguments: {
            claims: [{ claim: "It is Georgi.", evidence: [{ source: "artifact", correlationId: "r1" }] }],
          },
        },
      ],
    },
    { text: "It is Georgi." },
  ]);
  await openSampleAndType(page);
  await openSourceTab(page);

  // The hand-over waits until the person has gone to another tab.
  const asked = Promise.withResolvers<void>();
  const goOn = Promise.withResolvers<void>();
  await page.route("**/api/agent/runs/*/handover", async (route) => {
    asked.resolve();
    await goOn.promise;
    await route.continue();
  });

  await page.getByTestId("agent-mode-agent").click();
  await page.getByTestId("agent-advanced-toggle").click();
  await page.getByTestId("agent-workflow-data-analysis").click();
  await ask(page, "Who is employee 10001?");
  await page.getByTestId("agent-auto-execute").click();
  await page.getByTestId("agent-consent-open").click();
  await asked.promise;
  await expectInFront(page, "Query 3", ANSWER);

  await tab(page, "Query 1").click();
  await expectInFront(page, "Query 1", TYPED);
  const answered = page.waitForResponse(/\/handover$/);
  goOn.resolve();
  expect((await answered).status()).toBe(200);
  await expect(page.getByText("Georgi", { exact: true })).toHaveCount(0);
  expect(await editorValue(page)).toBe(TYPED);

  await tab(page, "Query 3").click();
  await expect(page.getByText("Georgi", { exact: true })).toBeVisible();

  const history = await page.evaluate(() => localStorage.getItem("libredb_history"));
  expect((JSON.parse(history ?? "[]") as { tabName: string; query: string }[])[0]).toMatchObject({
    tabName: "Query 3",
    query: ANSWER,
  });
});
