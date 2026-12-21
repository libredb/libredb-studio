/**
 * The fake `vscode` module of the unit leg: `tsconfig.test.json` maps the `vscode` specifier here, so host code under
 * test calls these doubles instead of a real extension host.
 * It implements only the surface the host code calls, and each export is typed against `@types/vscode`, so a fake that
 * disagrees with the 1.120.0 typings fails the typecheck.
 * The e2e leg checks the real API behind it.
 */
import { posix } from "node:path";
import type * as vscode from "vscode";
import { FakeTextDocument } from "./documents";
import { ScriptedQuickInputs } from "./quick-input";
import { MemorySecretStorage } from "./secret-storage";

/** A log channel the fake `window` created, with what a test needs to read back. */
export interface FakeLogOutputChannel extends vscode.LogOutputChannel {
  /** The options `createOutputChannel` received. */
  readonly options: unknown;
  /** What `info`, `warn` and `error` wrote, as `[level, message]`, in order. */
  readonly lines: [string, string][];
  /** How many times `show` ran. */
  shown: number;
  /** Whether `dispose` ran. */
  disposed: boolean;
}

/** Every channel `window.createOutputChannel` created since the last reset, in order. */
export const outputChannels: FakeLogOutputChannel[] = [];

/** The commands registered and not yet disposed, by id. */
export const registeredCommands = new Map<string, (...args: unknown[]) => unknown>();

/** A notification `window.showInformationMessage`, `window.showWarningMessage` or `window.showErrorMessage` showed. */
export interface ShownMessage {
  readonly level: "info" | "warning" | "error";
  readonly message: string;
  /** Present only when the caller passed MessageOptions, a modal dialog's among them. */
  readonly options?: vscode.MessageOptions;
  readonly items: readonly string[];
}

/** Every notification shown since the last reset, in order. */
export const shownMessages: ShownMessage[] = [];

/** How the fake person answers a notification: the item they choose, or undefined when they dismiss it. */
type MessageAnswer = (shown: ShownMessage) => string | undefined;

let answerMessage: MessageAnswer = () => undefined;

/** Scripts the answer to every notification shown from now on. */
export function answerMessages(answer: MessageAnswer): void {
  answerMessage = answer;
}

/** The real overloads take MessageOptions before the items, as an object where an item is a string. */
function show(
  level: ShownMessage["level"],
  message: string,
  rest: (string | vscode.MessageOptions)[],
): Thenable<string | undefined> {
  const [first, ...others] = rest;
  const shown: ShownMessage =
    typeof first === "object"
      ? { level, message, options: first, items: others as string[] }
      : { level, message, items: rest as string[] };
  shownMessages.push(shown);
  return Promise.resolve(answerMessage(shown));
}

/** An input box `window.showInputBox` showed, by the options it was given. */
export const shownInputBoxes: vscode.InputBoxOptions[] = [];

/** How the fake person answers an input box: what they type, or undefined for Escape. */
type InputBoxAnswer = (options: vscode.InputBoxOptions) => string | undefined;

let answerInputBox: InputBoxAnswer = () => undefined;

/** Scripts the answer to every input box shown from now on. */
export function answerInputBoxes(answer: InputBoxAnswer): void {
  answerInputBox = answer;
}

/** A quick pick `window.showQuickPick` showed: its items, resolved, and its options. */
export interface ShownQuickPick {
  readonly items: readonly vscode.QuickPickItem[];
  readonly options: vscode.QuickPickOptions | undefined;
}

/** Every quick pick `window.showQuickPick` showed since the last reset, in order. */
export const shownQuickPicks: ShownQuickPick[] = [];

/** How the fake person answers a quick pick: the item they choose, or undefined for Escape. */
type QuickPickAnswer = (shown: ShownQuickPick) => vscode.QuickPickItem | undefined;

let answerQuickPick: QuickPickAnswer = () => undefined;

/** Scripts the answer to every quick pick `window.showQuickPick` shows from now on. */
export function answerQuickPicks(answer: QuickPickAnswer): void {
  answerQuickPick = answer;
}

export class Disposable implements vscode.Disposable {
  constructor(private readonly callOnDispose: () => void) {}

  dispose(): void {
    this.callOnDispose();
  }
}

