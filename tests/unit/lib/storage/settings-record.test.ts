import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createCipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { resetStorageEncryptionKey, sealSecret } from "@/lib/storage/encryption";
import { accountBinding, connectionBinding, type SettingDestination } from "@/lib/storage/envelope-binding";
import { documentIsGenuine, openSetting, sealedDigest, sealSetting, signDocument } from "@/lib/storage/settings-record";
import type { DatabaseConnection } from "@/lib/types";
import { sealVersionOne } from "../../../helpers/storage-envelope-v1";

/**
 * A settings record is the text of a document and Studio's signature over exactly that text. The format of the signature
 * outlives a release, so one test recomputes it from its parts.
 *
 * A secret setting is sealed apart from its record, for one name and one destination, and the record holds the digest of
 * the sealed text. Both formats outlive a release too, so a test seals one from its parts and opens it here.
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

  test("the signature holds for exactly the text it was made for, and not for another writing of the same document", () => {
    const text = '{"v":1,"by":"zo\u00eb@example.com"}';
    const root = process.env.STORAGE_ENCRYPTION_KEY!;
    const signature = signDocument(text);
    for (const respelled of [
      `${text} `,
      `${text}\n`,
      text.replace(":", ": "),
      '{"v":1,"v":1,"by":"zo\u00eb@example.com"}',
      text.normalize("NFD"),
    ]) {
      expect(documentIsGenuine(respelled, signature)).toBe(false);
      expect(signDocument(respelled)).toBe(signedApart(respelled, root, "libredb-studio/settings-record/v1"));
    }
  });

  test("without a usable key nothing is signed and nothing is judged, and both say so", () => {
    const signature = signDocument(DOCUMENT);
    process.env.STORAGE_ENCRYPTION_KEY = "short";
    resetStorageEncryptionKey();
    expect(() => signDocument(DOCUMENT)).toThrow("STORAGE_ENCRYPTION_KEY");
    expect(() => documentIsGenuine(DOCUMENT, signature)).toThrow("STORAGE_ENCRYPTION_KEY");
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

const NAME = "A_SECRET";
const DESTINATION: SettingDestination = { provider: "custom", address: "http://llm.test/v1" };

/** `plaintext` in the stored format, sealed under `additional` without Studio's code. */
function sealedApart(plaintext: string, additional: string): string {
  const root = Buffer.from(process.env.STORAGE_ENCRYPTION_KEY!, "utf8");
  const key = Buffer.from(hkdfSync("sha256", root, new Uint8Array(0), "libredb-studio/storage-encryption/v1", 32));
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(additional, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `v2:${iv.toString("base64url")}:${body.toString("base64url")}`;
}

describe("a sealed setting", () => {
  test("opens for the name and the destination it was sealed for, and for no other", () => {
    const value = randomUUID();
    const { sealed } = sealSetting({ name: NAME, value, destination: DESTINATION });

    expect(sealed).not.toContain(value);
    expect(openSetting(NAME, sealed, DESTINATION)).toBe(value);
    expect(openSetting("LLM_MODEL", sealed, DESTINATION)).toBeNull();
    expect(openSetting(NAME, sealed, { ...DESTINATION, provider: "openai" })).toBeNull();
    expect(openSetting(NAME, sealed, { ...DESTINATION, address: "http://llm.test/v2" })).toBeNull();
    expect(openSetting(NAME, sealed, { ...DESTINATION, address: "" })).toBeNull();
  });

  test("one sealed from the documented parts opens, so a later release opens what this one stores", () => {
    const value = randomUUID();
    const destination = createHash("sha256").update('{"address":"http://llm.test/v1","provider":"custom"}', "utf8");
    const additional = `{"d":"${destination.digest("base64url")}","f":"A_SECRET","o":"","r":"A_SECRET","s":"v2","t":"settings"}`;

    expect(openSetting(NAME, sealedApart(value, additional), DESTINATION)).toBe(value);
  });

  test("only a v2 envelope of its own place opens", () => {
    const value = randomUUID();
    const { sealed } = sealSetting({ name: NAME, value, destination: DESTINATION });
    const [tag, iv, body] = sealed.split(":");
    const connection = { id: NAME, name: NAME, type: "postgres" } as unknown as DatabaseConnection;
    const refused: Record<string, string> = {
      "plain text": value,
      "an empty text": "",
      "a version 1 envelope": sealVersionOne(value),
      "a connection's envelope": sealSecret(value, connectionBinding("", connection, null).field(NAME)),
      "an account's envelope": sealSecret(value, accountBinding(NAME).field("totpSecret")),
      "a later version": `v3:${iv}:${body}`,
      "its body under the version 1 tag": `v1:${iv}:${body}`,
      "the tag alone": `${tag}:`,
      "without its body": `${tag}:${iv}`,
      "with an empty body": `${tag}:${iv}:`,
      "cut by one character": sealed.slice(0, -1),
      "cut by a block": sealed.slice(0, -22),
      "with a fourth part": `${sealed}:`,
    };
    const written = (["log", "info", "warn", "error", "debug"] as const).map((level) => spyOn(console, level));
    const opened = Object.entries(refused).filter(([, text]) => openSetting(NAME, text, DESTINATION) !== null);
    const lines = written.flatMap((spy) => spy.mock.calls);
    for (const spy of written) spy.mockRestore();

    expect(opened).toEqual([]);
    // A text that does not open may still be a key, so nothing of it is logged.
    expect(lines).toEqual([]);
  });

  test("does not open under another storage key", () => {
    const { sealed } = sealSetting({ name: NAME, value: randomUUID(), destination: DESTINATION });
    process.env.STORAGE_ENCRYPTION_KEY = randomUUID();
    resetStorageEncryptionKey();

    expect(openSetting(NAME, sealed, DESTINATION)).toBeNull();
  });

  test("comes with its digest, the unpadded base64url SHA-256 of the sealed text", () => {
    const value = randomUUID();
    const first = sealSetting({ name: NAME, value, destination: DESTINATION });
    const second = sealSetting({ name: NAME, value, destination: DESTINATION });

    expect(first.digest).toBe(createHash("sha256").update(first.sealed, "utf8").digest("base64url"));
    expect(first.digest).toMatch(/^[\w-]{43}$/);
    expect(second.digest).not.toBe(first.digest);
    expect(sealedDigest(first.sealed)).toBe(first.digest);
    expect(sealedDigest(`${first.sealed}\n`)).not.toBe(first.digest);
  });
});
