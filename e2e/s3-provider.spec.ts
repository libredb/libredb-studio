import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type Download, expect, type Locator, type Page, test } from "@playwright/test";
import { openConnectionDialog } from "./helpers/connection-dialog";
import { type S3Stub, startS3Stub } from "./helpers/s3-stub";

/*
 * The s3 provider's connection dialog, its object tree, and an object as a file, in a browser.
 *
 * The unit and integration tests drive the provider over a recorded transport, so they prove the code is right and
 * nothing about whether a user can reach it. What makes a new type-id SELECTABLE lives outside the provider, and the
 * dialog's fields for S3 are declarations, which is why this runs in a browser.
 *
 * Both refusals come from Studio's own connection checks, so no S3 server is needed: a link-local endpoint, refused
 * whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says, and plain HTTP to a host that is not this machine without the consent
 * box. The tree and the files run against a stub S3 server (e2e/helpers/s3-stub.ts). This file runs on the second
 * server because Test Connection spends the shared account's per-process rate-limit bucket.
 */

const S3 = "S3-compatible object storage";

async function signInAndOpenDialog(page: Page) {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill("user@libredb.org");
  await page.locator('input[type="password"]').fill("test-user");
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/");
  await expect(page.locator("text=Query 1").first()).toBeVisible({ timeout: 10000 });

  await openConnectionDialog(page);
  await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 5000 });
}

interface StubConnection {
  readonly name?: string;
  /** The Writes field: absent leaves it as the dialog opens it, which allows none. */
  readonly writes?: "allow";
}

/** Connects to the stub and opens the Buckets folder; answers the tree's row of a label. */
async function openBuckets(
  page: Page,
  stub: S3Stub,
  { name, writes, expectBucket = "sales" }: StubConnection & { readonly expectBucket?: string } = {},
): Promise<(label: string) => Locator> {
  await signInAndOpenDialog(page);
  const dialog = page.locator('[role="dialog"]');
  await dialog.getByRole("button", { name: S3, exact: true }).click();
  if (name !== undefined) await dialog.locator("#name").fill(name);
  await dialog.locator("#host").fill("127.0.0.1");
  await dialog.locator("#port").fill(String(stub.port));
  await dialog.locator("#user").fill("studio-browse");
  await dialog.locator("#password").fill("Zq9pw-not-a-secret");
  if (writes !== undefined) await dialog.locator("#writes").selectOption(writes);
  await dialog.getByRole("button", { name: "Establish Connection" }).click();
  await expect(dialog).not.toBeVisible({ timeout: 20000 });

  const tree = page.getByRole("tree", { name: "Database objects" });
  const row = (label: string) =>
    tree
      .locator('[role="treeitem"]')
      .filter({ has: page.getByTestId("tree-row-label").getByText(label, { exact: true }) });
  await expect(row("Buckets")).toBeVisible({ timeout: 20000 });
  if ((await row("Buckets").getAttribute("aria-expanded")) !== "true") await row("Buckets").click();
  await expect(row(expectBucket)).toBeVisible({ timeout: 20000 });
  return row;
}

