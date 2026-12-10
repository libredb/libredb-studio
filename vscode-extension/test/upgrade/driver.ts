// The upgrade leg's driver (scripts/upgrade-check.mjs, "How E1 runs"): the leg's stub extension (test/upgrade/stub.ts)
// loads it in each phase from a copy the leg puts inside the installed extension's own folder, so the extension host
// hands it the very vscode API object it hands the installed LibreDB extension: the seam the e2e leg uses from the
// development path (test/e2e/host-capture.ts). Before the extension activates it wraps that object's quick inputs,
// modal dialogs, the masked secret box, the log channel and the Connections tree, and it fails when the extension had
// activated first; then it plays the person the phase's plan names (Add Connection walks, opens, Select Rows, a bound
// editor, a Refresh) and writes what it saw to the plan's result file.
// It judges nothing: the leg's checks read the record. A step it cannot play throws with what was on screen, and the
// record so far is still written. Each step it names in the record is a line of the phase's trail (test/upgrade/trail.ts)
// as it starts, and so is each input a walk meets, so a phase the leg stops at its timeout says where it stood.
// Every engine fact comes from the plan the leg writes from test/upgrade/seeds.mjs; the walks drive Add Connection by
// the item ids its flow answers (the engine's type, `details`, `field:<name>`, `ssl`, `test`), the same in the
// published version and in this one.
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { COMMANDS, CONTEXT_KEYS, RESULTS_VIEW } from "../../src/host/names";
import { hostCapture, installHostCapture } from "../e2e/host-capture";
import { connectionsTree, installTreeCapture } from "../e2e/tree-capture";
import { ScriptedInputBox, ScriptedQuickInputs, ScriptedQuickPick } from "../fakes/quick-input";
import { firstLine, trail } from "./trail";

/** The environment variable that names the phase's plan file. */
const PLAN_VARIABLE = "LIBREDB_UPGRADE_PLAN";

/** How long any one wait of the driver lasts before it fails with what it waited for. */
const WAIT_MS = 60_000;

/** The tooltip of Add Connection's More Options button, which opens Review (MORE_OPTIONS_TOOLTIP in both versions). */
const MORE_OPTIONS_TOOLTIP = "SSL and optional fields";
/** The buttons of the test's modal dialogs the walk presses: a degraded pass is saved, a failure returns to Review. */
const SAVE_ANYWAY = "Save Anyway";
const BACK_TO_REVIEW = "Back to Review";

interface Walk {
  readonly type: string;
  readonly name: string;
  readonly fields: readonly { readonly name: string; readonly value: string }[];
  /** saved: the walk ends with the connection saved; refused: its test fails and the walk ends at Review. */
  readonly expect: "saved" | "refused";
}

interface Plan {
  readonly phase: string;
  readonly resultFile: string;
  readonly extensionId: string;
  readonly listeners: readonly { readonly name: string; readonly port: number }[];
  readonly walks: readonly Walk[];
  /** The connection ids to open, in order, by expanding their node. */
  readonly opens: readonly string[];
  readonly selectRows?: { readonly connectionId: string; readonly relation: string };
  readonly bindEditor?: { readonly connectionId: string };
  /** Runs Refresh, then opens this connection once more. */
  readonly refreshThenOpen?: string;
}

interface NodeRecord {
  readonly id: string | undefined;
  /** The entry's id, on a connection node and on an invalid entry's node. */
  readonly connectionId: string | undefined;
  readonly kind: string | undefined;
  readonly label: string;
  readonly description?: string;
  readonly contextValue?: string;
  readonly tooltip?: string;
  /** An error node's message, or an invalid node's reason. */
  readonly message?: string;
}

interface Dialog {
  readonly severity: "warning" | "error";
  readonly message: string;
  readonly buttons: readonly string[];
  readonly answer: string | undefined;
}

interface WalkRecord {
  readonly type: string;
  readonly name: string;
  savedId?: string;
  enginePick: string[];
  readonly dialogs: Dialog[];
}

interface OpenRecord {
  readonly connectionId: string;
  readonly boxes: number;
  readonly children: NodeRecord[];
}

interface DriverRecord {
  readonly phase: string;
  extension?: { readonly version: string; readonly path: string };
  /** The extensions directory's entries when the extension had activated. */
  extensionsDirAtActivation?: string[];
  log: { readonly at: number; readonly line: string }[];
  readonly walks: WalkRecord[];
  root?: NodeRecord[];
  readonly opens: OpenRecord[];
  selectRows?: { readonly rows: number; readonly hasMore: boolean };
  boundDocuments?: readonly string[];
  commands?: string[];
  backendChildren?: number;
  headers: Record<string, string[]>;
  /** The secret boxes VS Code would have shown, each answered with Escape. */
  readonly secretBoxes: { readonly title: string | undefined; readonly prompt: string | undefined }[];
  error?: string;
}

