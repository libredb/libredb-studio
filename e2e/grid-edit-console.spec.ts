/**
 * A row edit applied from the results grid leaves the browser console clean.
 *
 * Every generated UPDATE goes through the server's confirmation gate, which asks about a write before it runs.
 * The editor asks with `"confirmation": "ask-as-result"`, so the gate's ask arrives as a 200 confirmation result and
 * the run is sent again with its token.
 * When that ask was a 428, the browser logged "Failed to load resource: the server responded with a status of 428"
 * for every applied row, a console error no script can stop, and the release smoke asks for none.
 *
 * The edit is made on the zero-config "Sample (Employees)" SQLite connection, whose database is a per-server copy of
 * the packaged sample.
 * Inline editing finds a row's key by its name (`id` or `*_id`), which no sample table has, so the test creates a table
 * of its own with one row; no other spec reads it.
 * The editor runs that CREATE without its safety dialog, so the console read here is the grid edit's and the run's.
 * Login and sample conventions match explain-sqlite.spec.ts.
 *
 * Typing in the cell editor changes the text where the caret is.
 * Each keystroke used to replace the editor's input, whose caret then sat at the end of the value and whose IME
 * composition stayed behind as typed text (#3698).
 */
import { type APIRequestContext, expect, test, type Page } from "@playwright/test";