test.describe("S3 in the connection dialog", () => {
  test.beforeEach(async ({ page }) => signInAndOpenDialog(page));

  test("is offered as its own driver", async ({ page }) => {
    await expect(page.locator('[role="dialog"]').getByRole("button", { name: S3, exact: true })).toBeVisible();
  });

  test("selecting S3 prefills port 9000, shows its fields and offers no connection string", async ({ page }) => {
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByRole("button", { name: S3, exact: true }).click();

    await expect(dialog.locator('input[value="9000"]')).toBeVisible();
    for (const id of ["#host", "#user", "#password", "#database", "#region"]) {
      // oxlint-disable-next-line no-await-in-loop -- one field at a time, so a failure names its field.
      await expect(dialog.locator(id)).toBeVisible();
    }
    await expect(dialog.getByText("SSL / TLS", { exact: true })).toBeVisible();
    await expect(dialog.getByLabel("Connect without TLS")).toBeVisible();
    await expect(dialog.getByText("Connection String", { exact: true })).toHaveCount(0);
  });

  test("a link-local endpoint is refused on Test Connection", async ({ page }) => {
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByRole("button", { name: S3, exact: true }).click();
    await dialog.locator("#host").fill("169.254.169.254");
    // The plain HTTP refusal is checked before the transport is built, so the consent box is ticked to reach the
    // link-local refusal; ticking it never lets the connection through to that address.
    await dialog.getByLabel("Connect without TLS").check();
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();

    await expect(dialog.getByTestId("connection-test-result")).toContainText(
      "Invalid host: this connection never reaches a link-local address or AWS's IPv6 instance metadata address, whatever DB_HTTP_BLOCK_PRIVATE_HOSTS says",
      { timeout: 15000 },
    );
  });

  test("plain HTTP to a host that is not this machine is refused without the consent box", async ({ page }) => {
    // The control for the test above: the same dialog without the consent box and with a routable private host
    // reaches the plain HTTP refusal instead, so the sentence in the test above comes from the link-local address,
    // not from the dialog.
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByRole("button", { name: S3, exact: true }).click();
    await dialog.locator("#host").fill("10.0.0.5");
    await dialog.locator("#user").fill("studio-browse");
    await dialog.locator("#password").fill("Zq9pw-not-a-secret");
    await dialog.getByRole("button", { name: "Test Connection", exact: true }).click();

    const result = dialog.getByTestId("connection-test-result");
    await expect(result).toContainText("This connection would reach a host that is not this machine over plain HTTP", {
      timeout: 15000,
    });
    await expect(result).not.toContainText("Zq9pw-not-a-secret");
  });
});