class LogChannel implements FakeLogOutputChannel {
  // LogLevel.Info: the enum is a runtime value of the real module, which this fake does not load.
  readonly logLevel = 3 as vscode.LogLevel;
  readonly lines: [string, string][] = [];
  shown = 0;
  disposed = false;

  constructor(
    readonly name: string,
    readonly options: unknown,
  ) {}

  onDidChangeLogLevel: vscode.Event<vscode.LogLevel> = () => new Disposable(() => {});
  trace(): void {}
  debug(): void {}
  info(message: string): void {
    this.lines.push(["info", message]);
  }
  warn(message: string): void {
    this.lines.push(["warn", message]);
  }
  error(error: string | Error): void {
    this.lines.push(["error", String(error)]);
  }
  append(): void {}
  appendLine(): void {}
  replace(): void {}
  clear(): void {}
  show(): void {
    this.shown += 1;
  }
  hide(): void {}
  dispose(): void {
    this.disposed = true;
  }
}

/**
 * vscode.ThemeIcon: an icon of the current theme, by its id.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class ThemeIcon {
  constructor(
    readonly id: string,
    readonly color?: vscode.ThemeColor,
  ) {}
}

/**
 * vscode.ThemeColor: a colour of the current theme, by its id.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class ThemeColor implements vscode.ThemeColor {
  constructor(readonly id: string) {}
}

/**
 * vscode.Uri, as far as the host builds or reads one: a file path and POSIX joins below it, and the `file:` and
 * `untitled:` URIs a document carries.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class Uri implements vscode.Uri {
  readonly query = "";
  readonly fragment = "";

  private constructor(
    readonly scheme: "file" | "untitled" | "https",
    readonly path: string,
    readonly authority = "",
  ) {}

  get fsPath(): string {
    return this.path;
  }

  with(): vscode.Uri {
    throw new Error("The fake Uri has no with(); no host code calls it.");
  }

  toString(): string {
    if (this.scheme === "untitled") return `untitled:${this.path}`;
    return `${this.scheme}://${this.authority}${this.path}`;
  }

  toJSON(): unknown {
    return { scheme: this.scheme, path: this.path };
  }

  static file(path: string): Uri {
    return new Uri("file", path);
  }

  /** `file:///<path>` or `untitled:<name>`; any other text throws, since no test needs it. */
  static parse(value: string): Uri {
    if (value.startsWith("file://")) return new Uri("file", value.slice("file://".length));
    if (value.startsWith("untitled:")) return new Uri("untitled", value.slice("untitled:".length));
    throw new Error(`The fake Uri.parse reads file: and untitled: URIs only, not ${value}.`);
  }

  /** An `https:` URI from its authority and path, as a webview resource URI is built; any other scheme throws. */
  static from(components: { readonly scheme: string; readonly authority?: string; readonly path?: string }): Uri {
    if (components.scheme !== "https")
      throw new Error(`The fake Uri.from builds https: URIs only, not ${components.scheme}.`);
    return new Uri("https", components.path ?? "", components.authority ?? "");
  }

  static joinPath(base: Uri, ...parts: string[]): Uri {
    return new Uri(base.scheme, posix.join(base.path, ...parts));
  }
}

/**
 * vscode.Position: a zero-based line and character.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class Position implements Pick<vscode.Position, "line" | "character"> {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

/**
 * vscode.Range: its start and end positions.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class Range implements Pick<vscode.Range, "start" | "end"> {
  constructor(
    readonly start: vscode.Position,
    readonly end: vscode.Position,
  ) {}
}

/**
 * vscode.TreeItemCollapsibleState, with the real enum's values.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export enum TreeItemCollapsibleState {
  None = 0,
  Collapsed = 1,
  Expanded = 2,
}

/**
 * vscode.TreeItem: the fields a tree data provider sets, read back by a test.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class TreeItem implements vscode.TreeItem {
  id?: string;
  description?: string | boolean;
  tooltip?: string | vscode.MarkdownString;
  iconPath?: vscode.TreeItem["iconPath"];
  contextValue?: string;
  command?: vscode.Command;

  constructor(
    readonly label: string | vscode.TreeItemLabel,
    readonly collapsibleState?: vscode.TreeItemCollapsibleState,
  ) {}
}

/** One appendText or appendMarkdown call a MarkdownString received. */
export interface MarkdownPart {
  readonly kind: "text" | "markdown";
  readonly value: string;
}

