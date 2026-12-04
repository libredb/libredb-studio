/**
 * The structural closed table of S3's agent path: the agent modules reach the server only through `S3AgentClient`,
 * whose members are the six reads, and every request shape the closed table holds is a GET or a HEAD with no prefix,
 * delimiter, Range or object GET.
 *
 * Both directions are proven: the real sources pass, and a planted call, import or request fails by name.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { S3_AGENT_CLIENT_MEMBERS } from "../../src/client";

const SRC = posix.join(import.meta.dir.replaceAll("\\", "/"), "..", "..", "src");
const AGENT_MODULES = ["agent-metadata-read.ts", "agent-surface.ts", "agent-statement.ts"] as const;

/**
 * What the agent modules may import from the client module: the agent client's type and the call's options. The
 * shapes its reads answer are the package's `headers.ts` and `shapes.ts`.
 */
const CLIENT_IMPORTS: ReadonlySet<string> = new Set(["S3AgentClient", "S3CallOptions"]);

/** Each import of `./client` an agent module names, and every `client.<member>(` call it makes. */
function findings(file: string, source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']\.\/client["']/g)) {
    for (const name of match[1].split(",").map((part) => part.replace(/^\s*type\s+/, "").trim())) {
      if (name !== "" && !CLIENT_IMPORTS.has(name)) found.push(`${file} imports ${name} from the client module`);
    }
  }
  for (const match of source.matchAll(/\bclient\.(\w+)\s*\(/g)) {
    if (!(S3_AGENT_CLIENT_MEMBERS as readonly string[]).includes(match[1]))
      found.push(`${file} calls client.${match[1]}, which the agent client does not hold`);
  }
  for (const name of ["createS3Client", "limitedS3Client", "getObjectRange", "previewObject", "scanS3KeysPage"]) {
    if (new RegExp(`\\b${name}\\b`).test(source)) found.push(`${file} names ${name}`);
  }
  return found;
}

/**
 * The request shapes of the closed table, each anchored at both ends: a whole bucket's page carries an empty
 * prefix.
 */
const TABLE: readonly RegExp[] = [
  /^GET \/\?max-buckets=10000$/,
  /^HEAD \/[A-Za-z0-9._-]+$/,
  /^GET \/[A-Za-z0-9._-]+\?location=$/,
  /^GET \/[A-Za-z0-9._-]+\?versioning=$/,
  /^GET \/[A-Za-z0-9._-]+\?(?:continuation-token=[^&]+&)?encoding-type=url&list-type=2&max-keys=\d+&prefix=$/,
  /^HEAD \/[A-Za-z0-9._-]+\/[^?]+$/,
];

const outsideTheTable = (lines: readonly string[]) => lines.filter((line) => !TABLE.some((shape) => shape.test(line)));

describe("the agent modules' reach", () => {
  test.each(AGENT_MODULES)("%s reaches the server only through the agent client's members", (file) => {
    expect(findings(file, readFileSync(posix.join(SRC, file), "utf8"))).toEqual([]);
  });

  test.each([
    ['import { createS3Client } from "./client";', "agent-surface.ts imports createS3Client from the client module"],
    ['import type { S3Client } from "./client";', "agent-surface.ts imports S3Client from the client module"],
    [
      "await client.getObjectRange(request, call);",
      "agent-surface.ts calls client.getObjectRange, which the agent client does not hold",
    ],
    [
      "await client.listObjectsV2(request, call);",
      "agent-surface.ts calls client.listObjectsV2, which the agent client does not hold",
    ],
    [
      "await client.getObjectTagging(b, k, call);",
      "agent-surface.ts calls client.getObjectTagging, which the agent client does not hold",
    ],
  ])("a planted %p fails by name", (planted, finding) => {
    expect(findings("agent-surface.ts", planted)).toContain(finding);
  });
});

describe("every request an agent-mode handle sends", () => {
  test("a request outside the table is seen", () => {
    expect(
      outsideTheTable([
        "GET /sales/a",
        "GET /sales?encoding-type=url&list-type=2&max-keys=1&prefix=a",
        "GET /sales?delimiter=%2F&encoding-type=url&list-type=2&max-keys=1&prefix=",
        "GET /sales/a?tagging=",
        "GET /sales?encoding-type=url&max-keys=1&prefix=&versions=",
        "PUT /sales/a",
        "GET /sales?policy=",
      ]),
    ).toHaveLength(7);
  });
});
