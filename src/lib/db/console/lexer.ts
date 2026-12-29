/**
 * The console's tokeniser, one physical line at a time: the SDK's console entry (`@libredb/provider-sdk/console`),
 * re-exported here so the editor's tokens provider, core's console parser and formatter draw and read the words a
 * provider package's own reading of the same text reads.
 */
export {
  type ConsoleLineState,
  consoleLineStatesEqual,
  type ConsoleToken,
  type ConsoleTokenKind,
  INITIAL_CONSOLE_STATE,
  tokenizeLine,
} from "@libredb/provider-sdk/console";