/**
 * vscode.MarkdownString, recording each appendText and appendMarkdown call in `parts` so a test can tell escaped text
 * from markdown.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class MarkdownString implements vscode.MarkdownString {
  value = "";
  isTrusted?: boolean;
  readonly parts: MarkdownPart[] = [];

  appendText(value: string): MarkdownString {
    this.parts.push({ kind: "text", value });
    this.value += value.replace(/[\\`*_{}[\]()#+\-.!<>|~]/g, "\\$&");
    return this;
  }

  appendMarkdown(value: string): MarkdownString {
    this.parts.push({ kind: "markdown", value });
    this.value += value;
    return this;
  }

  appendCodeblock(): MarkdownString {
    throw new Error("The fake MarkdownString has no appendCodeblock(); no host code calls it.");
  }
}

/**
 * vscode.QuickInputButtons: the Back button, one object for the whole host, as in VS Code.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export const QuickInputButtons = { Back: { iconPath: new ThemeIcon("arrow-left") } } satisfies Pick<
  typeof vscode.QuickInputButtons,
  "Back"
>;

/**
 * vscode.QuickPickItemKind, with the real enum's values.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export enum QuickPickItemKind {
  Separator = -1,
  Default = 0,
}

/**
 * vscode.ProgressLocation, with the real enum's values.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export enum ProgressLocation {
  SourceControl = 1,
  Window = 10,
  Notification = 15,
}

/**
 * vscode.ColorThemeKind, with the real values.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export enum ColorThemeKind {
  Light = 1,
  Dark = 2,
  HighContrast = 3,
  HighContrastLight = 4,
}

/** The authority VS Code 1.120 serves a local webview resource from. */
const WEBVIEW_RESOURCE_AUTHORITY = "file+.vscode-resource.vscode-cdn.net";

/**
 * A webview view as VS Code hands one to `resolveWebviewView`: its webview records what is posted and answers true,
 * `receive` fires `onDidReceiveMessage`, `dispose` fires `onDidDispose`, and `show` records its argument.
 */
export class FakeWebviewView implements vscode.WebviewView {
  readonly viewType = "libredb.results";
  title: string | undefined = undefined;
  description: string | undefined = undefined;
  badge: vscode.ViewBadge | undefined = undefined;
  /** Whether the view is visible; a test sets it. */
  visible = true;
  /** Every message `webview.postMessage` received, in order. */
  readonly posted: unknown[] = [];
  /** What `webview.postMessage` answers; a test sets it. */
  postAnswer = true;
  /** Every `show` call's preserveFocus argument, in order. */
  readonly shows: (boolean | undefined)[] = [];
  private readonly messages = new EventEmitter<unknown>();
  private readonly disposals = new EventEmitter<void>();
  private readonly visibility = new EventEmitter<void>();
  readonly onDidDispose = this.disposals.event;
  readonly onDidChangeVisibility = this.visibility.event;
  readonly webview: vscode.Webview;

  constructor() {
    this.webview = {
      options: {},
      html: "",
      cspSource: "'self' https://*.vscode-cdn.net",
      onDidReceiveMessage: this.messages.event,
      postMessage: (message: unknown): Thenable<boolean> => {
        this.posted.push(message);
        return Promise.resolve(this.postAnswer);
      },
      asWebviewUri: (localResource: vscode.Uri): vscode.Uri =>
        Uri.from({ scheme: "https", authority: WEBVIEW_RESOURCE_AUTHORITY, path: localResource.path }),
    };
  }

  /** Fires `webview.onDidReceiveMessage` with raw, as the webview's postMessage does. */
  receive(raw: unknown): void {
    this.messages.fire(raw);
  }

  show(preserveFocus?: boolean): void {
    this.shows.push(preserveFocus);
  }

  /** Fires `onDidDispose`, as hiding the view from its context menu does. */
  dispose(): void {
    this.disposals.fire();
  }
}

/** One `window.registerWebviewViewProvider` call's three arguments. */
export interface RegisteredWebviewView {
  readonly viewId: string;
  readonly provider: vscode.WebviewViewProvider;
  readonly options: Parameters<typeof vscode.window.registerWebviewViewProvider>[2];
}

