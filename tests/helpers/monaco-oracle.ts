/**
 * The real Monaco editor as a test oracle: an editor language's tokens are what `monaco.editor.tokenize` answers, so a
 * language stated as data is compared with a legacy language token by token through the editor that draws both.
 *
 * - `loadMonacoEditor()` loads Monaco's editor API under the test runner's happy-dom window.
 * - `recordingMonaco(monaco)` forwards to the real Monaco and records what a registration hands it.
 * - `lineTokens(monaco, text, languageId)` reads one token name per UTF-16 code unit of each line.
 * - `tokenDifferences(monaco, texts, legacyId, declaredId)` names every run of code units the two languages draw
 *   differently.
 *
 * A file that loads Monaco keeps it for its whole process, which the runner gives each test file alone
 * (tests/run-tests.ts), so a registration in one file never reaches another.
 */
import type * as Monaco from "monaco-editor";

/**
 * Monaco's editor API (`monaco-editor/editor/editor.api.js`, the package's `exports` map), loaded once: the editor
 * without the bundle's languages, so only `plaintext` is registered and a legacy language's own registration is the
 * one in charge. Monaco reads browser globals at load (`window`, `document`, `customElements` among them), and the
 * runner's preload (tests/setup-dom.ts) copies only a fixed list of the happy-dom window's members onto `globalThis`,
 * so each own member of that window `globalThis` lacks is copied first. Under any other environment the import's own
 * error names the member it missed.
 */
export async function loadMonacoEditor(): Promise<typeof Monaco> {
  const window = (globalThis as { window?: object }).window;
  if (window === undefined) throw new Error("loadMonacoEditor runs under the test runner's happy-dom window");
  const target = globalThis as Record<string, unknown>;
  const source = window as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(window)) {
    if (!(key in globalThis)) target[key] = source[key];
  }
  return (await import("monaco-editor/editor/editor.api.js")) as unknown as typeof Monaco;
}

/** What a registration handed the recording Monaco, in call order. */
export interface MonacoRecording {
  readonly monarch: [string, Monaco.languages.IMonarchLanguage][];
  readonly tokensProviders: string[];
  readonly configurations: [string, Monaco.languages.LanguageConfiguration][];
  readonly themes: [string, Monaco.editor.IStandaloneThemeData][];
}

/**
 * An object whose `languages` and `editor` forward to `monaco`'s and record the arguments of
 * `setMonarchTokensProvider`, `setTokensProvider`, `setLanguageConfiguration` and `defineTheme`. It is an own object
 * over copies of the two members, never a patch of Monaco's module or of its members.
 */
export function recordingMonaco(monaco: typeof Monaco): { monaco: typeof Monaco; recording: MonacoRecording } {
  const recording: MonacoRecording = { monarch: [], tokensProviders: [], configurations: [], themes: [] };
  const languages = {
    ...monaco.languages,
    setMonarchTokensProvider: (id: string, grammar: Monaco.languages.IMonarchLanguage) => {
      recording.monarch.push([id, grammar]);
      return monaco.languages.setMonarchTokensProvider(id, grammar);
    },
    setTokensProvider: (id: string, provider: Monaco.languages.TokensProvider) => {
      recording.tokensProviders.push(id);
      return monaco.languages.setTokensProvider(id, provider);
    },
    setLanguageConfiguration: (id: string, configuration: Monaco.languages.LanguageConfiguration) => {
      recording.configurations.push([id, configuration]);
      return monaco.languages.setLanguageConfiguration(id, configuration);
    },
  };
  const editor = {
    ...monaco.editor,
    defineTheme: (name: string, data: Monaco.editor.IStandaloneThemeData) => {
      recording.themes.push([name, data]);
      monaco.editor.defineTheme(name, data);
    },
  };
  return { monaco: { ...monaco, languages, editor } as typeof Monaco, recording };
}

/** The line breaks `monaco.editor.tokenize` splits a text at. */
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * `text` tokenized by Monaco in `languageId`: per line, one token name per UTF-16 code unit. A Monarch token's
 * `.<languageId>` postfix is removed, and Monarch's default token `source` and the empty scope both read `plain`, the
 * editor's foreground.
 */
export function lineTokens(monaco: typeof Monaco, text: string, languageId: string): string[][] {
  const lines = text.split(LINE_BREAK);
  const postfix = `.${languageId}`;
  return monaco.editor.tokenize(text, languageId).map((tokens, index) => {
    const length = (lines[index] as string).length;
    const names: string[] = [];
    tokens.forEach((token, at) => {
      const end = tokens[at + 1]?.offset ?? length;
      const type = token.type.endsWith(postfix) ? token.type.slice(0, -postfix.length) : token.type;
      const name = type === "" || type === "source" ? "plain" : type;
      for (let offset = token.offset; offset < end; offset++) names.push(name);
    });
    return names;
  });
}

/** A run of code units two languages draw differently. */
export interface TokenDifference {
  /** The index of the text in the compared list. */
  readonly text: number;
  readonly line: number;
  readonly offset: number;
  readonly length: number;
  readonly legacy: string;
  readonly declared: string;
}

/**
 * Every run of consecutive code units of `texts` that `legacyId` and `declaredId` draw differently, one row per run of
 * one pair of token names, in text, line and offset order.
 */
export function tokenDifferences(
  monaco: typeof Monaco,
  texts: readonly string[],
  legacyId: string,
  declaredId: string,
): TokenDifference[] {
  const rows: TokenDifference[] = [];
  texts.forEach((text, textIndex) => {
    const legacy = lineTokens(monaco, text, legacyId);
    const declared = lineTokens(monaco, text, declaredId);
    legacy.forEach((names, line) => {
      const other = declared[line] ?? [];
      let open: { offset: number; legacy: string; declared: string } | null = null;
      const close = (end: number) => {
        if (open !== null) rows.push({ text: textIndex, line, length: end - open.offset, ...open });
        open = null;
      };
      for (let offset = 0; offset < names.length; offset++) {
        const left = names[offset] as string;
        const right = other[offset] ?? "missing";
        if (left === right) {
          close(offset);
          continue;
        }
        if (open !== null && (open.legacy !== left || open.declared !== right)) close(offset);
        open ??= { offset, legacy: left, declared: right };
      }
      close(names.length);
    });
  });
  return rows;
}
