#!/usr/bin/env node
/**
 * The out-of-tree acceptance's browser driver (scripts/out-of-tree-acceptance.ts, the browser step): it drives a
 * running Studio's page on the installed Google Chrome through Playwright's library API, and reports what it saw. It
 * judges nothing: the acceptance judges the report against the fixture's files (`browserProblems`).
 *
 * It holds no name of the fixture and no name of Studio's page. Its one argument is a JSON object:
 *   { "baseUrl": the server's origin,
 *     "screenshot": the file a failure's screenshot is written to, under the run's temporary root,
 *     "studio": the acceptance's `STUDIO.browser`, the accessible names it finds the page's controls by,
 *     "fixture": { "displayName", "connectionName", "folder", "statement" }, the fixture's values it acts on }
 * and the session cookie, `name=value`, comes in the environment variable ACCEPTANCE_SESSION_COOKIE, never on the
 * command line.
 *
 * What it does, each stage a bounded wait (STAGE_TIMEOUT_MS) and every control found by its ARIA role and accessible
 * name: launch Chrome (`channel: "chrome"`, headless; no browser is downloaded) at 1280 by 800, since the result grid
 * is drawn from the md breakpoint up; set the cookie and open the page; open the connection dialog by its New
 * connection button and read the names of its picker's buttons; pick the engine by its display name, give the name
 * box the connection's name alone, press Establish Connection and wait for the dialog to close (a dialog that stays,
 * a caution or a refusal shown in it, fails the save stage with its text; nothing is pressed twice); find the
 * sidebar's row by the connection's name and make it active; in the object tree, expand the first-level item named by
 * the folder and read the second level's names with their `aria-posinset`; give the editor the statement through
 * Monaco's public API (`monaco.editor.getEditors()`) and read its model's language; press RUN, and when the Query
 * Safety Check opens, press its proceed button; and read the result grid's column headers and rows. A column header
 * is read as the list of its non-empty text nodes, each trimmed, in document order (a header shows the column's name
 * and then the type the result declares for it, so its joined text would run the two together); a cell as its text.
 *
 * An accessible name is read as the W3C accessible name computation reads an element named by reference or by its
 * contents, on the public DOM: the texts of the elements its `aria-labelledby` names (each one's `aria-label` when it
 * has one), else its `aria-label`, else its text, with white space collapsed.
 *
 * Output: on success, exactly one line on standard output, a JSON object (`BrowserObservation` in the acceptance):
 * `browser` (Chrome's version), `elapsedMs`, `picker`, `sidebar`, `folders`, `tree` (`{ name, position }` each),
 * `editorLanguage`, `confirmationAsked` and `grid` (`{ columns, rows }`, each column header the list of its texts),
 * and exit 0. A stage that fails writes the
 * page's screenshot to `screenshot`, prints `out-of-tree browser: the <stage> stage failed: <reason>` on standard
 * error, and exits 1. An argument or environment it cannot read is refused on standard error with exit 2. Nothing is
 * written into the repository.
 */
import { chromium } from "@playwright/test";

const STAGE_TIMEOUT_MS = 30_000;
const VIEWPORT = { width: 1280, height: 800 };

/** The driver's input, refused with exit 2 when it is not the JSON object the docblock names. */
function readInput() {
  const refuse = (reason) => {
    process.stderr.write(`out-of-tree browser: ${reason}\n`);
    process.exit(2);
  };
  if (process.argv.length !== 3) refuse("takes exactly one argument, a JSON object");
  let input;
  try {
    input = JSON.parse(process.argv[2]);
  } catch {
    refuse("its argument is not JSON");
  }
  const texts = (value, members) =>
    value !== null &&
    typeof value === "object" &&
    members.every((m) => typeof value[m] === "string" && value[m] !== "");
  if (!texts(input, ["baseUrl", "screenshot"])) refuse("its argument names no baseUrl or screenshot");
  if (!texts(input.studio, ["newConnection", "nameField", "establishConnection", "run", "tree", "proceed"])) {
    refuse("its argument holds no complete studio names");
  }
  if (!texts(input.fixture, ["displayName", "connectionName", "folder", "statement"])) {
    refuse("its argument holds no complete fixture values");
  }
  const cookie = process.env.ACCEPTANCE_SESSION_COOKIE ?? "";
  const separator = cookie.indexOf("=");
  if (separator <= 0 || separator === cookie.length - 1) {
    refuse("ACCEPTANCE_SESSION_COOKIE holds no name=value session cookie");
  }
  return { ...input, cookie: { name: cookie.slice(0, separator), value: cookie.slice(separator + 1) } };
}