/** Every `window.registerWebviewViewProvider` call since the last reset, in order. */
export const registeredWebviewViews: RegisteredWebviewView[] = [];

/** Sets `window.activeColorTheme` to the kind and fires `onDidChangeActiveColorTheme`, as switching themes does. */
export function setColorTheme(kind: ColorThemeKind): void {
  window.activeColorTheme = { kind };
  colorThemeChanges.fire(window.activeColorTheme);
}

/** Every `window.setStatusBarMessage` call since the last reset, as [text, hideAfterTimeout], in order. */
export const statusBarMessages: [string, number | undefined][] = [];

/** Every text `env.clipboard.writeText` received since the last reset, in order. */
export const clipboardWrites: string[] = [];

let answerClipboardWrite: () => Promise<void> = () => Promise.resolve();

/** Scripts how every `env.clipboard.writeText` from now on settles. */
export function answerClipboard(answer: () => Promise<void>): void {
  answerClipboardWrite = answer;
}

/**
 * vscode.env, as far as the host reads it: a clipboard whose writes record and settle as scripted, and whose read
 * answers the last text written.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export const env = {
  clipboard: {
    readText: (): Thenable<string> => Promise.resolve(clipboardWrites.at(-1) ?? ""),
    writeText: (text: string): Thenable<void> => {
      clipboardWrites.push(text);
      return answerClipboardWrite();
    },
  },
} satisfies Pick<typeof vscode.env, "clipboard">;

/** One `window.withProgress` call: its options, and whether its task has settled. */
export interface ProgressRun {
  readonly options: vscode.ProgressOptions;
  settled: boolean;
}

/** Every `window.withProgress` call since the last reset, in order. */
export const progressRuns: ProgressRun[] = [];

/** A decoration type `window.createTextEditorDecorationType` created: its options, and whether it was disposed. */
export interface FakeDecorationType extends vscode.TextEditorDecorationType {
  readonly options: vscode.DecorationRenderOptions;
  disposed: boolean;
}

/** Every decoration type `window.createTextEditorDecorationType` created since the last reset, in order. */
export const decorationTypes: FakeDecorationType[] = [];

/** Every `window.showTextDocument` call since the last reset, as [document, options], in order. */
export const shownDocuments: [vscode.TextDocument, vscode.TextDocumentShowOptions | undefined][] = [];

/** A tree view `window.createTreeView` created: its id, its options, what it revealed, and whether it was disposed. */
export interface FakeTreeView {
  readonly viewId: string;
  readonly options: vscode.TreeViewOptions<unknown>;
  readonly revealed: [unknown, unknown][];
  disposed: boolean;
}

/** Every tree view `window.createTreeView` created since the last reset, in order. */
export const treeViews: FakeTreeView[] = [];

/**
 * vscode.StatusBarAlignment, with the real enum's values.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}

/** A status bar item `window.createStatusBarItem` created: its creation arguments, what the host set, and its show and hide counts. */
export interface FakeStatusBarItem extends vscode.StatusBarItem {
  readonly alignment: vscode.StatusBarAlignment;
  readonly priority: number | undefined;
  visible: boolean;
  shown: number;
  hidden: number;
  disposed: boolean;
}

/** Every status bar item `window.createStatusBarItem` created since the last reset, in order. */
export const statusBarItems: FakeStatusBarItem[] = [];

/** Sets `window.activeTextEditor` and fires `onDidChangeActiveTextEditor`, as switching editors does. */
export function setActiveTextEditor(editor: vscode.TextEditor | undefined): void {
  window.activeTextEditor = editor;
  activeEditorChanges.fire(editor);
}

/** Every EventEmitter created since the last reset, in order, the fake's own included. */
export const createdEmitters: EventEmitter<unknown>[] = [];

/** Every `executeCommand("setContext", key, value)` since the last reset, as [key, value], in order. */
export const contextKeyCalls: [string, unknown][] = [];

/** The quick inputs `window.createQuickPick` and `window.createInputBox` created since the last reset, scripted by a test. */
export const quickInputs = new ScriptedQuickInputs(QuickInputButtons.Back);

