// The Connections view's root in a real extension host (part 3 criteria 1 and 2, part 2 criteria 1 and 15): no Docker,
// so it runs in the macOS and Windows smoke jobs too.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { connectionsTree, installTreeCapture } from "../tree-capture";

const EXTENSION_ID = "libredb.libredb-studio";
const execFileAsync = promisify(execFile);

installTreeCapture();
const ACTIVE_AT_LOAD = vscode.extensions.getExtension(EXTENSION_ID)?.isActive;

/** The command lines of this extension host's children that run dist/backend.js; Linux only. */
async function backendChildren(): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("ps", ["-o", "pid=,args=", "--ppid", String(process.pid)]);
    return stdout.split("\n").filter((line) => line.includes("dist/backend.js"));
  } catch (error) {
    // ps exits 1, printing nothing, when the process has no children at all.
    if ((error as { code?: unknown; stdout?: unknown }).code === 1 && (error as { stdout?: unknown }).stdout === "") {
      return [];
    }
    throw error;
  }
}

/**
 * The extension's backend children are the same before and after the step: reading the root starts none. On a host
 * where no earlier file opened a connection through the extension, which the smoke subset is, there are none at all.
 */
async function startsNoChild(before: readonly string[], step: string): Promise<void> {
  if (process.platform !== "linux") {
    console.log(`${process.platform}: the dist/backend.js child check runs on Linux only (${step})`);
    return;
  }
  assert.deepEqual(await backendChildren(), before, step);
}

