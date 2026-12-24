import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac, hkdfSync, randomUUID } from "node:crypto";
import { resetStorageEncryptionKey } from "@/lib/storage/encryption";
import { documentIsGenuine, signDocument } from "@/lib/storage/settings-record";

/**
 * A settings record is the text of a document and Studio's signature over exactly that text. The format of the signature
 * outlives a release, so one test recomputes it from its parts.
 */

const MUTATED = ["STORAGE_ENCRYPTION_KEY", "JWT_SECRET"] as const;
const snapshot: Record<string, string | undefined> = {};
const DOCUMENT = '{"v":1,"version":7}';

beforeEach(() => {
  for (const key of MUTATED) snapshot[key] = process.env[key];
  process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
  process.env.JWT_SECRET = randomUUID();
  resetStorageEncryptionKey();
});

afterEach(() => {
  for (const key of MUTATED) {
    const value = snapshot[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetStorageEncryptionKey();
});

/** The signature of `text` under the key derived from `root` for `info`, computed without Studio's code. */
function signedApart(text: string, root: string, info: string): string {
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(root, "utf8"), new Uint8Array(0), info, 32));
  return createHmac("sha256", key).update(text, "utf8").digest("base64url");
}

describe("the signature of a settings record", () => {
  test("a document with one changed character does not verify", () => {
    const signature = signDocument(DOCUMENT);
    expect(documentIsGenuine(DOCUMENT, signature)).toBe(true);
    for (let index = 0; index < DOCUMENT.length; index++) {
      const other = DOCUMENT[index] === "x" ? "y" : "x";
      const changed = DOCUMENT.slice(0, index) + other + DOCUMENT.slice(index + 1);
      expect(documentIsGenuine(changed, signature)).toBe(false);
    }
  });

  test("a signature cut short, empty or not base64url does not verify", () => {
    const signature = signDocument(DOCUMENT);
    const last = signature.slice(-1);
    // The last of the 43 characters carries two bits that no byte holds, so a neighbour of it decodes to the same bytes.
    const sameBytes = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".split("").find((letter) => {
      const respelled = signature.slice(0, -1) + letter;
      return letter !== last && Buffer.from(respelled, "base64url").equals(Buffer.from(signature, "base64url"));
    });
    expect(sameBytes).toBeString();
    for (const refused of [
      signature.slice(0, -1),
      "",
      `${signature}=`,
      `${signature}\n`,
      "!".repeat(signature.length),
      "\u00e9".repeat(signature.length),
      signature.slice(0, -1) + sameBytes,
    ]) {
      expect(documentIsGenuine(DOCUMENT, refused)).toBe(false);
    }
  });

  test("another root key does not verify it", () => {
    const signature = signDocument(DOCUMENT);
    process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
    resetStorageEncryptionKey();
    expect(documentIsGenuine(DOCUMENT, signature)).toBe(false);
  });

  test("the signature is HMAC-SHA256 over the UTF-8 text in base64url, under a key of its own from the storage root", () => {
    const text = '{"v":1,"by":"zo\u00eb@example.com"}';
    const root = process.env.STORAGE_ENCRYPTION_KEY!;
    expect(signDocument(text)).toBe(signedApart(text, root, "libredb-studio/settings-record/v1"));
    expect(signDocument(text)).toHaveLength(43);
  });

  test("the key falls back to JWT_SECRET as the credential key does", () => {
    delete process.env.STORAGE_ENCRYPTION_KEY;
    resetStorageEncryptionKey();
    const root = process.env.JWT_SECRET!;
    expect(signDocument(DOCUMENT)).toBe(signedApart(DOCUMENT, root, "libredb-studio/settings-record/v1"));
  });

  test("a sealed credential's key does not sign a record", () => {
    const root = process.env.STORAGE_ENCRYPTION_KEY!;
    const signature = signedApart(DOCUMENT, root, "libredb-studio/storage-encryption/v1");
    expect(documentIsGenuine(DOCUMENT, signature)).toBe(false);
  });
});