test.describe("S3 in the object tree, against a stub server", () => {
  let stub: S3Stub;

  test.beforeAll(async () => {
    stub = await startS3Stub({
      sales: { "readme.txt": "sales by quarter", "2026/q1.csv": "id,total\n1,20\n", "2026/q2.csv": "id,total\n2,30\n" },
      archive: {},
      // One folder of more keys than one answer of the listing holds.
      logs: Object.fromEntries(Array.from({ length: 1200 }, (_, n) => [`app/line ${String(n).padStart(4, "0")}`, "x"])),
    });
  });

  test.afterAll(async () => {
    await stub.close();
  });

  test("a click on a bucket opens the first level of its keys", async ({ page }) => {
    const row = await openBuckets(page, stub);
    await row("sales").click();

    const keysTab = page.getByRole("tab", { name: "Keys", exact: true });
    await expect(keysTab).toHaveAttribute("aria-selected", "true");
    await expect(keysTab).toBeFocused();
    const keys = page.getByTestId("key-browser");
    await expect(keys.getByLabel("Key prefix")).toHaveValue("sales/");
    // One level: the bucket's own object and its folder, and nothing from inside the folder.
    await expect(keys.getByText("readme.txt", { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(keys.getByText("2026/", { exact: true })).toBeVisible();
    await expect(keys.getByText("q1.csv")).toHaveCount(0);
    // Nothing read the bucket's Source document, the click's only answer before.
    expect(stub.unanswered).toEqual([]);
  });

  test("listing all of a folder reads each of its pages once", async ({ page }) => {
    const row = await openBuckets(page, stub);
    await row("logs").click();
    const keys = page.getByTestId("key-browser");
    await keys.getByLabel("Key prefix").fill("logs/app/");
    await keys.getByLabel("Key prefix").press("Enter");
    await expect(keys.getByText("line 0000", { exact: true })).toBeVisible({ timeout: 20000 });
    await keys.getByRole("button", { name: "List all of this level" }).click();
    await expect(keys.getByText(/Listed 1,?200\b/)).toBeVisible({ timeout: 20000 });
    const asked = stub.requests.filter((line) => line.includes("/logs?") && line.includes("prefix=app%2F"));
    expect(new Set(asked).size).toBe(asked.length);
  });

  test("the second click of a double-click on a bucket opens none of the keys drawn under it", async ({ page }) => {
    const row = await openBuckets(page, stub);
    const target = await row("sales").boundingBox();
    if (target === null) throw new Error("the bucket's row has no box");
    const [x, y] = [target.x + target.width / 2, target.y + target.height / 2];
    await page.mouse.click(x, y);
    const keys = page.getByTestId("key-browser");
    const readme = keys.getByRole("treeitem").filter({ hasText: "readme.txt" });
    await expect(readme).toBeVisible({ timeout: 20000 });
    // The browser counts the next press as the second of the same gesture; it lands on the row a reader sees there.
    const landed = await readme.boundingBox();
    if (landed === null) throw new Error("the key's row has no box");
    await page.mouse.move(landed.x + landed.width / 2, landed.y + landed.height / 2);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    // A key opens in a tab of its own at once, before anything is read: no tab, so the press opened nothing. The
    // same row opens one on a click of its own.
    const opened = page.getByRole("tab", { name: /readme\.txt/ });
    await expect(opened).toHaveCount(0);
    await page.waitForTimeout(600);
    await expect(opened).toHaveCount(0);
    await readme.click();
    await expect(opened).toHaveCount(1);
  });

  test("going to Keys and back keeps the filter, open Buckets folder and loaded buckets without re-listing", async ({
    page,
  }) => {
    const row = await openBuckets(page, stub);
    const listBucketsCalls = () => stub.requests.filter((line) => line === "GET /").length;
    const filter = page.getByTestId("tree-filter-input");
    await filter.fill("sal");
    await expect(row("archive")).toHaveCount(0);
    await expect(row("sales")).toBeVisible();
    const listCallsBefore = listBucketsCalls();

    await row("sales").click();
    const keysTab = page.getByRole("tab", { name: "Keys", exact: true });
    await expect(keysTab).toHaveAttribute("aria-selected", "true");
    await expect(keysTab).toBeFocused();
    await expect(page.getByTestId("key-browser").getByText("readme.txt", { exact: true })).toBeVisible({
      timeout: 20000,
    });
    await expect(page.getByTestId("object-tree-panel")).toBeHidden();

    // Keyboard navigation while Keys is visible never enters the hidden object tree.
    await page.keyboard.press("Tab");
    const focusedInHiddenTree = await page.evaluate(
      () => document.activeElement?.closest('[data-testid="object-tree-panel"]') !== null,
    );
    expect(focusedInHiddenTree).toBe(false);

    const objectsTab = page.getByRole("tab", { name: "Objects", exact: true });
    await objectsTab.click();
    await expect(objectsTab).toBeFocused();
    await expect(page.getByTestId("object-tree-panel")).toBeVisible();
    await expect(filter).toHaveValue("sal");
    await expect(row("Buckets")).toHaveAttribute("aria-expanded", "true");
    await expect(row("sales")).toBeVisible();
    await expect(row("sales")).toHaveAttribute("aria-selected", "true");
    await expect(row("sales")).toHaveAttribute("tabindex", "0");
    await expect(row("archive")).toHaveCount(0);
    expect(listBucketsCalls()).toBe(listCallsBefore);
    expect(stub.unanswered).toEqual([]);
  });
});

test.describe("S3 object tree scroll and virtualization across Keys switching", () => {
  let stub: S3Stub;

  test.beforeAll(async () => {
    stub = await startS3Stub(
      Object.fromEntries(
        Array.from({ length: 60 }, (_, index) => [`bucket-${String(index).padStart(2, "0")}`, { "readme.txt": "ok" }]),
      ),
    );
  });

  test.afterAll(async () => {
    await stub.close();
  });

  test("preserves scroll position and virtualized viewport after switching to Keys, resizing while hidden, and returning", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const row = await openBuckets(page, stub, { expectBucket: "bucket-00" });
    const tree = page.getByRole("tree", { name: "Database objects" });
    const listBucketsCalls = () => stub.requests.filter((line) => line === "GET /").length;

    // Confirm the tree is scrollable and virtualized before leaving Objects.
    await expect(row("bucket-59")).toHaveCount(0);
    const scrollTarget = 840;
    await tree.evaluate((element, top) => {
      element.scrollTop = top;
    }, scrollTarget);
    await expect.poll(() => tree.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(row("bucket-00")).toHaveCount(0);
    const scrollBefore = await tree.evaluate((element) => element.scrollTop);
    const listCallsBefore = listBucketsCalls();

    // Pick a bucket currently inside the visible scrolled viewport.
    const visibleBucket = await tree.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const items = Array.from(element.querySelectorAll<HTMLElement>('[role="treeitem"]'));
      const middle = items.find((item) => {
        const rect = item.getBoundingClientRect();
        return rect.top >= box.top + 40 && rect.bottom <= box.bottom - 40;
      });
      return middle?.querySelector('[data-testid="tree-row-label"]')?.textContent ?? null;
    });
    if (visibleBucket === null) throw new Error("expected a visible bucket row inside the scrolled viewport");

    await row(visibleBucket).click();
    const keysTab = page.getByRole("tab", { name: "Keys", exact: true });
    await expect(keysTab).toHaveAttribute("aria-selected", "true");
    await expect(keysTab).toBeFocused();
    await expect(page.getByTestId("key-browser").getByLabel("Key prefix")).toHaveValue(`${visibleBucket}/`);
    await expect(page.getByTestId("object-tree-panel")).toBeHidden();

    // Grow the window while Objects is hidden so a stale measured viewport height would leave a gap at the bottom.
    await page.setViewportSize({ width: 1280, height: 1100 });

    const objectsTab = page.getByRole("tab", { name: "Objects", exact: true });
    await objectsTab.click();
    await expect(objectsTab).toBeFocused();
    await expect(page.getByTestId("object-tree-panel")).toBeVisible();
    expect(await tree.evaluate((element) => element.scrollTop)).toBe(scrollBefore);
    await expect(row("bucket-00")).toHaveCount(0);
    await expect(row(visibleBucket)).toBeVisible();
    await expect(row(visibleBucket)).toHaveAttribute("aria-selected", "true");
    await expect(row(visibleBucket)).toHaveAttribute("tabindex", "0");
    expect(listBucketsCalls()).toBe(listCallsBefore);

    // The virtual window must cover the resized viewport down to its bottom edge without waiting for a scroll.
    await expect
      .poll(() =>
        tree.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const items = Array.from(element.querySelectorAll<HTMLElement>('[role="treeitem"]'));
          return Math.max(...items.map((item) => item.getBoundingClientRect().bottom)) - box.bottom;
        }),
      )
      .toBeGreaterThanOrEqual(-1);
    expect(stub.unanswered).toEqual([]);
  });
});

