/**
 * The tree click and Generate Read Request as RabbitMQ's dialect states them: two request templates, no function.
 * Studio writes a template's request with its own code (its request template writer): one JSON object holding each
 * segment member whose path segment is present and not empty, in the template's order, then the constant members,
 * printed with two-space indentation. The package runs no code for it, so this test holds the template's members to
 * the requests the legacy generators wrote.
 *
 * tests/fixtures/legacy-generators.json is the `rabbitmq` rows of Studio's tests/fixtures/dialect-requests/
 * legacy-generator-requests.json at the base of the capability port (8997d948a): every path the legacy tests clicked,
 * with the one-line request the legacy `rabbitmqTableQuery` and `rabbitmqSelectQuery` wrote for it.
 */
import { describe, expect, test } from "bun:test";
import type { ProviderManifest, RequestTemplate } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { NAMES_REQUIRED, ReadRequestRefusal } from "../../src/errors";
import { RABBITMQ_READ_DEFAULT_ROWS } from "../../src/limits";
import { parseReadRequest } from "../../src/request";
import legacy from "../fixtures/legacy-generators.json" with { type: "json" };

const manifest = manifestJson as unknown as ProviderManifest;
const dialect = manifest.engines[0]?.editor.dialect;
const generators = dialect?.generators;
if (generators == null) throw new Error("The dialect states no request templates.");

/** The members a template's request holds for `path`, in order, as Studio's request template writer writes them. */
function members(template: RequestTemplate, path: readonly string[]): [string, unknown][] {
  if (template.objectMember !== null) throw new Error("RabbitMQ's templates name no object member.");
  const segments = (template.segments ?? []).flatMap(({ name, segment }): [string, unknown][] => {
    const value = path[segment];
    return value === undefined || value === "" ? [] : [[name, value]];
  });
  return [...segments, ...template.members.map(({ name, value }): [string, unknown] => [name, value])];
}

/** The request a template writes for `path`. */
const written = (template: RequestTemplate, path: readonly string[]): string =>
  JSON.stringify(Object.fromEntries(members(template, path)), null, 2);

describe("the generators", () => {
  test("the click reads the last chunk, Generate Read Request the first message, 50 rows each", () => {
    expect(written(generators.table, ["/", "orders"])).toBe(
      JSON.stringify({ vhost: "/", stream: "orders", from: "last", limit: 50 }, null, 2),
    );
    expect(written(generators.select, ["/", "orders"])).toBe(
      JSON.stringify({ vhost: "/", stream: "orders", from: "first", limit: 50 }, null, 2),
    );
    expect(RABBITMQ_READ_DEFAULT_ROWS).toBe(50);
    // Every legacy request, its empty names left out (answer change A3), in the legacy order; a two-segment path's
    // request is one the package's own parser reads as the legacy one.
    for (const row of legacy.rabbitmq) {
      for (const [template, text] of [
        [generators.table, row.table],
        [generators.select, row.select],
      ] as const) {
        const legacyMembers = Object.entries(JSON.parse(text) as Record<string, unknown>).filter(
          ([, value]) => value !== "",
        );
        expect({ path: row.path, members: members(template, row.path) }).toEqual({
          path: row.path,
          members: legacyMembers,
        });
        if (row.path.length === 2 && row.path.every((segment) => segment !== "")) {
          expect(parseReadRequest(written(template, row.path))).toEqual(parseReadRequest(text));
        }
      }
    }
  });

  test("a path without a stream leaves the stream member out, which the read request refuses by its names sentence", () => {
    // A3: the legacy generators wrote an empty "stream", which the parser refused with the same sentence.
    expect(written(generators.select, ["only"])).toBe(
      JSON.stringify({ vhost: "only", from: "first", limit: 50 }, null, 2),
    );
    expect(written(generators.table, [])).toBe(JSON.stringify({ from: "last", limit: 50 }, null, 2));
    for (const text of [written(generators.select, ["only"]), written(generators.table, [])]) {
      let refusal: unknown;
      try {
        parseReadRequest(text);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toBeInstanceOf(ReadRequestRefusal);
      expect((refusal as ReadRequestRefusal).message).toBe(NAMES_REQUIRED);
    }
  });
});

describe("the rabbitmq dialect's records", () => {
  test("offers no profile, model, count statement or SQL export", () => {
    // The row leaves the code generation and count offers out, so it states neither (#3252), and its history mask, and
    // it states that it withholds the SQL export (#3253).
    expect({ ...dialect, generators: null }).toStrictEqual({
      name: "rabbitmq",
      withholdsSqlExport: true,
      generators: null,
    });
    // The templates write constants past the path, never a function's answer.
    expect(dialect?.requestFunctions ?? null).toBeNull();
  });
});
