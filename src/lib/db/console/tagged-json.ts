/**
 * The JSON values a console body is read into (vector-family spec 3.4): the SDK's console entry
 * (`@libredb/provider-sdk/console`), whose `TaggedObject` type core's console parser reads here. A tag
 * is checked by class, so every reader reads the SDK's module, never a copy.
 */
export type { TaggedObject } from "@libredb/provider-sdk/console";