const MIB = 1024 * 1024;

/** Bytes that are no text, the same in every run, and no two pieces of them alike. */
function binary(length: number): Buffer {
  const words = new Uint32Array(Math.ceil(length / 4));
  let word = 1;
  for (let at = 0; at < words.length; at++) words[at] = word = (Math.imul(word, 1664525) + 1013904223) >>> 0;
  return Buffer.from(words.buffer, 0, length);
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Past one read of the content route, 4 MiB, and past one part of an upload, 8 MiB. */
const LARGE = binary(9 * MIB + 5);

/** Each image type Studio draws: 4 x 3 pixels, as sharp wrote them, and an SVG. */
const IMAGES: readonly (readonly [key: string, type: string, bytes: Buffer])[] = [
  [
    "dot.png",
    "image/png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAMAAACDKl70AAAAA1BMVEXIPBRR71egAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAC0lEQVQI12NgQAEAAA8AAS0uh5oAAAAASUVORK5CYII=",
      "base64",
    ),
  ],
  [
    "dot.jpg",
    "image/jpeg",
    Buffer.from(
      "/9j/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAADAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AIwBxx//2Q==",
      "base64",
    ),
  ],
  ["dot.gif", "image/gif", Buffer.from("R0lGODlhBAADAIAAAExpccg8FCH5BAUAAAAALAAAAAAEAAMAAAIDjI9WADs=", "base64")],
  [
    "dot.webp",
    "image/webp",
    Buffer.from("UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoEAAMAAUAmJaACdLoB+AADsAD+7tPf/mwK5rn3+//bQ/rQ/rQ/6UAA", "base64"),
  ],
  [
    "dot.avif",
    "image/avif",
    Buffer.from(
      "AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAAA+gABAAAAAAAAACQAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABhdjAxAAAAAA5waXRtAAAAAAABAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAAAQAAAADAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAsbWRhdBIACgg4BHmkBDQaQDIWGUJjBMAANAAAkEDJHGFRR0tYVlPIZg==",
      "base64",
    ),
  ],
];