/** The accessible names of every element `locator` matches, as the docblock says they are read. */
function accessibleNames(locator) {
  return locator.evaluateAll((elements) => {
    const collapse = (text) => (text ?? "").replace(/\s+/g, " ").trim();
    const own = (element) => element.getAttribute("aria-label") ?? element.textContent;
    return elements.map((element) => {
      const ids = element.getAttribute("aria-labelledby");
      if (ids !== null) {
        const parts = ids.split(/\s+/).map((id) => document.getElementById(id));
        return collapse(
          parts
            .filter((part) => part !== null)
            .map(own)
            .join(" "),
        );
      }
      return collapse(own(element));
    });
  });
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function main() {
  const input = readInput();
  const { studio, fixture } = input;
  const started = Date.now();
  let stage = "launch";
  let browser;
  let page;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true, timeout: STAGE_TIMEOUT_MS });
    const context = await browser.newContext({ viewport: VIEWPORT });
    context.setDefaultTimeout(STAGE_TIMEOUT_MS);
    await context.addCookies([{ name: input.cookie.name, value: input.cookie.value, url: input.baseUrl }]);
    page = await context.newPage();

    stage = "page";
    await page.goto(new URL("/", input.baseUrl).href, { timeout: STAGE_TIMEOUT_MS });
    const newConnection = page.getByRole("button", { name: studio.newConnection, exact: true });
    await newConnection.waitFor();

    stage = "picker";
    await newConnection.click();
    const dialog = page.getByRole("dialog");
    const engine = dialog.getByRole("button", { name: fixture.displayName, exact: true });
    await engine.waitFor();
    const picker = await accessibleNames(dialog.getByRole("group").getByRole("button"));

    stage = "save";
    await engine.click();
    await dialog.getByRole("textbox", { name: studio.nameField, exact: true }).fill(fixture.connectionName);
    await dialog.getByRole("button", { name: studio.establishConnection, exact: true }).click();
    try {
      await dialog.waitFor({ state: "hidden" });
    } catch (error) {
      const shown = (await dialog.textContent({ timeout: 1_000 }).catch(() => null)) ?? "";
      throw new Error(
        `the connection dialog stayed open, showing: ${shown.replace(/\s+/g, " ").trim().slice(0, 1_000)}`,
        {
          cause: error,
        },
      );
    }

    stage = "sidebar";
    const rows = page.getByRole("button", { name: fixture.connectionName });
    await rows.first().waitFor();
    const sidebar = await accessibleNames(rows);
    await rows.first().click();

    stage = "tree";
    const tree = page.getByRole("tree", { name: studio.tree, exact: true });
    const folderName = new RegExp(`^${escapeRegExp(fixture.folder)}(\\s|$)`);
    const folder = tree.getByRole("treeitem", { level: 1, name: folderName });
    await folder.waitFor();
    if ((await folder.getAttribute("aria-expanded")) !== "true") await folder.click();
    const items = tree.getByRole("treeitem", { level: 2 });
    await items.first().waitFor();
    const folders = await accessibleNames(tree.getByRole("treeitem", { level: 1 }));
    const names = await accessibleNames(items);
    const positions = await items.evaluateAll((elements) =>
      elements.map((element) => Number(element.getAttribute("aria-posinset"))),
    );
    const treeItems = names.map((name, index) => ({ name, position: positions[index] }));

    stage = "editor";
    await page.waitForFunction(() => (globalThis.monaco?.editor.getEditors().length ?? 0) > 0, undefined, {
      timeout: STAGE_TIMEOUT_MS,
    });
    const editorLanguage = await page.evaluate((statement) => {
      const editor = globalThis.monaco.editor.getEditors()[0];
      editor.setValue(statement);
      return editor.getModel().getLanguageId();
    }, fixture.statement);

    stage = "run";
    await page.getByRole("button", { name: studio.run, exact: true }).click();
    const safetyCheck = page.getByRole("alertdialog");
    const grid = page.getByRole("grid");
    await safetyCheck.or(grid).first().waitFor();
    const confirmationAsked = await safetyCheck.isVisible();
    if (confirmationAsked) {
      await safetyCheck.getByRole("button", { name: studio.proceed, exact: true }).click();
      await safetyCheck.waitFor({ state: "hidden" });
    }

    stage = "grid";
    await grid.getByRole("gridcell").first().waitFor();
    const read = await grid.evaluate((element) => {
      const text = (cell) => (cell.textContent ?? "").replace(/\s+/g, " ").trim();
      const leaves = (header) => {
        const walker = document.createTreeWalker(header, NodeFilter.SHOW_TEXT);
        const texts = [];
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const leaf = (node.nodeValue ?? "").replace(/\s+/g, " ").trim();
          if (leaf !== "") texts.push(leaf);
        }
        return texts;
      };
      const columns = [...element.querySelectorAll('[role="columnheader"]')]
        .filter((header) => !header.hasAttribute("data-row-detail-header"))
        .map(leaves);
      const rows = [...element.querySelectorAll('[role="row"]')]
        .map((row) => ({ index: Number(row.getAttribute("aria-rowindex")), row }))
        .filter(({ row }) => row.querySelector('[role="gridcell"]') !== null)
        .sort((a, b) => a.index - b.index)
        .map(({ row }) => [...row.querySelectorAll('[role="gridcell"]')].map(text));
      return { columns, rows };
    });

    const observation = {
      browser: browser.version(),
      elapsedMs: Date.now() - started,
      picker,
      sidebar,
      folders,
      tree: treeItems,
      editorLanguage,
      confirmationAsked,
      grid: read,
    };
    process.stdout.write(`${JSON.stringify(observation)}\n`);
  } catch (error) {
    let shot = "no page to capture";
    if (page !== undefined) {
      shot = await page
        .screenshot({ path: input.screenshot, fullPage: true, timeout: 10_000 })
        .then(() => `screenshot ${input.screenshot}`)
        .catch((failure) => `no screenshot: ${failure.message}`);
    }
    // Playwright's message carries its call log, which names the lookup that timed out: kept, on one line.
    const reason = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 2_000);
    process.stderr.write(`out-of-tree browser: the ${stage} stage failed: ${reason} (${shot})\n`);
    process.exitCode = 1;
  } finally {
    if (browser !== undefined) await browser.close();
  }
}

await main();