/**
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export const window = {
  /** The active editor; a test sets it. */
  activeTextEditor: undefined as vscode.TextEditor | undefined,
  /** The visible editors; a test sets them. */
  visibleTextEditors: [] as readonly vscode.TextEditor[],
  /** The active colour theme; setColorTheme changes it. */
  activeColorTheme: { kind: ColorThemeKind.Dark } as vscode.ColorTheme,
  // Subscribes when called: the emitter is declared after the EventEmitter class this object precedes.
  onDidChangeActiveColorTheme: ((listener, thisArgs?, disposables?) =>
    colorThemeChanges.event(listener, thisArgs, disposables)) as typeof vscode.window.onDidChangeActiveColorTheme,
  // The host passes a timeout only; the Thenable form is never called.
  setStatusBarMessage: ((text: string, hideAfterTimeout?: number) => {
    statusBarMessages.push([text, hideAfterTimeout]);
    return new Disposable(() => {});
  }) as unknown as typeof vscode.window.setStatusBarMessage,
  registerWebviewViewProvider(
    viewId: string,
    provider: vscode.WebviewViewProvider,
    options?: Parameters<typeof vscode.window.registerWebviewViewProvider>[2],
  ): Disposable {
    registeredWebviewViews.push({ viewId, provider, options });
    return new Disposable(() => {});
  },
  // Subscribes when called: the emitter is declared after the EventEmitter class this object precedes.
  onDidChangeActiveTextEditor: ((listener, thisArgs?, disposables?) =>
    activeEditorChanges.event(listener, thisArgs, disposables)) as typeof vscode.window.onDidChangeActiveTextEditor,
  // The host passes the id form only; the other overload is never called.
  createStatusBarItem: ((id: string, alignment?: vscode.StatusBarAlignment, priority?: number): FakeStatusBarItem => {
    const item = {
      id,
      alignment: alignment ?? StatusBarAlignment.Left,
      priority,
      name: undefined,
      text: "",
      tooltip: undefined,
      tooltip2: undefined,
      color: undefined,
      backgroundColor: undefined,
      command: undefined,
      accessibilityInformation: undefined,
      visible: false,
      shown: 0,
      hidden: 0,
      disposed: false,
      show: () => {
        item.visible = true;
        item.shown += 1;
      },
      hide: () => {
        item.visible = false;
        item.hidden += 1;
      },
      dispose: () => {
        item.disposed = true;
      },
    } as FakeStatusBarItem;
    statusBarItems.push(item);
    return item;
  }) as unknown as typeof vscode.window.createStatusBarItem,
  // Records the call and answers no editor: the host code reads none from it.
  showTextDocument: ((document: vscode.TextDocument, options?: vscode.TextDocumentShowOptions) => {
    shownDocuments.push([document, options]);
    return Promise.resolve(undefined);
  }) as unknown as typeof vscode.window.showTextDocument,
  createTextEditorDecorationType(options: vscode.DecorationRenderOptions): FakeDecorationType {
    const type: FakeDecorationType = {
      key: `decoration-${decorationTypes.length + 1}`,
      options,
      disposed: false,
      dispose: () => {
        type.disposed = true;
      },
    };
    decorationTypes.push(type);
    return type;
  },
  createOutputChannel(name: string, options?: unknown): FakeLogOutputChannel {
    const channel = new LogChannel(name, options);
    outputChannels.push(channel);
    return channel;
  },
  // The real overloads answer the item type each caller passes; the fake answers whatever the test scripted.
  showInformationMessage: ((message: string, ...rest: (string | vscode.MessageOptions)[]) =>
    show("info", message, rest)) as typeof vscode.window.showInformationMessage,
  showWarningMessage: ((message: string, ...rest: (string | vscode.MessageOptions)[]) =>
    show("warning", message, rest)) as typeof vscode.window.showWarningMessage,
  showErrorMessage: ((message: string, ...rest: (string | vscode.MessageOptions)[]) =>
    show("error", message, rest)) as typeof vscode.window.showErrorMessage,
  showInputBox(options: vscode.InputBoxOptions = {}): Thenable<string | undefined> {
    shownInputBoxes.push(options);
    return Promise.resolve(answerInputBox(options));
  },
  // The real overloads answer the item type each caller passes; the fake answers the item the test scripted.
  showQuickPick: (async (
    items: readonly (string | vscode.QuickPickItem)[] | Thenable<readonly (string | vscode.QuickPickItem)[]>,
    options?: vscode.QuickPickOptions,
  ) => {
    // The host code passes QuickPickItems only.
    const shown: ShownQuickPick = { items: (await items) as readonly vscode.QuickPickItem[], options };
    shownQuickPicks.push(shown);
    return answerQuickPick(shown);
  }) as typeof vscode.window.showQuickPick,
  createQuickPick<T extends vscode.QuickPickItem>(): vscode.QuickPick<T> {
    return quickInputs.createQuickPick<T>();
  },
  createInputBox(): vscode.InputBox {
    return quickInputs.createInputBox();
  },
  // Answers a TreeView whose reveal and dispose record; the host calls nothing else on it.
  createTreeView<T>(viewId: string, options: vscode.TreeViewOptions<T>): vscode.TreeView<T> {
    const view: FakeTreeView = {
      viewId,
      options: options as vscode.TreeViewOptions<unknown>,
      revealed: [],
      disposed: false,
    };
    treeViews.push(view);
    return {
      reveal: async (element: T, revealOptions?: unknown) => {
        view.revealed.push([element, revealOptions]);
      },
      dispose: () => {
        view.disposed = true;
      },
    } as unknown as vscode.TreeView<T>;
  },
  // Runs the task at once with a progress that reports nowhere and a token never cancelled, and records when it settles.
  withProgress<R>(
    options: vscode.ProgressOptions,
    task: (
      progress: vscode.Progress<{ message?: string; increment?: number }>,
      token: vscode.CancellationToken,
    ) => Thenable<R>,
  ): Thenable<R> {
    const run: ProgressRun = { options, settled: false };
    progressRuns.push(run);
    const token = new CancellationTokenSource().token;
    return Promise.resolve(task({ report: () => {} }, token)).finally(() => {
      run.settled = true;
    });
  },
} satisfies Pick<
  typeof vscode.window,
  | "activeTextEditor"
  | "onDidChangeActiveTextEditor"
  | "createStatusBarItem"
  | "visibleTextEditors"
  | "showTextDocument"
  | "createTextEditorDecorationType"
  | "createOutputChannel"
  | "showInformationMessage"
  | "showWarningMessage"
  | "showErrorMessage"
  | "showInputBox"
  | "showQuickPick"
  | "createQuickPick"
  | "createInputBox"
  | "withProgress"
  | "createTreeView"
  | "activeColorTheme"
  | "onDidChangeActiveColorTheme"
  | "registerWebviewViewProvider"
  | "setStatusBarMessage"