/** An SVG whose script leaves its mark on the window it runs in, or on the page that holds it. */
const SVG_WITH_SCRIPT =
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="teal"/><script>top.scriptRan = true;</script></svg>';

test.describe("an S3 object as a file, against a stub server", () => {
  const CONNECTION = "Sales files";
  let stub: S3Stub;

  test.beforeEach(async () => {
    stub = await startS3Stub({
      sales: {
        "readme.txt": "sales by quarter\n",
        "backup.bin": { bytes: LARGE },
        "çeyrek özeti 日本.csv": "id,total\n1,20\n",
      },
      images: {
        ...Object.fromEntries(IMAGES.map(([key, type, bytes]) => [key, { bytes, type }])),
        "scripted.svg": { bytes: Buffer.from(SVG_WITH_SCRIPT), type: "image/svg+xml" },
        "not-an-image.png": { bytes: Buffer.from("no image at all"), type: "image/png" },
      },
      inbox: {},
    });
  });

  test.afterEach(async () => {
    await stub.close();
    // Nothing Studio sent was one the stub only refused for want of an answer.
    expect(stub.unanswered).toEqual([]);
  });

  /** Opens a bucket in the Keys panel; answers the panel's row of a key. */
  async function openBucket(
    page: Page,
    bucket: string,
    connection?: StubConnection,
  ): Promise<(key: string) => Locator> {
    const row = await openBuckets(page, stub, connection);
    await row(bucket).click();
    const keys = page.getByTestId("key-browser");
    await expect(keys.getByLabel("Key prefix")).toHaveValue(`${bucket}/`);
    return (key) => keys.getByRole("treeitem").filter({ hasText: key });
  }

  /** The writes the stub was asked for. */
  const writes = () => stub.requests.filter((line) => !/^(GET|HEAD) /.test(line));

  async function downloaded(page: Page, press: () => Promise<void>): Promise<{ name: string; sha256: string }> {
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 20000 }), press()]);
    return { name: download.suggestedFilename(), sha256: sha256(await readFile(await download.path())) };
  }

  async function downloadFromRow(page: Page, row: Locator): Promise<void> {
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Download", exact: true }).click();
  }

  for (const [what, key] of [
    ["a text", "readme.txt"],
    ["a binary of more than one read", "backup.bin"],
    ["a key that is not ASCII", "çeyrek özeti 日本.csv"],
  ] as const) {
    test(`${what} is saved as it is stored, from its row's menu and from its page`, async ({ page }) => {
      const row = await openBucket(page, "sales");
      const stored = stub.read("sales", key);
      if (stored === undefined) throw new Error(`the stub holds no ${key}`);
      const file = { name: key, sha256: sha256(stored.bytes) };
      expect(await downloaded(page, () => downloadFromRow(page, row(key)))).toEqual(file);
      await row(key).click();
      expect(await downloaded(page, () => page.getByTestId("object-source-download").click())).toEqual(file);
    });
  }

  test("Cancel leaves no file, and the next download runs", async ({ page }) => {
    const downloads: Download[] = [];
    page.on("download", (download) => downloads.push(download));
    const row = await openBucket(page, "sales");
    await expect(row("backup.bin")).toBeVisible({ timeout: 20000 });
    // The first read of the object is answered and the second is not, so the file stays half way.
    const release = stub.hold(({ headers }) => headers.range?.startsWith(`bytes=${4 * MIB}-`) === true);
    await downloadFromRow(page, row("backup.bin"));
    // The page writes how far it is in steps of a percent, so the figure may stand just below the 4 MiB it has.
    await expect(page.getByText(/ of 9 MB$/)).toBeVisible({ timeout: 20000 });
    // The press takes its message away in any case, so it is the request that says whether the download stopped.
    await Promise.all([
      page.waitForEvent("requestfailed", (request) => request.url().endsWith("/api/db/objects/content")),
      page.getByRole("button", { name: "Cancel", exact: true }).click(),
    ]);
    await expect(page.getByText("Downloading backup.bin")).toHaveCount(0);
    release();
    const next = await downloaded(page, () => downloadFromRow(page, row("readme.txt")));
    expect(next.name).toBe("readme.txt");
    expect(downloads.map((download) => download.suggestedFilename())).toEqual(["readme.txt"]);
  });

  test("each image type is drawn in the Image tab", async ({ page }) => {
    const row = await openBucket(page, "images");
    for (const [key, type, bytes] of IMAGES) {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time, as a reader opens them.
      await test.step(type, async () => {
        await row(key).click();
        await page.getByRole("tab", { name: "Image", exact: true }).click();
        await expect(page.getByTestId("object-image-facts")).toHaveText(`${type}, ${bytes.length} B, 4 x 3 pixels`);
        await expect(page.getByRole("img", { name: key })).toBeVisible();
      });
    }
  });

  test("an SVG is drawn and its script does not run", async ({ page, context }) => {
    const ran = (window: Page) => window.evaluate(() => "scriptRan" in globalThis);
    const row = await openBucket(page, "images");
    await row("scripted.svg").click();
    await page.getByRole("tab", { name: "Image", exact: true }).click();
    const image = page.getByRole("img", { name: "scripted.svg" });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(40);
    expect(await ran(page)).toBe(false);
    // The control: the same bytes as a page's own markup run their script, so the check above can fail.
    const bare = await context.newPage();
    await bare.setContent(SVG_WITH_SCRIPT);
    expect(await ran(bare)).toBe(true);
  });

  test("a file that is not the image it is said to be gets a sentence", async ({ page }) => {
    const row = await openBucket(page, "images");
    await row("not-an-image.png").click();
    await page.getByRole("tab", { name: "Image", exact: true }).click();
    await expect(page.getByTestId("object-image-failed")).toContainText(
      "The browser cannot draw this object as image/png",
    );
    await expect(page.getByTestId("object-image")).toHaveCount(0);
  });

  /** Chooses a file in the dialog of an upload that is open, and presses Upload; answers the dialog. */
  async function upload(page: Page, name: string, mimeType: string, bytes: Buffer): Promise<Locator> {
    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("object-upload-file").setInputFiles({ name, mimeType, buffer: bytes });
    await dialog.getByRole("button", { name: "Upload", exact: true }).click();
    return dialog;
  }

  test("a new file is stored, and its key is in the list", async ({ page }) => {
    const row = await openBucket(page, "inbox", { writes: "allow" });
    await page.getByTestId("key-browser-upload").click();
    const bytes = Buffer.from("id,total\n3,40\n");
    const dialog = await upload(page, "q3.csv", "text/csv", bytes);
    await expect(dialog.getByText("Stored, 14 B.")).toBeVisible({ timeout: 20000 });
    expect(stub.read("inbox", "q3.csv")).toMatchObject({ bytes, type: "text/csv" });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(row("q3.csv")).toBeVisible({ timeout: 20000 });
  });

  test("a file of more than one part is stored whole", async ({ page }) => {
    await openBucket(page, "inbox", { writes: "allow" });
    await page.getByTestId("key-browser-upload").click();
    const dialog = await upload(page, "backup.bin", "application/octet-stream", LARGE);
    await expect(dialog.getByText("Stored, 9 MB.")).toBeVisible({ timeout: 20000 });
    expect(writes().map((line) => line.replace(/^(\w+) .*?([a-z]+)=.*$/i, "$1 $2"))).toEqual([
      "POST uploads",
      "PUT partNumber",
      "PUT partNumber",
      "POST uploadId",
    ]);
    expect(sha256(stub.read("inbox", "backup.bin")?.bytes ?? Buffer.alloc(0))).toBe(sha256(LARGE));
    expect(stub.openUploads()).toBe(0);
  });

  test("Cancel half way stores nothing and leaves no part on the server", async ({ page }) => {
    await openBucket(page, "inbox", { writes: "allow" });
    await page.getByTestId("key-browser-upload").click();
    const release = stub.hold(({ url }) => url?.includes("partNumber=2") === true);
    const dialog = await upload(page, "backup.bin", "application/octet-stream", LARGE);
    await expect(dialog.getByText("8 MB of 9 MB sent.")).toBeVisible({ timeout: 20000 });
    expect(stub.openUploads()).toBe(1);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog.getByText("You stopped the upload, and nothing was stored.")).toBeVisible({ timeout: 20000 });
    release();
    expect(stub.read("inbox", "backup.bin")).toBeUndefined();
    expect(stub.openUploads()).toBe(0);
  });

  test("an object is replaced once the connection's name is typed", async ({ page }) => {
    const row = await openBucket(page, "sales", { name: CONNECTION, writes: "allow" });
    await row("readme.txt").click();
    await page.getByTestId("object-source-replace").click();
    const bytes = Buffer.from("sales by month\n");
    const dialog = await upload(page, "new-readme.txt", "text/plain", bytes);
    await expect(dialog.getByText("An object of 17 B is there.")).toBeVisible({ timeout: 20000 });
    const replace = dialog.getByRole("button", { name: "Replace", exact: true });
    await expect(replace).toBeDisabled();
    expect(writes()).toEqual([]);
    await dialog.getByRole("textbox").last().fill(CONNECTION);
    await replace.click();
    await expect(dialog.getByText("Stored, 15 B.")).toBeVisible({ timeout: 20000 });
    expect(stub.read("sales", "readme.txt")?.bytes.toString()).toBe("sales by month\n");
  });

  for (const [when, held] of [
    ["after the look", false],
    ["while the file is on its way", true],
  ] as const) {
    test(`an object that changed ${when} is not overwritten`, async ({ page }) => {
      const row = await openBucket(page, "sales", { name: CONNECTION, writes: "allow" });
      await row("readme.txt").click();
      await page.getByTestId("object-source-replace").click();
      const dialog = await upload(page, "new-readme.txt", "text/plain", Buffer.from("sales by month\n"));
      await expect(dialog.getByText("An object of 17 B is there.")).toBeVisible({ timeout: 20000 });
      const release = stub.hold(({ method }) => method === "PUT");
      if (!held) stub.write("sales", "readme.txt", "written by somebody else\n");
      await dialog.getByRole("textbox").last().fill(CONNECTION);
      await dialog.getByRole("button", { name: "Replace", exact: true }).click();
      if (held) {
        await expect.poll(writes).toEqual(["PUT /sales/readme.txt"]);
        stub.write("sales", "readme.txt", "written by somebody else\n");
      }
      release();
      await expect(
        dialog.getByText("Something else was written under this name meanwhile, so your file was not stored."),
      ).toBeVisible({ timeout: 20000 });
      await expect(dialog.getByText("An object of 25 B is there.")).toBeVisible();
      expect(writes()).toHaveLength(held ? 1 : 0);
      expect(stub.read("sales", "readme.txt")?.bytes.toString()).toBe("written by somebody else\n");
    });
  }

  test("a connection that allows no writes refuses a file and names the setting", async ({ page }) => {
    await openBucket(page, "inbox");
    await page.getByTestId("key-browser-upload").click();
    const dialog = await upload(page, "q3.csv", "text/csv", Buffer.from("id,total\n3,40\n"));
    await expect(dialog.getByRole("alert")).toContainText(
      "this connection allows no writes: Studio writes to object storage only where Writes is Allowed on the connection. Nothing was sent.",
      { timeout: 20000 },
    );
    expect(writes()).toEqual([]);
  });
});