const step = (line: string): void => trail("driver", line);

/** Every Authorization header a listener saw, "none" for a request without one. */
type Headers = Map<string, string[]>;

/**
 * A loopback HTTP listener that answers the search engine's SQL endpoint with one row, so connect() passes, and every
 * other path with 404, so the health read fails and the test answers a degraded pass. It records each request's
 * Authorization header.
 */
async function startListener(name: string, port: number, headers: Headers): Promise<Server> {
  const seen: string[] = [];
  headers.set(name, seen);
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    seen.push(request.headers.authorization ?? "none");
    request.resume();
    const sql = request.method === "POST" && (request.url ?? "").startsWith("/_sql");
    response.writeHead(sql ? 200 : 404, { "content-type": "application/json", "x-elastic-product": "Elasticsearch" });
    response.end(
      JSON.stringify(
        sql
          ? { columns: [{ name: "1", type: "integer" }], rows: [[1]] }
          : { error: { type: "upgrade_listener", reason: `The upgrade leg's listener serves no ${request.url}` } },
      ),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  return server;
}

/** Waits until check answers true, polling, and fails with what() after WAIT_MS. */
async function until(check: () => boolean, what: () => string): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > WAIT_MS) throw new Error(`Waited ${WAIT_MS} ms for ${what()}`);
    await delay(20);
  }
}

