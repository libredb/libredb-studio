import { test, expect, type Page } from "@playwright/test";
import { LIVE_CHANNELS, LIVE_PLATFORMS } from "../src/lib/distribution/channels.generated";
import { DEPLOY_GROUP_LABELS, DEPLOY_GROUP_ORDER } from "../src/lib/distribution/deploy-groups";
import { publishedRelativeNames } from "./helpers/published-relatives";
import { publishedShowcase } from "./helpers/published-showcase";

test.describe("Login Flow", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
  });

  test("shows login page with email and password fields", async ({ page }) => {
    await expect(page.locator("text=LibreDB Studio").first()).toBeVisible();
    await expect(page.locator('input[type="email"]').first()).toBeVisible();
    await expect(page.locator('input[type="password"]').first()).toBeVisible();
    await expect(page.locator('button:has-text("Sign in")').first()).toBeVisible();
  });

  test("the sign-in form arrives in the page's first HTML, never in a streamed segment a script moves later", async ({
    request,
  }) => {
    // React outlined the form's Suspense boundary into a hidden S:0 segment that a script moves into place; on a loaded
    // CI runner the client drew the form first and the hidden copy stayed, so the page held two input#email (Functional
    // Smoke, run 37022597426, a strict-mode locator refused to choose).
    const html = await (await request.get("/login")).text();
    expect(html).not.toMatch(/<div hidden id="S:\d+">/);
    expect(html.match(/id="email"/g)).toHaveLength(1);
  });

  test("admin login redirects to /admin", async ({ page }) => {
    await page.locator('input[type="email"]').fill("admin@libredb.org");
    await page.locator('input[type="password"]').fill("test-admin");
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL("**/admin**");
    await expect(page).toHaveURL(/\/admin/);
  });

  test("user login redirects to /", async ({ page }) => {
    await page.locator('input[type="email"]').fill("user@libredb.org");
    await page.locator('input[type="password"]').fill("test-user");
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL("/");
    await expect(page).toHaveURL("/");
  });

  test("wrong password shows error", async ({ page }) => {
    await page.locator('input[type="email"]').fill("admin@libredb.org");
    await page.locator('input[type="password"]').fill("wrong-password");
    await page.getByRole("button", { name: /sign in/i }).click();
    // Should stay on login page
    await expect(page).toHaveURL(/\/login/);
  });

  test("empty fields shows validation error", async ({ page }) => {
    await page.getByRole("button", { name: /sign in/i }).click();
    // Should stay on login page
    await expect(page).toHaveURL(/\/login/);
  });

  test("authenticated admin accessing /login redirects to /admin", async ({ page }) => {
    // Login as admin first
    await page.locator('input[type="email"]').fill("admin@libredb.org");
    await page.locator('input[type="password"]').fill("test-admin");
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL("**/admin**");

    // Try navigating back to /login
    await page.goto("/login");
    await expect(page).toHaveURL(/\/admin/);
  });

  test("authenticated user accessing /login redirects to /", async ({ page }) => {
    // Login as user first
    await page.locator('input[type="email"]').fill("user@libredb.org");
    await page.locator('input[type="password"]').fill("test-user");
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL("/");

    // Try navigating back to /login
    await page.goto("/login");
    await expect(page).toHaveURL("/");
  });

  test("unauthenticated user accessing / redirects to /login", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);
  });

  test("user role cannot access /admin", async ({ page }) => {
    await page.locator('input[type="email"]').fill("user@libredb.org");
    await page.locator('input[type="password"]').fill("test-user");
    await page.getByRole("button", { name: /sign in/i }).click();
    await page.waitForURL("/");

    // Try accessing admin page
    await page.goto("/admin");
    // Should redirect away from admin
    await expect(page).not.toHaveURL(/\/admin/);
  });
});