async function activated(): Promise<vscode.Extension<unknown>> {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} is not loaded in the test instance`);
  await extension.activate();
  return extension;
}

const userConnections = () => vscode.workspace.getConfiguration("libredb");

/** Writes libredb.connections to user settings, then waits until the root reads it. */
async function writeConnections(value: readonly unknown[], labels: readonly string[]): Promise<unknown[]> {
  await userConnections().update("connections", value, vscode.ConfigurationTarget.Global);
  const started = Date.now();
  for (;;) {
    const root = ((await connectionsTree().provider.getChildren()) ?? []) as unknown[];
    const read = await Promise.all(
      root.map(async (node) => (await connectionsTree().provider.getTreeItem(node)).label),
    );
    if (JSON.stringify(read) === JSON.stringify(labels)) return root;
    if (Date.now() - started > 5000)
      assert.fail(`the root reads ${JSON.stringify(read)}, not ${JSON.stringify(labels)}`);
    await delay(50);
  }
}

describe("the Connections view's root in a real extension host", () => {
  let saved: unknown;
  let childrenBefore: string[] = [];

  before(async () => {
    saved = userConnections().inspect("connections")?.globalValue;
    childrenBefore = process.platform === "linux" ? await backendChildren() : [];
    console.log(
      `the extension was active when this file loaded: ${ACTIVE_AT_LOAD}; LIBREDB_E2E_SUBSET ${process.env.LIBREDB_E2E_SUBSET ?? "unset"}; ` +
        `backend children before: ${JSON.stringify(childrenBefore)}`,
    );
  });

  after(async () => {
    await userConnections().update("connections", saved, vscode.ConfigurationTarget.Global);
  });

  it("is empty with no connection, offers the welcome content, and starts no child (part 3 criterion 1)", async function () {
    this.timeout(120_000);
    const extension = await activated();
    const { provider } = connectionsTree();
    await writeConnections([], []);
    assert.deepEqual(await provider.getChildren(), []);
    assert.deepEqual((extension.packageJSON as { contributes: { viewsWelcome: unknown } }).contributes.viewsWelcome, [
      {
        view: "libredb.connections",
        contents: "No connections yet.\n[Add Connection](command:libredb.addConnection)",
      },
    ]);
    if (process.env.LIBREDB_E2E_SUBSET === "smoke" && process.platform === "linux") {
      // No file of the smoke subset opens a connection through the extension, so its host has no backend child.
      assert.deepEqual(childrenBefore, []);
    }
    await startsNoChild(childrenBefore, "after activation and an empty root");
  });

  // No path, file mode or line ending is read: the codicon, the collapsible state and the tooltips are VS Code API
  // values, the same on Linux, macOS and Windows.
  it("lists saved connections in setting order with their logos, a type with no logo under the neutral icon, and an invalid entry in place (part 3 criterion 2)", async function () {
    this.timeout(120_000);
    await activated();
    const { provider } = connectionsTree();
    const root = await writeConnections(
      [
        {
          id: "e2eshop1",
          name: "shop",
          type: "postgres",
          host: "localhost",
          port: 5432,
          user: "app",
          database: "shop",
          createdAt: "2026-10-20T00:00:00.000Z",
        },
        {
          id: "e2eorders1",
          name: "orders",
          type: "mongodb",
          database: "orders",
          createdAt: "2026-10-20T00:00:00.000Z",
        },
        { id: "bad1", name: "bad", type: "nosuchdb", createdAt: "2026-10-20T00:00:00.000Z" },
        // The manifest's schema requires type as a string, so the empty string is the load-refused value it admits.
        { id: "blank1", name: "blank", type: "", createdAt: "2026-10-20T00:00:00.000Z" },
      ],
      ["shop", "orders", "bad", "blank"],
    );
    const items = await Promise.all(root.map(async (node) => await provider.getTreeItem(node)));
    for (const item of items.slice(0, 2)) {
      const icon = item.iconPath as { light: vscode.Uri; dark: vscode.Uri };
      for (const uri of [icon.light, icon.dark]) {
        assert.equal(uri.scheme, "file");
        assert.ok(existsSync(uri.fsPath), `${uri.fsPath} does not exist`);
      }
    }
    // A text type is a connection until a backend's engines/list says otherwise; it is not expanded here, since an
    // expand reads that list and would start a backend child. Whether the root already holds that list depends on what
    // earlier files of this host did: in the full leg an earlier file's Add Connection reads it from the extension's
    // backend, which stays the current one, so the root draws the profile unavailable; the smoke subset starts no
    // backend, so the root holds no list and draws a connection.
    const bad = items[2];
    const listKnown = (root[2] as { id: string }).id !== "c/bad1";
    console.log(`the nosuchdb profile's root node: ${(root[2] as { id: string }).id}, ${String(bad.description)}`);
    if (process.env.LIBREDB_E2E_SUBSET === "smoke") assert.equal(listKnown, false);
    assert.ok(bad.iconPath instanceof vscode.ThemeIcon);
    if (listKnown) {
      assert.equal(bad.description, "unavailable");
      assert.equal(bad.tooltip, 'No provider for the connection type "nosuchdb" is installed in this LibreDB Studio.');
      assert.equal(bad.iconPath.id, "error");
      assert.equal(bad.collapsibleState, vscode.TreeItemCollapsibleState.None);
    } else {
      assert.equal(bad.description, undefined);
      assert.equal(bad.collapsibleState, vscode.TreeItemCollapsibleState.Collapsed);
      assert.equal(bad.iconPath.id, "database");
      assert.ok(bad.tooltip instanceof vscode.MarkdownString);
      assert.equal(bad.tooltip.value.split("\n\n")[0], "nosuchdb");
    }
    const blank = items[3];
    assert.equal(blank.description, "invalid");
    assert.equal(blank.tooltip, "This connection names no type, so no provider in this LibreDB Studio can open it.");
    assert.ok(blank.iconPath instanceof vscode.ThemeIcon);
    assert.equal(blank.iconPath.id, "error");
    assert.equal(blank.collapsibleState, vscode.TreeItemCollapsibleState.None);
    assert.deepEqual(await provider.getChildren(root[3]), []);
    await startsNoChild(childrenBefore, "after listing four entries");
  });
});
