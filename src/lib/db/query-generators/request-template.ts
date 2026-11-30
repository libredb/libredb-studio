/**
 * The writer of a query dialect's request templates (docs/providers/CONTRACT.md, clause M-50): a dialect row whose
 * tabs hold a JSON request may state, in `generators`, the request a tree click and Generate Query write, and Studio
 * writes it here with its own code, so no engine's function runs and no engine is named. Pure and browser-safe: it
 * reads only the shared generator pieces and the SDK's manifest types.
 */
import type { DialectRequests, RequestTemplate } from "@libredb/provider-sdk/manifest";
import { objectSegment } from "./shared";
import type { DialectGenerators } from "./types";

/**
 * The request `template` writes for the object at `path`: one JSON object holding, in order, the member named by the
 * template's `objectMember`, holding the path's last segment, where the template names one; then one string member per
 * entry of its `segments`, holding that segment of the path where the segment is present and not empty, and left out
 * otherwise, in the list's order; then the template's members with their constants, in their order; printed with
 * two-space indentation. Every name is of the schema's `requestMemberName` form, never an array index or `__proto__`,
 * so the object holds each as its own member in the template's order, and every name and segment goes through
 * `JSON.stringify` with the rest, so none leaves its string. The columns and the scope are not read: past the path, a
 * template writes constants only. A template naming no object member writes only its constants for an empty path,
 * since every segment is absent there.
 *
 * @throws {Error} For an empty path, by `objectSegment`'s sentence, where the template names an object member.
 */
export function writtenRequest(template: RequestTemplate, path: readonly string[]): string {
  const object = template.objectMember === null ? [] : [[template.objectMember, objectSegment(path)]];
  const segments = (template.segments ?? []).flatMap(({ name, segment }) => {
    const value = path[segment];
    return value === undefined || value === "" ? [] : [[name, value]];
  });
  const members = template.members.map(({ name, value }) => [name, value]);
  return JSON.stringify(Object.fromEntries([...object, ...segments, ...members]), null, 2);
}

/**
 * The generators of a dialect whose row states `requests`: its tree click writes the `table` template and Generate
 * Query the `select` template. The row writes no row action and no count, so `offersCountQuery` offers no count for a
 * row stating templates, and `generateCountQuery` writes none. Frozen.
 */
export function templateGenerators(requests: NonNullable<DialectRequests>): DialectGenerators {
  return Object.freeze<DialectGenerators>({
    table: (path) => writtenRequest(requests.table, path),
    select: (path) => writtenRequest(requests.select, path),
  });
}