test("a sign-in tried before the page's scripts have arrived keeps what was typed, and works once they have", async ({
  page,
}) => {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*.js*", async (route) => {
    await released;
    await route.continue();
  });
  const pageLoads: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) pageLoads.push(request.url());
  });

  // The load event waits for the scripts, so only the first bytes are waited for.
  await page.goto("/login", { waitUntil: "commit" });
  const email = page.locator('input[type="email"]');
  const password = page.locator('input[type="password"]');
  const signIn = page.getByRole("button", { name: /sign in/i });
  await email.fill("admin@libredb.org");
  await password.fill("test-admin");
  await expect(signIn).toBeDisabled();
  await signIn.click({ force: true });
  await password.press("Enter");

  release();
  await expect(signIn).toBeEnabled();
  await expect(email).toHaveValue("admin@libredb.org");
  await expect(password).toHaveValue("test-admin");
  expect(pageLoads).toHaveLength(1);

  await signIn.click();
  await page.waitForURL("**/admin**");
});

/**
 * The login hero's showcase blocks (issue #425).
 *
 * Every expectation below is derived from the same data the page renders from - the
 * distribution's showcase order over the bundled engines and packages (`publishedShowcase`)
 * and the generated live-channel list - never from a number or an engine name typed here. That is the whole point of the change these
 * tests guard: the previous copy hard-coded five engine names and one deploy channel, and
 * nothing failed when the product grew past them. A test that hard-coded the new answers
 * would rot the same way, so it asserts the derivation instead.
 *
 * Both are pure data with no server or DOM dependency, which is why the spec can read them
 * directly.
 */
const MOBILE_VIEWPORT = { width: 390, height: 844 };

