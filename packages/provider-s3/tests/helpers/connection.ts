/**
 * A signed S3 connection to localhost:9000 with no pinned bucket, as Studio's host hands an open its connection's
 * fields (`ctx.connection`); `overrides` replaces fields. The key pair is generated once per test process, never a
 * vendor's published default or a literal, so a test can prove that a sentence never echoes it.
 */
import { randomUUID } from "node:crypto";
import type { ConnectionFieldValues } from "@libredb/provider-sdk/calls";

/** An access key ID and a secret access key, as the signer takes them. */
export interface TestKeys {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

const generated: TestKeys = Object.freeze({
  accessKeyId: `AKID${randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`,
  secretAccessKey: randomUUID(),
});

/** The key pair every connection of this helper signs with: generated once per test process. */
export function testKeys(): TestKeys {
  return generated;
}

export function s3Connection(overrides: Readonly<Record<string, unknown>> = {}): ConnectionFieldValues {
  return {
    host: "localhost",
    port: 9000,
    user: generated.accessKeyId,
    password: generated.secretAccessKey,
    ...overrides,
  } as ConnectionFieldValues;
}
