/**
 * The readers of a console request's tagged JSON body: the SDK's console entry (`@libredb/provider-sdk/console`),
 * re-exported here so the legacy providers keep one import path. `taggedReaders` takes the language's own refusal
 * function, so a refusal carries the language's error class and phase.
 */
export { hasValue, isTaggedObject, kindOf, shownText, taggedReaders } from "@libredb/provider-sdk/console";