>;

/**
 * vscode.EventEmitter: listeners run in the order they subscribed, each until its Disposable is disposed.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class EventEmitter<T> implements vscode.EventEmitter<T> {
  private listeners: ((event: T) => unknown)[] = [];
  /** Whether dispose() was called. */
  disposed = false;

  constructor() {
    createdEmitters.push(this as EventEmitter<unknown>);
  }

  readonly event: vscode.Event<T> = (listener, thisArgs?, disposables?) => {
    const bound = (event: T) => listener.call(thisArgs, event);
    this.listeners.push(bound);
    const disposable = new Disposable(() => {
      this.listeners = this.listeners.filter((each) => each !== bound);
    });
    disposables?.push(disposable);
    return disposable;
  };

  fire(data: T): void {
    for (const listener of [...this.listeners]) listener(data);
  }

  dispose(): void {
    this.listeners = [];
    this.disposed = true;
  }
}

/**
 * vscode.CancellationTokenSource: cancel() sets the token's flag and fires onCancellationRequested once.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export class CancellationTokenSource implements vscode.CancellationTokenSource {
  private readonly cancellations = new EventEmitter<void>();
  readonly token: vscode.CancellationToken = {
    isCancellationRequested: false,
    onCancellationRequested: this.cancellations.event,
  };

  cancel(): void {
    if (this.token.isCancellationRequested) return;
    this.token.isCancellationRequested = true;
    this.cancellations.fire();
  }

  dispose(): void {
    this.cancellations.dispose();
  }
}

export const commands = {
  registerCommand(command: string, callback: (...args: unknown[]) => unknown): Disposable {
    if (registeredCommands.has(command)) {
      throw new Error(`command '${command}' already exists`);
    }
    registeredCommands.set(command, callback);
    return new Disposable(() => registeredCommands.delete(command));
  },
  executeCommand<T = unknown>(command: string, ...rest: unknown[]): Thenable<T> {
    // VS Code's own command, which no extension registers.
    if (command === "setContext") {
      contextKeyCalls.push([rest[0] as string, rest[1]]);
      return Promise.resolve(undefined as T);
    }
    const callback = registeredCommands.get(command);
    if (!callback) {
      return Promise.reject(new Error(`command '${command}' not found`));
    }
    // A callback that throws rejects, as VS Code's executeCommand does.
    return new Promise<T>((resolve) => resolve(callback(...rest) as T));
  },
} satisfies Pick<typeof vscode.commands, "registerCommand" | "executeCommand">;

/** An extension context holding only what the host code reads; each call has its own empty MemorySecretStorage. */
export function fakeExtensionContext(extensionPath = "/ext"): Pick<
  vscode.ExtensionContext,
  "subscriptions" | "extensionPath" | "extensionUri" | "secrets" | "globalStorageUri"
