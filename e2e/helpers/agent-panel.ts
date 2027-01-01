/**
 * What the agent's specs share (#3891): one stand-in model server and one signed-in state for all of them, and the
 * steps a person takes in the panel. They run only under chromium-agent, one worker, whose server asks this stand-in;
 * see playwright.config.ts.
 */
import { type BrowserContextOptions, expect, type Locator, type Page, test as base } from "@playwright/test";
import {
  type StandInModelServer,
  type StandInReply,
  startStandInModelServer,
} from "../../tests/helpers/stand-in-model-server";

type SignedIn = Exclude<BrowserContextOptions["storageState"], string | undefined>;

export const SAMPLE = "Sample (Employees)";
export const ROOM = 32_768;

export const test = base.extend<
  { readonly roomForAll: void },
  { readonly model: StandInModelServer; readonly signedIn: SignedIn }
>({
  model: [
    // Playwright reads what a fixture needs out of this pattern, and this one needs nothing.
    // oxlint-disable-next-line eslint/no-empty-pattern
    async ({}, provide) => {
      const port = Number(process.env.E2E_AGENT_MODEL_PORT ?? 3017);
      const model = await startStandInModelServer({ port, states: "ollama", window: ROOM });
      await provide(model);
      await model.stop();
    },
    { scope: "worker" },
  ],
  signedIn: [
    async ({ playwright }, provide, { project }) => {
      const { baseURL } = project.use;
      const request = await playwright.request.newContext({ baseURL });
      // The account of playwright.config.ts.
      const answer = await request.post("/api/auth/login", {
        data: { email: "admin@libredb.org", password: "test-admin" },
        headers: { origin: String(baseURL) },
      });
      expect(answer.ok(), await answer.text()).toBe(true);
      await provide(await request.storageState());
      await request.dispose();
    },
    { scope: "worker" },
  ],
  storageState: ({ signedIn }, provide) => provide(signedIn),
  roomForAll: [
    async ({ model }, provide) => {
      model.window = ROOM;
      await provide();
    },
    { auto: true },
  ],
});

/** Opens Studio on the embedded sample, which the server seeds a moment after it started. */
export async function openSample(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByText(SAMPLE).first().click({ timeout: 60_000 });
}

export const panel = (page: Page) => page.getByTestId("agent-panel");
export const box = (page: Page) => page.getByTestId("agent-box");
/** What stands at the edge of the window in the place of a hidden panel. */
export const strip = (page: Page) => page.getByTestId("agent-strip");
/** How wide an element is, in whole pixels. */
export const widthOf = async (element: Locator): Promise<number> =>
  Math.round((await element.boundingBox())?.width ?? 0);
/** A question with its answer, which is headed by the question. */
export const turn = (page: Page, question: string) => page.getByRole("article", { name: question, exact: true });

/** Types a question and sends it with Enter, once the last answer has ended. */
export async function ask(page: Page, question: string): Promise<void> {
  await expect(page.getByTestId("agent-send")).toBeVisible();
  await box(page).fill(question);
  await box(page).press("Enter");
}

/** Waits until a question is answered. */
export async function ended(page: Page, question: string): Promise<void> {
  await expect(turn(page, question)).toHaveAttribute("data-state", "answered", { timeout: 30_000 });
}

/** What the model was sent with its newest turn. */
export const lastSent = (model: StandInModelServer): string =>
  model.turns
    .at(-1)
    ?.messages.map(({ text }) => text)
    .join("\n") ?? "";

/** A model that says this, as often as it is asked. */
export const says = (text: string) => (): StandInReply => ({ text });

/** A model that runs this query and then says this. */
export function readsAndSays(sql: string, text: string): () => StandInReply {
  let read = false;
  return () => {
    if (read) return { text };
    read = true;
    return { toolCalls: [{ name: "run_read_query", arguments: { sql } }] };
  };
}

type MonacoWindow = { monaco?: { editor: { getEditors(): { getValue(): string }[] } } };

export const editorValue = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => (window as unknown as MonacoWindow).monaco?.editor.getEditors()[0]?.getValue());

/** Types into the empty tab of the editor. */
export async function typeInEditor(page: Page, text: string): Promise<void> {
  await expect.poll(() => editorValue(page), { timeout: 30_000 }).toBe("");
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.type(text);
  await page.keyboard.press("Escape");
  await expect.poll(() => editorValue(page)).toBe(text);
}

export { expect };

/** Opens the tab that shows how a view of the sample is defined. */
export async function openSourceTab(page: Page): Promise<void> {
  await page.getByRole("treeitem", { name: /^Views/ }).click();
  await page.getByRole("treeitem", { name: /current_dept_emp/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "View Source" }).click();
  await expect(page.getByTestId("object-source-view")).toContainText("CREATE VIEW", { timeout: 20_000 });
}