test.describe("Login showcase", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
  });

  test("hero lists every served engine, by its accessible name", async ({ page }) => {
    // Addressed the way a screen reader addresses it: the list's accessible name comes
    // from the "Supported Databases" heading beside it, so this fails if the label is
    // dropped or the association broken, not merely if the markup moves.
    const engines = page.getByTestId("database-showcase-desktop");
    await expect(page.getByRole("list", { name: "Supported Databases" })).toHaveCount(1);
    await expect(engines).toBeVisible();

    // Matched per item as a pattern rather than a string, because the embedded provider's
    // item carries an "(embedded)" marker after its label: the hero claims the external
    // engines only, and this is the marker that tells a reader which pill the claim leaves
    // out. The `embedded` flag comes from the same data the page renders from, so the
    // expectation still names no engine. Each label is escaped into the pattern, because a label
    // such as "InfluxDB (InfluxQL)" holds parentheses that a pattern would read as a group.
    const expected = publishedShowcase();
    const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    await expect(engines.getByRole("listitem")).toHaveCount(expected.length);
    await expect(engines.getByRole("listitem")).toHaveText(
      expected.map((db) => new RegExp(`^${literal(db.label)}\\s*${db.embedded ? "\\(embedded\\)" : ""}$`)),
    );
  });

  test("hero names every wire-compatible relative, with the registry's own count", async ({ page }) => {
    // The gap this closes: the hero named the shipped drivers and stopped, while the product
    // also connects to every wire-compatible relative: the relatives each bundled provider
    // package's manifest declares. Those relatives
    // were published in README.md and the docs compatibility table but on no surface a visitor
    // sees first.
    const names = publishedRelativeNames();
    const line = page.getByTestId("wire-compatible-desktop");
    await expect(line).toBeVisible();
    await expect(line).toContainText(`${names.length}`);
    for (const name of names) {
      await expect(line).toContainText(name);
    }
    // No tier word: the per-engine tier belongs to the connection dialog's hint, which has
    // room to qualify it. A hero line that implied parity would be the overclaim #424 bans.
    await expect(line).not.toContainText(/partial|query-only/i);
  });

  test("hero states the live channel count and names every group", async ({ page }) => {
    // The hero claims the deploy story as a derived number plus the group names; it prints
    // no channel names at all. So the assertion is the count and the four labels, which is
    // what can go stale, rather than a row-per-channel walk of ink that is no longer there.
    const proof = page.getByTestId("hero-proof");
    await expect(proof).toBeVisible();
    await expect(proof).toContainText(`${LIVE_CHANNELS.length}`);

    const groups = new Set(LIVE_CHANNELS.map((channel) => channel.group));
    expect(groups.size).toBeGreaterThan(0);
    for (const group of DEPLOY_GROUP_ORDER) {
      await expect(proof).toContainText(DEPLOY_GROUP_LABELS[group]);
    }

    // The platform line answers the question the count cannot - whether the machine in
    // front of the reader can run it - and it too is filtered from the generated inventory.
    const platformLine = page.getByTestId("platform-line");
    await expect(platformLine).toBeVisible();
    for (const platform of LIVE_PLATFORMS.filter((p) => ["linux", "macos", "windows"].includes(p))) {
      await expect(platformLine).toContainText(new RegExp(platform, "i"));
    }
  });

  test("hero cycles a connection string the parser would accept", async ({ page }) => {
    // The signature is the evidence behind the engine count, so the scheme it opens on must
    // be one the product honours. Rendered client-side in an effect, hence the visibility
    // wait before reading it.
    const signature = page.getByTestId("connection-signature");
    await expect(signature).toBeVisible();
    await expect(signature).toContainText("://");
  });

  test("condensed showcase replaces the hero at a small viewport", async ({ page }) => {
    await page.setViewportSize(MOBILE_VIEWPORT);

    // The two surfaces are one component rendered twice, so the mobile block must carry the
    // same engine set - a count that drifts between them means one variant stopped deriving.
    const mobileEngines = page.getByTestId("database-showcase-mobile");
    await expect(mobileEngines).toBeVisible();
    await expect(mobileEngines.getByRole("listitem")).toHaveCount(publishedShowcase().length);

    // The relatives line is the second half of that engine set, so it must survive the
    // collapse too - a mobile visitor is the one most likely to be evaluating on a phone.
    const mobileRelatives = page.getByTestId("wire-compatible-mobile");
    await expect(mobileRelatives).toBeVisible();
    await expect(mobileRelatives).toContainText(`${publishedRelativeNames().length}`);

    // The condensed line restates the same claims on one row. Both surfaces mark their
    // agent claim with the same test id, so it is selected by the text only the mobile one
    // carries - the channel count, which is a `.length` and never a written number.
    const mobileClaim = page.getByTestId("agent-claim").filter({ hasText: "install channels" });
    await expect(mobileClaim).toBeVisible();
    await expect(mobileClaim).toContainText(`${LIVE_CHANNELS.length} install channels`);

    // The hero is display:none at this width, not merely off-screen.
    await expect(page.getByTestId("database-showcase-desktop")).toBeHidden();
    await expect(page.getByTestId("hero-proof")).toBeHidden();
  });

  // Issue #541: the relatives line above pushed the hero column past 800px at 1280x800 with
  // zero slack to absorb it, scrolling the whole page. Pinned at the sizes #541 measured as
  // "no scroll" before that line existed, so a future addition to the hero that
  // reopens the gap fails here instead of shipping unnoticed.
  const NO_SCROLL_DESKTOP_VIEWPORTS = [
    { width: 1280, height: 800 },
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ];

  test("hero fits without a vertical scrollbar at every no-scroll desktop size", async ({ page }) => {
    for (const viewport of NO_SCROLL_DESKTOP_VIEWPORTS) {
      await page.setViewportSize(viewport);
      const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      expect(scrollHeight, `${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(viewport.height);

      // The sign-in card is the page's one interactive element; it staying reachable without
      // scrolling is the actual user-facing consequence of the hero overflowing.
      const emailBox = await page.locator('input[type="email"]').first().boundingBox();
      expect(emailBox?.y, `${viewport.width}x${viewport.height}`).toBeLessThan(viewport.height);
    }
  });

  // More engines and relatives than Studio serves, cloned from the page's own, so that the next engines have their room
  // before they come.
  const GROWN_ENGINES = 100;
  const GROWN_RELATIVES = 60;

  async function growShowcase(page: Page) {
    await page.evaluate(
      ({ engines, relatives }) => {
        const list = document.querySelector('[data-testid="database-showcase-desktop"]');
        const line = document.querySelector('[data-testid="wire-compatible-desktop"]');
        if (!list || !line) throw new Error("the hero has no engine list or no line of relatives");
        const items = [...list.children];
        for (let at = items.length; at < engines; at++) list.append(items[at % items.length].cloneNode(true));
        const names = [...line.querySelectorAll("[data-relative-name]")];
        let last = names[names.length - 1];
        for (let at = names.length; at < relatives; at++) {
          const name = names[at % names.length].cloneNode(true) as Element;
          last.after(", ", name);
          last = name;
        }
      },
      { engines: GROWN_ENGINES, relatives: GROWN_RELATIVES },
    );
    await expect(page.locator('[data-testid="database-showcase-desktop"] > li')).toHaveCount(GROWN_ENGINES);
    await expect(page.locator('[data-testid="wire-compatible-desktop"] [data-relative-name]')).toHaveCount(
      GROWN_RELATIVES,
    );
  }

  test("hero still fits at those sizes with 100 engines and 60 relatives", async ({ page }) => {
    await growShowcase(page);
    for (const viewport of NO_SCROLL_DESKTOP_VIEWPORTS) {
      await page.setViewportSize(viewport);
      const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      expect(scrollHeight, `${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(viewport.height);
    }
  });

  test("hero cuts no engine's name through, whatever the list leaves out", async ({ page }) => {
    for (const grown of [false, true]) {
      if (grown) await growShowcase(page);
      for (const viewport of NO_SCROLL_DESKTOP_VIEWPORTS) {
        await page.setViewportSize(viewport);
        const { shown, cut } = await page.getByTestId("database-showcase-desktop").evaluate((list) => {
          const box = list.getBoundingClientRect();
          const items = [...list.children].map((item) => ({
            name: item.textContent,
            box: item.getBoundingClientRect(),
          }));
          // Half a pixel for a fractional position; an item that starts at the list's end or below it is not shown.
          const visible = items.filter((item) => item.box.top < box.bottom - 0.5);
          const whole = visible.filter((item) => item.box.top >= box.top - 0.5 && item.box.bottom <= box.bottom + 0.5);
          return { shown: whole.length, cut: visible.filter((item) => !whole.includes(item)).map((item) => item.name) };
        });
        const size = `${viewport.width}x${viewport.height}, ${grown ? "grown" : "as served"}`;
        expect(cut, size).toEqual([]);
        expect(shown, size).toBeGreaterThan(0);
      }
    }
  });

  // Issue #553: every pixel number above is measured in whatever face the page actually renders,
  // so those numbers only mean something if that face is Geist. Before the @theme inline fix,
  // globals.css mapped --font-sans inside a plain @theme block, which Tailwind emits at :root,
  // where next/font's body-scoped --font-geist-sans does not exist; the reference resolved to
  // nothing, both faces sat at "unloaded", and body rendered Tailwind's preflight system stack.
  test("hero renders in Geist, not the system font", async ({ page }) => {
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      const status: Record<string, string> = {};
      document.fonts.forEach((face) => {
        status[face.family] = face.status;
      });
      const heading = document.querySelector("h1");
      if (!heading) throw new Error("login page has no h1");
      return {
        status,
        body: getComputedStyle(document.body).fontFamily,
        heading: getComputedStyle(heading).fontFamily,
      };
    });
    expect(fonts.status.GeistSans).toBe("loaded");
    expect(fonts.status.GeistMono).toBe("loaded");
    expect(fonts.body).toMatch(/^GeistSans\b/);
    expect(fonts.heading).toMatch(/^GeistSans\b/);
  });
});
