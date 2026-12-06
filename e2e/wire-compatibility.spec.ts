import { test, expect, type Locator } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";

/**
 * Gate 5 for issue #424 Phase 0.
 *
 * The compatibility hint is only useful if it reaches the browser, and the unit
 * tests cannot show that: they render the component in isolation, so they would
 * still pass if the hint were never mounted in the connection dialog. This spec
 * asserts the served catalog, rendered inside the real dialog, in a real browser.
 *
 * MySQL and PostgreSQL are served from their provider packages, so their relatives
 * are the `compatibility` rows each manifest declares, rendered with "(tested on
 * <version>)" and the relative's notes as a list, and with no tier, since a package
 * states none. The notes list is now the overclaim guard of #424: a relative with
 * reduced support (StarRocks, CockroachDB, Materialize, RisingWave) must never be
 * presented as though it worked fully, so the spec asserts that each one's notes
 * list is visible with the limitation sentence its manifest states. The words are
 * literals copied from the manifests (packages/provider-mysql/libredb-provider.json
 * and packages/provider-postgres/libredb-provider.json), since a spec may not
 * import a package, and a manifest edit that drops one fails here.
 */
/**
 * A reduced-support relative of a package engine: its name with the version its manifest tested, and its notes list
 * visible with the limitation sentence the manifest states.
 */
async function expectLimitation(hint: Locator, product: string, tested: string, sentence: string): Promise<void> {
  await expect(hint).toContainText(`${product} (tested on ${tested})`);
  const notes = hint.getByTestId(`wire-compat-notes-${product}`);
  await expect(notes).toBeVisible();
  await expect(notes).toContainText(sentence);
}

test.describe("Wire compatibility hint", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.locator('input[type="email"]').fill("user@libredb.org");
    await page.locator('input[type="password"]').fill("test-user");
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("/");
    await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 10000 });

    await openConnectionDialog(page);
    await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });
  });

  test("MySQL names MariaDB, so a MariaDB user knows which button to press", async ({ page }) => {
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByText("MySQL", { exact: true }).click();

    const hint = dialog.getByTestId("wire-compat-hint");
    await expect(hint).toBeVisible();
    // The version is what makes the claim dated rather than open-ended.
    await expect(hint).toContainText("MariaDB (tested on 12.3.2-MariaDB-ubu2404)");
    await expect(hint).toContainText("Apache Doris (tested on 4.1.3-rc02-7126cf65d96)");
    // A package states no tier, so no relative renders a tier suffix.
    await expect(hint.locator('[data-testid^="wire-compat-tier-"]')).toHaveCount(0);
    // StarRocks has reduced support, so its notes list must say what is missing beside its name:
    // a bare name beside a fully working one would read as parity.
    await expectLimitation(
      hint,
      "StarRocks",
      "3.3.22-753696f",
      "The health request and the active-session panel are unavailable: StarRocks has no information_schema.PROCESSLIST.",
    );
    // Databend is no MySQL-wire relative: it ships as its own `databend` type-id over the HTTP query API,
    // so the MySQL hint must not name it as a relative too.
    await expect(hint).not.toContainText("Databend");
  });

  test("PostgreSQL lists what its reduced-support relatives are missing instead of bare names", async ({ page }) => {
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByText("PostgreSQL", { exact: true }).click();

    const hint = dialog.getByTestId("wire-compat-hint");
    await expect(hint).toBeVisible();
    await expect(hint.locator('[data-testid^="wire-compat-tier-"]')).toHaveCount(0);
    await expectLimitation(
      hint,
      "CockroachDB",
      "26.2.6",
      "The overview loads with connections, size and uptime marked unavailable rather than failing: pg_postmaster_start_time(), pg_size_pretty() and pg_tablespace_location() do not exist there.",
    );
    await expectLimitation(
      hint,
      "Materialize",
      "26.40.0",
      "Foreign keys and primary keys are empty because Materialize has neither: CREATE TABLE refuses both, and pg_constraint holds no row for a user table.",
    );
    await expectLimitation(
      hint,
      "RisingWave",
      "3.0.4",
      "Row counts and sizes are blank rather than zero: neither pg_class.reltuples nor pg_total_relation_size() exists, and an unmeasured number is shown as absent rather than as 0.",
    );
    // QuestDB must NOT appear here (#424, probed 2026-08-26 and refused a row): it speaks the
    // PostgreSQL wire protocol and a statement answers through the provider, but the editor
    // cannot run anything - `SELECT pg_backend_pid()` precedes every run with a queryId and
    // QuestDB has no such function. This hint is a claim a user acts on, so the absence is
    // asserted rather than left to whoever next reads the manifest.
    await expect(hint).not.toContainText("QuestDB");
    // ParadeDB and OrioleDB both answered every surface (#424, probed 2026-08-27).
    await expect(hint).toContainText("ParadeDB (tested on 0.25.4)");
    await expect(hint).toContainText("OrioleDB (tested on beta16)");
  });

  test("Redis names Garnet beside the three relatives it already had", async ({ page }) => {
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByText("Redis", { exact: true }).click();

    const hint = dialog.getByTestId("wire-compat-hint");
    await expect(hint).toBeVisible();
    await expect(hint).toContainText("Garnet");
    // Redis is served from its provider package too, which states no tier, so no tier suffix is
    // rendered for any relative - asserting the absence keeps this test honest about which claim is made.
    await expect(hint).toContainText("Valkey");
    await expect(hint.getByTestId("wire-compat-tier-Garnet")).toHaveCount(0);
  });

  test("SQLite shows no hint at all: it has no wire protocol to be compatible with", async ({ page }) => {
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByText("SQLite", { exact: true }).click();

    await expect(dialog.getByTestId("wire-compat-hint")).toHaveCount(0);
  });
});