/** The work's answer, or a failure naming what was awaited after WAIT_MS. */
async function within<T>(work: Thenable<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Waited ${WAIT_MS} ms for ${what}`)), WAIT_MS);
  });
  try {
    return await Promise.race([Promise.resolve(work), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const idOf = (item: vscode.QuickPickItem): string | undefined => (item as { id?: unknown }).id as string | undefined;

/** A tooltip as text, whether a string or a MarkdownString. */
function textOf(value: string | vscode.MarkdownString | undefined): string | undefined {
  return typeof value === "string" ? value : value?.value;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

class Driver {
  readonly record: DriverRecord;
  private readonly screen = new ScriptedQuickInputs(vscode.QuickInputButtons.Back);
  private readonly headers: Headers = new Map();
  private readonly servers: Server[] = [];
  /** The dialogs of the walk in progress, or undefined outside a walk. */
  private dialogs: Dialog[] | undefined;
  private logSeen = 0;
  private readonly logTimer: NodeJS.Timeout;

  /** Whether the extension was active when the driver was made, before its capture was installed. */
  private readonly activeAtStart: boolean;

  constructor(private readonly plan: Plan) {
    this.record = { phase: plan.phase, log: [], walks: [], opens: [], headers: {}, secretBoxes: [] };
    this.activeAtStart = vscode.extensions.getExtension(plan.extensionId)?.isActive === true;
    installHostCapture();
    installTreeCapture();
    this.installWindow();
    // The capture keeps the log's lines without a time; each is stamped when the driver first sees it.
    this.logTimer = setInterval(() => this.stampLog(), 10);
  }

  /** Replaces the quick inputs, the modal dialogs and the masked box on the window object the extension shares. */
  private installWindow(): void {
    const window = vscode.window as Mutable<typeof vscode.window>;
    window.createQuickPick = () => this.screen.createQuickPick();
    window.createInputBox = () => this.screen.createInputBox();
    window.showInputBox = async (options?: vscode.InputBoxOptions) => {
      this.record.secretBoxes.push({ title: options?.title, prompt: options?.prompt });
      return undefined;
    };
    const warning = window.showWarningMessage.bind(vscode.window) as (...args: unknown[]) => Thenable<unknown>;
    const error = window.showErrorMessage.bind(vscode.window) as (...args: unknown[]) => Thenable<unknown>;
    window.showWarningMessage = ((...args: unknown[]) =>
      this.dialog("warning", args) ?? warning(...args)) as typeof vscode.window.showWarningMessage;
    window.showErrorMessage = ((...args: unknown[]) =>
      this.dialog("error", args) ?? error(...args)) as typeof vscode.window.showErrorMessage;
  }

  /** A modal dialog of a walk, answered and recorded; undefined for any other message, which VS Code shows. */
  private dialog(severity: "warning" | "error", args: unknown[]): Thenable<string | undefined> | undefined {
    const [message, options, ...rest] = args;
    const modal = typeof options === "object" && options !== null && (options as vscode.MessageOptions).modal === true;
    if (!modal || this.dialogs === undefined) return undefined;
    const buttons = rest.filter((each): each is string => typeof each === "string");
    const wanted = severity === "warning" ? SAVE_ANYWAY : BACK_TO_REVIEW;
    const answer = buttons.includes(wanted) ? wanted : undefined;
    this.dialogs.push({ severity, message: String(message), buttons, answer });
    return Promise.resolve(answer);
  }

  private stampLog(): void {
    const lines = hostCapture().logLines;
    const at = Date.now();
    for (; this.logSeen < lines.length; this.logSeen += 1) this.record.log.push({ at, line: lines[this.logSeen] });
  }

  async run(): Promise<void> {
    try {
      for (const { name, port } of this.plan.listeners) {
        step(`listener ${name} starts on port ${port}`);
        this.servers.push(await startListener(name, port, this.headers));
      }
      const extension = vscode.extensions.getExtension(this.plan.extensionId);
      if (extension === undefined) throw new Error(`${this.plan.extensionId} is not installed in this profile.`);
      if (this.activeAtStart) {
        throw new Error(
          `${this.plan.extensionId} had activated before the driver wrapped its API, so the capture saw none of its start.`,
        );
      }
      step(`activates ${this.plan.extensionId}`);
      await extension.activate();
      this.record.extension = { version: extension.packageJSON.version, path: extension.extensionPath };
      step(`activated ${this.record.extension.version} from ${this.record.extension.path}`);
      this.record.extensionsDirAtActivation = readdirSync(dirname(extension.extensionPath)).sort();
      for (const walk of this.plan.walks) this.record.walks.push(await this.walk(walk));
      step("lists the Connections root");
      this.record.root = await this.describe(await this.children(undefined));
      for (const id of this.plan.opens) this.record.opens.push(await this.open(id));
      if (this.plan.selectRows !== undefined) this.record.selectRows = await this.selectRows(this.plan.selectRows);
      if (this.plan.bindEditor !== undefined) this.record.boundDocuments = await this.bind(this.plan.bindEditor);
      if (this.plan.refreshThenOpen !== undefined) {
        step("Refresh");
        await within(vscode.commands.executeCommand(COMMANDS.refresh), "Refresh");
        this.record.opens.push(await this.open(this.plan.refreshThenOpen));
      }
      step("reads the commands");
      const commands = await vscode.commands.getCommands(true);
      this.record.commands = commands.filter((command) => command.startsWith("libredb.")).sort();
      step("counts the backend children");
      this.record.backendChildren = await backendChildren();
    } catch (error) {
      step(`failed: ${firstLine(error)}`);
      this.record.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
      throw error;
    } finally {
      clearInterval(this.logTimer);
      this.stampLog();
      for (const [name, seen] of this.headers) this.record.headers[name] = seen;
      writeFileSync(this.plan.resultFile, `${JSON.stringify(this.record, null, 2)}\n`);
      step(`record written: ${this.plan.resultFile}`);
      for (const server of this.servers) server.close();
    }
  }

  /**
   * Plays Add Connection: the engine by its type, details over a paste, More Options from the first field's box into
   * Review, there each field of the walk and then Test and Continue; a degraded pass is saved under the walk's name, a
   * failure returns to Review, which Escape closes.
   */
  private async walk(walk: Walk): Promise<WalkRecord> {
    step(`walk ${walk.type} (${walk.name}) starts Add Connection`);
    const record: WalkRecord = { type: walk.type, name: walk.name, enginePick: [], dialogs: [] };
    this.dialogs = record.dialogs;
    const pending = [...walk.fields];
    let editing: string | undefined;
    let engineChosen = false;
    let reviewed = false;
    let tested = false;
    let settled = false;
    // Inputs are read by their index in the order shown, so no wait outlives the walk that started it.
    let index = this.screen.shown.length;
    const command = Promise.resolve(vscode.commands.executeCommand<string | undefined>(COMMANDS.addConnection)).then(
      (id) => {
        settled = true;
        return id;
      },
    );
    try {
      for (;;) {
        await until(
          () => settled || this.screen.shown.length > index,
          () =>
            `the ${walk.type} walk's next input after ${JSON.stringify(this.screen.shown.map((each) => each.title))}`,
        );
        if (this.screen.shown.length <= index) break;
        const next = this.screen.shown[index];
        index += 1;
        step(
          `walk ${walk.type}: ${next instanceof ScriptedInputBox ? "box" : next instanceof ScriptedQuickPick ? "pick" : "input"} "${next.title}" shown`,
        );
        if (next instanceof ScriptedQuickPick) {
          const pick = next;
          // The test's pick is shown busy and disabled until the test answers; it takes no answer.
          if (!pick.enabled) continue;
          await until(
            () => !pick.busy && pick.items.length > 0,
            () => `the pick "${pick.title}" to list its items`,
          );
          const ids = pick.items.map(idOf);
          if (!engineChosen) {
            record.enginePick = ids.filter((id): id is string => id !== undefined);
            engineChosen = true;
            this.choose(pick, walk.type);
          } else if (ids.includes("details") && ids.includes("paste")) {
            this.choose(pick, "details");
          } else if (ids.includes("test")) {
            const field = pending.shift();
            if (field !== undefined) {
              editing = field.value;
              this.choose(pick, `field:${field.name}`);
            } else if (!tested) {
              tested = true;
              this.choose(pick, "test");
            } else {
              // Back to Review after a failed test: Escape ends the flow with nothing saved.
              pick.hide();
            }
          } else {
            throw new Error(`The ${walk.type} walk met the pick "${pick.title}" listing ${JSON.stringify(ids)}.`);
          }
        } else if (next instanceof ScriptedInputBox) {
          const box = next;
          if (editing !== undefined) {
            box.typed(editing);
            editing = undefined;
            box.accepted();
          } else if (!reviewed) {
            const more = box.buttons.find((button) => button.tooltip === MORE_OPTIONS_TOOLTIP);
            if (more === undefined) throw new Error(`The box "${box.title}" has no More Options button.`);
            reviewed = true;
            box.pressed(more);
          } else if (tested) {
            box.typed(walk.name);
            box.accepted();
          } else {
            throw new Error(`The ${walk.type} walk met the box "${box.title}" out of turn.`);
          }
          if (box.validationMessage !== undefined && box.visible) {
            throw new Error(`The box "${box.title}" refused its value: ${String(box.validationMessage)}`);
          }
        } else {
          throw new Error(`The ${walk.type} walk met an input that is neither a pick nor a box.`);
        }
      }
      step(`walk ${walk.type}: waits for Add Connection to end`);
      const saved = await within(command, `Add Connection of ${walk.type} to end`);
      if (saved !== undefined) record.savedId = saved;
      if (walk.expect === "saved" && saved === undefined) {
        throw new Error(`The ${walk.type} walk saved nothing; its dialogs: ${JSON.stringify(record.dialogs)}.`);
      }
      if (walk.expect === "refused" && saved !== undefined) {
        throw new Error(`The ${walk.type} walk was meant to fail its test, and saved ${saved}.`);
      }
      return record;
    } finally {
      this.dialogs = undefined;
    }
  }

  /** Chooses the item of this id in the pick on screen and presses Enter. */
  private choose(pick: ScriptedQuickPick<vscode.QuickPickItem>, id: string): void {
    const item = pick.items.find((each) => idOf(each) === id);
    if (item === undefined) {
      throw new Error(`The pick "${pick.title}" has no item ${id}; it lists ${JSON.stringify(pick.items.map(idOf))}.`);
    }
    step(`pick "${pick.title}": chooses ${id}`);
    pick.activeItems = [item];
    pick.selectedItems = [item];
    pick.accepted();
  }

  private async children(node: unknown): Promise<unknown[]> {
    const { provider } = connectionsTree();
    return ((await within(Promise.resolve(provider.getChildren(node)), "the tree's children")) ?? []) as unknown[];
  }

  private async describe(nodes: readonly unknown[]): Promise<NodeRecord[]> {
    const { provider } = connectionsTree();
    return await Promise.all(
      nodes.map(async (node) => {
        const item = await provider.getTreeItem(node);
        const fields = node as { id?: string; connectionId?: string; node?: string; message?: string; reason?: string };
        const label = typeof item.label === "string" ? item.label : (item.label?.label ?? "");
        return {
          id: fields.id,
          connectionId: fields.connectionId,
          kind: fields.node,
          label,
          description: typeof item.description === "string" ? item.description : undefined,
          contextValue: item.contextValue,
          tooltip: textOf(item.tooltip),
          message: fields.message ?? fields.reason,
        };
      }),
    );
  }

  /** The root node of the connection id. */
  private async rootNode(connectionId: string): Promise<unknown> {
    const wanted = `c/${encodeURIComponent(connectionId)}`;
    const node = (await this.children(undefined)).find((each) => (each as { id?: string }).id === wanted);
    if (node === undefined) throw new Error(`The Connections tree lists no ${connectionId}.`);
    return node;
  }

  /** Expands the connection's node, which opens it, and counts every box shown meanwhile. */
  private async open(connectionId: string): Promise<OpenRecord> {
    step(`opens ${connectionId}`);
    const node = await this.rootNode(connectionId);
    const boxes = this.record.secretBoxes.length;
    const inputs = this.screen.shown.length;
    const children = await this.describe(await this.children(node));
    return {
      connectionId,
      boxes: this.record.secretBoxes.length - boxes + this.screen.shown.length - inputs,
      children,
    };
  }

  /** The first node under the connection, breadth first and four levels down, whose item is the relation of that name. */
  private async relationNode(connectionId: string, relation: string): Promise<unknown> {
    const { provider } = connectionsTree();
    let level: unknown[] = [await this.rootNode(connectionId)];
    for (let depth = 0; depth < 4; depth += 1) {
      const next: unknown[] = [];
      for (const node of level) {
        for (const child of await this.children(node)) {
          const item = await provider.getTreeItem(child);
          if (item.label === relation && /\brole=relation\b/.test(item.contextValue ?? "")) return child;
          if (item.collapsibleState !== vscode.TreeItemCollapsibleState.None) next.push(child);
        }
      }
      level = next;
    }
    throw new Error(`No relation ${relation} under ${connectionId} within four levels.`);
  }

  /** Select Rows on the relation, with the Results view resolved first; answers the first page the host posted. */
  private async selectRows(target: { connectionId: string; relation: string }): Promise<DriverRecord["selectRows"]> {
    step(`Select Rows: finds ${target.relation} under ${target.connectionId}`);
    const node = await this.relationNode(target.connectionId, target.relation);
    const results = hostCapture().results();
    step("Select Rows: focuses the Results view");
    await within(vscode.commands.executeCommand(`${RESULTS_VIEW}.focus`), "the Results view to focus");
    await until(
      () => results.received.some((message) => (message as { type?: unknown }).type === "ready"),
      () => "the Results view's ready",
    );
    const from = results.posted.length;
    step("Select Rows: runs");
    await within(vscode.commands.executeCommand(COMMANDS.selectRows, node), "Select Rows");
    const pageOf = (message: unknown) =>
      (message as { page?: { rows: unknown[]; pagination: { hasMore: boolean } } }).page;
    await until(
      () => results.posted.slice(from).some((message) => pageOf(message) !== undefined),
      () => `a page after Select Rows; posted ${JSON.stringify(results.posted.slice(from))}`,
    );
    const page = pageOf(results.posted.slice(from).find((message) => pageOf(message) !== undefined));
    return { rows: page?.rows.length ?? 0, hasMore: page?.pagination.hasMore ?? false };
  }

  /** New Query on the connection, then the bound documents the extension last published. */
  private async bind(target: { connectionId: string }): Promise<readonly string[]> {
    step(`New Query on ${target.connectionId}`);
    const node = await this.rootNode(target.connectionId);
    await within(vscode.commands.executeCommand(COMMANDS.newQuery, node), "New Query");
    const bound = () => hostCapture().contexts.findLast((context) => context.key === CONTEXT_KEYS.boundDocuments);
    await until(
      () => ((bound()?.value as readonly string[] | undefined) ?? []).length > 0,
      () => `${CONTEXT_KEYS.boundDocuments} to name the new editor`,
    );
    return bound()?.value as readonly string[];
  }
}

/** How many children of this extension host run dist/backend.js, from ps --ppid, which the Linux job answers. */
async function backendChildren(): Promise<number> {
  try {
    const { stdout } = await promisify(execFile)("ps", ["-o", "args=", "--ppid", String(process.pid)]);
    return stdout.split("\n").filter((line) => line.includes("dist/backend.js")).length;
  } catch (error) {
    // ps exits 1, printing nothing, when the process has no children at all.
    if ((error as { code?: unknown; stdout?: unknown }).code === 1 && (error as { stdout?: unknown }).stdout === "") {
      return 0;
    }
    throw error;
  }
}

/**
 * The entry the stub calls; its synchronous part installs the capture. A throw is written to the record as its error,
 * which fails the phase.
 */
export async function run(): Promise<void> {
  const file = process.env[PLAN_VARIABLE];
  if (file === undefined) throw new Error(`${PLAN_VARIABLE} names no plan file.`);
  const plan = JSON.parse(readFileSync(file, "utf8")) as Plan;
  step(`runs the ${plan.phase} phase's plan ${file}`);
  await new Driver(plan).run();
}