const SAMPLE_APPEAR_TIMEOUT = 45_000;
/** A table of this run's own, so a retry or a second run starts from its one row as created. */
const TABLE = `e2e_grid_edit_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const CREATE = `CREATE TABLE ${TABLE} AS SELECT 1 AS id, 'before' AS label`;
const STATEMENT = `SELECT id, label FROM ${TABLE} WHERE id = 1`;
const ORIGINAL = "before";

async function loginAsAdmin(page: Page): Promise<void> {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("admin@libredb.org");
  await page.locator('input[type="password"]').fill("test-admin");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("**/admin/overview");
  await page.goto("/");
  await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 15_000 });
}

async function runQuery(page: Page, sql: string): Promise<void> {
  await expect(page.locator(".monaco-editor").first()).toBeVisible({ timeout: 15_000 });
  await page.waitForFunction(
    () =>
      ((window as unknown as { monaco?: { editor: { getEditors(): unknown[] } } }).monaco?.editor.getEditors().length ??
        0) > 0,
  );
  await page.evaluate((query) => {
    const monaco = (window as unknown as { monaco?: { editor: { getEditors(): { setValue(v: string): void }[] } } })
      .monaco;
    if (!monaco) throw new Error("monaco global not found");
    monaco.editor.getEditors()[0].setValue(query);
  }, sql);
  await page.getByRole("button", { name: "RUN", exact: true }).click();
}

/** Runs `sql` and waits for the run's own result. */
async function runAndWait(page: Page, sql: string): Promise<void> {
  const ran = page.waitForResponse(
    async (response) =>
      response.request().postDataJSON()?.sql === sql && response.ok() && !("outcome" in (await response.json())),
    { timeout: 20_000 },
  );
  await runQuery(page, sql);
  await ran;
}

/**
 * Drops `TABLE` through the run route as the signed-in page, its ask answered with the token it carries, so the
 * per-server sample copy keeps no table of this spec's; the editor is not used, since its safety dialog would open.
 */
async function dropTable(request: APIRequestContext, connection: unknown): Promise<void> {
  const sql = `DROP TABLE IF EXISTS ${TABLE}`;
  const asked = await request.post("/api/db/query", { data: { connection, sql, confirmation: "ask-as-result" } });
  expect(asked.status()).toBe(200);
  const answer = (await asked.json()) as { outcome?: string; confirmation?: { token: string } };
  if (answer.outcome !== "confirmation-required") return;
  const dropped = await request.post("/api/db/query", {
    data: { connection, sql, confirmation: { token: answer.confirmation?.token } },
  });
  expect(dropped.status()).toBe(200);
}

/** Turns editing on, changes the one row's label from `from` to `to`, applies it and waits for the re-read row. */
async function editLabel(page: Page, from: string, to: string): Promise<void> {
  await page.getByTitle("Enable inline data editing").click();
  await page.getByText(from, { exact: true }).filter({ visible: true }).first().dblclick();
  const input = page.locator("input:focus");
  await input.fill(to);
  await input.press("Enter");
  await page.getByRole("button", { name: "Apply changes" }).click();
  await expect(page.getByText("1 change", { exact: true })).toBeHidden({ timeout: 20_000 });
  await expect(page.getByText(to, { exact: true }).filter({ visible: true }).first()).toBeVisible({ timeout: 20_000 });
}

test.describe("Results grid row edit", () => {
  test.describe.configure({ timeout: 120_000 });

  test("an applied row edit logs no console error and meets no 4xx answer", async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });
    // Every answer of 400 or more counts, a 429 included: this server raises the query rate limit to 10000 requests a
    // minute (RATE_LIMIT_QUERY_MAX in playwright.config.ts) and this test sends about twenty, so a 429 here is a defect.
    const failedAnswers: string[] = [];
    page.on("response", (response) => {
      if (response.status() >= 400) {
        failedAnswers.push(`${response.status()} ${new URL(response.url()).pathname}`);
      }
    });
    const runBodies: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/api/db/query")) {
        runBodies.push(request.postDataJSON());
      }
    });

    await loginAsAdmin(page);
    const sample = page.locator("text=Sample (Employees)").first();
    await expect(sample).toBeVisible({ timeout: SAMPLE_APPEAR_TIMEOUT });
    await sample.click();
    await runAndWait(page, CREATE);
    try {
      await runQuery(page, STATEMENT);
      await expect(page.getByText(ORIGINAL, { exact: true }).filter({ visible: true }).first()).toBeVisible({
        timeout: 20_000,
      });

      await editLabel(page, ORIGINAL, "after");
    } finally {
      const created = runBodies.find(
        (body): body is { connection: unknown } => (body as { sql?: unknown } | null)?.sql === CREATE,
      );
      if (created !== undefined) await dropTable(page.request, created.connection);
    }

    expect(failedAnswers).toEqual([]);
    expect(consoleErrors).toEqual([]);
    // The gate did ask: the UPDATE was sent asking as a result, then once more with the token it answered.
    const updates = runBodies.filter(
      (body): body is { sql: string; confirmation: unknown } =>
        typeof body === "object" && body !== null && String((body as { sql?: unknown }).sql).startsWith("UPDATE"),
    );
    expect(updates.map((body) => (typeof body.confirmation === "string" ? body.confirmation : "token"))).toEqual([
      "ask-as-result",
      "token",
    ]);
  });

  test("typing in the cell editor inserts at the caret and leaves no composing text behind (#3698)", async ({
    page,
  }) => {
    await loginAsAdmin(page);
    const sample = page.locator("text=Sample (Employees)").first();
    await expect(sample).toBeVisible({ timeout: SAMPLE_APPEAR_TIMEOUT });
    await sample.click();
    const created = page.waitForRequest((request) => request.postDataJSON()?.sql === CREATE);
    await runAndWait(page, CREATE);
    const { connection } = (await created).postDataJSON() as { connection: unknown };
    try {
      await runQuery(page, STATEMENT);
      await expect(page.getByText(ORIGINAL, { exact: true }).filter({ visible: true }).first()).toBeVisible({
        timeout: 20_000,
      });
      await page.getByTitle("Enable inline data editing").click();
      await page.getByText(ORIGINAL, { exact: true }).filter({ visible: true }).first().dblclick();
      const editor = page.locator("input:focus");
      await expect(editor).toHaveValue(ORIGINAL);

      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.type("XY");
      await expect(editor).toHaveValue("beXYfore");

      // A composition through CDP's emulation of an input method: "k", then "ka", committed as one kana.
      // This suite runs Chromium only, which is what a CDP session needs.
      await page.keyboard.press("End");
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", { text: "k", selectionStart: 1, selectionEnd: 1 });
      await cdp.send("Input.imeSetComposition", { text: "ka", selectionStart: 2, selectionEnd: 2 });
      await cdp.send("Input.insertText", { text: "\u304b" });
      await expect(editor).toHaveValue("beXYfore\u304b");

      await page.keyboard.press("Escape");
      await expect(page.getByText(ORIGINAL, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    } finally {
      await dropTable(page.request, connection);
    }
  });
});
