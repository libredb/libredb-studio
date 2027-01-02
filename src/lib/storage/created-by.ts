import { getAppVersion } from "@/lib/app-version";

/**
 * The `storage_meta` key whose row names the Studio version that created the store. Each store writes the row in the
 * transaction that creates it from nothing, and nothing changes it afterwards. A store without one was created before the
 * row existed, or its tables were created by hand.
 */
export const CREATED_BY_KEY = "created_by";

/**
 * The value of that row: the version in package.json, which next.config.ts puts into every build of the server. Code
 * that runs outside such a build, as a test does, has none, and a store it creates says `unknown`, so that no new store
 * passes for an old one.
 */
export function creatingVersion(): string {
  return getAppVersion() ?? "unknown";
}
