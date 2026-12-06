/**
 * `@libredb/provider-sdk/testing`: the memory test transport, for tests only (docs/providers/CONTRACT.md, clauses C-18
 * to C-25, C-27 and C-31 to C-33). The package root never re-exports this entry, and Studio's runtime source never
 * imports it.
 *
 * `serve` puts a provider module record behind the transport, so a test, the kit and the host core's tests call a
 * provider as JSON frames through the value codec, its handles and result sources kept in tables the served instance
 * owns. `readFrame` reads each part of each call's frame as the closed shape of its call type, and `roundTripRefusals`
 * compares what one side handed with what the other side decoded; each answers refusals of `FRAME_REFUSAL_RULES`,
 * which `FrameRefusalError` carries and `frameRefusalSentence` words.
 *
 * `checkRequestReader` holds a package's request reader to never throwing, answering one request one way and staying
 * under a budget linear in the request, `REQUEST_READER_BUDGET_MS_PER_KIB` over `REQUEST_READER_BUDGET_FLOOR_MS`, over
 * the corpus `requestReaderCorpus` builds, and `runRequestReaderCheck` runs that check in a bounded Node child. `checkConfirmationReader` holds a package's confirmation reader to never throwing,
 * answering one statement one way inside its form and its language's declared operations, and staying under a budget
 * linear in the text, `CONFIRMATION_READER_BUDGET_MS_PER_KIB` over `CONFIRMATION_READER_BUDGET_FLOOR_MS`, over the
 * corpus `confirmationReaderCorpus` builds, and `runConfirmationReaderCheck` runs that check in a bounded Node child.
 * `checkDeclaredCompletions` holds an editor completion table stated as data to the legacy completion function it
 * replaces, item by item, over the cursors `completionCorpus` builds.
 *
 * `checkAgentReading` holds a package's curated reading to what Studio's host does with it: the manifest read by the
 * schema and its rules, the request built from the reading and checked before the call, and the answer read by its
 * closed forms. `checkAgentCard` holds a package's recommendation card the same way: the manifest, the candidate read
 * by the card's fields before the check, and the check called twice, each answer held to its form and to the card's
 * declared codes and leaf paths.
 *
 * `memoryByteTransport` is a byte transport with no socket, answered by the test: it takes the options of
 * `createByteTransport` and runs that transport's own request and answer rules, so a package's client tests drive its
 * client as it runs over the wire.
 *
 * `REFUSED_LOOPBACK_PORT` is a loopback port the operating system refuses a dial to and no bind on port 0 is handed, so
 * a test that needs a refused connection dials it instead of an ephemeral port read from a listener it then closed.
 */
export {
  type AgentCardCheckFailure,
  type AgentCardCheckOptions,
  type AgentCardCheckResult,
  checkAgentCard,
} from "./agent-card-check";
export { type AgentReadingCheck, type AgentReadingCheckOptions, checkAgentReading } from "./agent-reading-check";
export {
  type CompletionCorpusEntry,
  type CompletionFinding,
  type CompletionFindingField,
  checkDeclaredCompletions,
  completionCorpus,
  type DeclaredCompletionsCheckOptions,
} from "./completion-check";
export {
  CONFIRMATION_READER_BUDGET_FLOOR_MS,
  CONFIRMATION_READER_BUDGET_MS_PER_KIB,
  type ConfirmationReaderCheckOptions,
  type ConfirmationReaderCorpusOptions,
  type ConfirmationReaderFinding,
  type ConfirmationReaderFindingKind,
  type ConfirmationReaderReport,
  type ConfirmationReaderRun,
  type ConfirmationReaderRunOptions,
  checkConfirmationReader,
  confirmationReaderCorpus,
  runConfirmationReaderCheck,
} from "./confirmation-reader-check";
export {
  type MemoryByteAnswer,
  type MemoryByteAnswerer,
  type MemoryByteSent,
  memoryByteTransport,
} from "./memory-byte-transport";
export {
  FRAME_PARTS,
  FRAME_REFUSAL_RULES,
  type FramePart,
  type FrameRefusal,
  FrameRefusalError,
  type FrameRefusalRule,
  frameRefusalSentence,
  SERVED_CALLS,
  type ServedCall,
} from "./frames";
export {
  checkRequestReader,
  REQUEST_READER_BUDGET_FLOOR_MS,
  REQUEST_READER_BUDGET_MS_PER_KIB,
  type RequestReaderCheckOptions,
  type RequestReaderCorpusOptions,
  type RequestReaderFinding,
  type RequestReaderFindingKind,
  type RequestReaderReport,
  type RequestReaderRun,
  type RequestReaderRunOptions,
  requestReaderCorpus,
  runRequestReaderCheck,
} from "./request-reader-check";
export { REFUSED_LOOPBACK_PORT } from "./refused-port";
export { type RoundTripAt, roundTripRefusals } from "./round-trip";
export { type ServedFrame, type ServedHandle, type ServeOptions, serve } from "./serve";
export {
  type BatchLimitData,
  type ContextData,
  type ExecuteAnswerFrame,
  type FramePartOf,
  type FrameShapes,
  type OpenAnswerFrame,
  readFrame,
  type ResultDescriptor,
  type ShapeOf,
} from "./shapes";