> & {
  extension: Pick<vscode.Extension<void>, "id" | "packageJSON">;
} {
  return {
    subscriptions: [],
    extensionPath,
    extensionUri: Uri.file(extensionPath),
    secrets: new MemorySecretStorage(),
    // VS Code's own place is <user data>/User/globalStorage/<id>; the fake keeps it inside the extension's test folder.
    globalStorageUri: Uri.file(posix.join(extensionPath, "global-storage")),
    extension: { id: "libredb.libredb-studio", packageJSON: { version: "0.6.0" } },
  };
}

/**
 * vscode.ConfigurationTarget, with the real enum's values.
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}

/** The settings the fake workspace holds, by full key ("libredb.connections"); a test may set one directly. */
export const settings = new Map<string, unknown>();

/** One `update` a configuration the fake workspace gave out received. */
export interface ConfigurationUpdate {
  readonly section: string | undefined;
  readonly key: string;
  readonly value: unknown;
  readonly target: unknown;
}

/** Every `update` since the last reset, in order. */
export const configurationUpdates: ConfigurationUpdate[] = [];

/** The full key of every `get` since the last reset, in order. */
export const configurationReads: string[] = [];

const activeEditorChanges = new EventEmitter<vscode.TextEditor | undefined>();

const colorThemeChanges = new EventEmitter<vscode.ColorTheme>();

const configurationChanges = new EventEmitter<vscode.ConfigurationChangeEvent>();

const documentOpens = new EventEmitter<vscode.TextDocument>();
const documentCloses = new EventEmitter<vscode.TextDocument>();
const documentSaves = new EventEmitter<vscode.TextDocumentWillSaveEvent>();
const fileRenames = new EventEmitter<vscode.FileRenameEvent>();

/** Fires `onDidOpenTextDocument` for the document, as VS Code does when it opens or reopens one. */
export function openDocument(document: vscode.TextDocument): void {
  documentOpens.fire(document);
}

/** Fires `onDidCloseTextDocument` for the document, as VS Code does when it disposes one. */
export function closeDocument(document: vscode.TextDocument): void {
  documentCloses.fire(document);
}

/** Fires `onWillSaveTextDocument` for the document, as an explicit save does; waitUntil is never called by the host. */
export function saveDocument(document: vscode.TextDocument): void {
  documentSaves.fire({ document, reason: 1, waitUntil: () => {} } as vscode.TextDocumentWillSaveEvent);
}

/** Fires `onDidRenameFiles` with each [oldUri, newUri] pair, as a rename in the explorer does. */
export function renameFiles(...pairs: [string, string][]): void {
  fileRenames.fire({
    files: pairs.map(([oldUri, newUri]) => ({ oldUri: Uri.parse(oldUri), newUri: Uri.parse(newUri) })),
  });
}

/** Every document `workspace.openTextDocument` opened since the last reset, in order. */
export const openedDocuments: FakeTextDocument[] = [];

/** The full key of a setting: "libredb" and "connections" make "libredb.connections". */
function fullKey(section: string | undefined, key: string): string {
  return section === undefined ? key : `${section}.${key}`;
}

/** Fires `onDidChangeConfiguration` for these full keys, as an edit of user settings does. */
export function changeConfiguration(...keys: string[]): void {
  configurationChanges.fire({
    affectsConfiguration: (section) => keys.some((key) => key === section || key.startsWith(`${section}.`)),
  });
}

/**
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export const workspace = {
  getConfiguration(section?: string): vscode.WorkspaceConfiguration {
    return {
      get: (key: string, defaultValue?: unknown) => {
        configurationReads.push(fullKey(section, key));
        return settings.get(fullKey(section, key)) ?? defaultValue;
      },
      has: (key: string) => settings.has(fullKey(section, key)),
      inspect: () => undefined,
      // VS Code fires onDidChangeConfiguration for an extension's own update too.
      update: (key: string, value: unknown, target?: unknown) => {
        configurationUpdates.push({ section, key, value, target });
        settings.set(fullKey(section, key), value);
        changeConfiguration(fullKey(section, key));
        return Promise.resolve();
      },
    };
  },
  onDidChangeConfiguration: configurationChanges.event,
  /** Whether the workspace is trusted; a test sets it false for Restricted Mode. */
  isTrusted: true as boolean,
  // Opens an untitled document, Untitled-<n>, with the given language and content; the host passes no other form.
  openTextDocument: ((options: { language?: string; content?: string }) => {
    const document = new FakeTextDocument(
      Uri.parse(`untitled:Untitled-${openedDocuments.length + 1}`),
      options.content ?? "",
      options.language ?? "plaintext",
    );
    openedDocuments.push(document);
    documentOpens.fire(document.asDocument());
    return Promise.resolve(document.asDocument());
  }) as typeof vscode.workspace.openTextDocument,
  onDidOpenTextDocument: documentOpens.event,
  onDidCloseTextDocument: documentCloses.event,
  onWillSaveTextDocument: documentSaves.event,
  onDidRenameFiles: fileRenames.event,
} satisfies Pick<
  typeof vscode.workspace,
  | "getConfiguration"
  | "onDidChangeConfiguration"
  | "isTrusted"
  | "openTextDocument"
  | "onDidOpenTextDocument"
  | "onDidCloseTextDocument"
  | "onWillSaveTextDocument"
  | "onDidRenameFiles"
>;

/** Every `languages.setTextDocumentLanguage` call since the last reset, as [uri, languageId], in order. */
export const languageChanges: [string, string][] = [];

/**
 * The code under test reaches this through tsconfig.test.json's "vscode" alias, which knip does not read.
 * @public
 */
export const languages = {
  // Sets the language and fires a close and an open of the same uri, as VS Code does.
  setTextDocumentLanguage(document: vscode.TextDocument, languageId: string): Thenable<vscode.TextDocument> {
    languageChanges.push([document.uri.toString(), languageId]);
    documentCloses.fire(document);
    (document as unknown as FakeTextDocument).languageId = languageId;
    documentOpens.fire(document);
    return Promise.resolve(document);
  },
} satisfies Pick<typeof vscode.languages, "setTextDocumentLanguage">;

/**
 * Forget every channel, command, notification, scripted answer, quick input, setting, editor, document, decoration type
 * and language change, and trust the workspace again, so each test starts from an empty host.
 */
export function resetFake(): void {
  outputChannels.length = 0;
  registeredCommands.clear();
  shownMessages.length = 0;
  answerMessage = () => undefined;
  shownInputBoxes.length = 0;
  answerInputBox = () => undefined;
  shownQuickPicks.length = 0;
  answerQuickPick = () => undefined;
  settings.clear();
  configurationUpdates.length = 0;
  configurationReads.length = 0;
  configurationChanges.dispose();
  quickInputs.reset();
  progressRuns.length = 0;
  treeViews.length = 0;
  workspace.isTrusted = true;
  window.activeTextEditor = undefined;
  window.visibleTextEditors = [];
  decorationTypes.length = 0;
  shownDocuments.length = 0;
  openedDocuments.length = 0;
  documentOpens.dispose();
  documentCloses.dispose();
  documentSaves.dispose();
  fileRenames.dispose();
  languageChanges.length = 0;
  statusBarItems.length = 0;
  activeEditorChanges.dispose();
  window.activeColorTheme = { kind: ColorThemeKind.Dark };
  colorThemeChanges.dispose();
  registeredWebviewViews.length = 0;
  statusBarMessages.length = 0;
  clipboardWrites.length = 0;
  answerClipboardWrite = () => Promise.resolve();
  contextKeyCalls.length = 0;
  createdEmitters.length = 0;
}
