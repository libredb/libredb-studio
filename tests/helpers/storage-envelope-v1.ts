import { createCipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Seals a value in the PREVIOUS stored credential format, `v1:<iv>:<ciphertext+tag>`, exactly as the release before
 * envelope v2 wrote it: AES-256-GCM under the HKDF-SHA256 key of STORAGE_ENCRYPTION_KEY, or JWT_SECRET when that is
 * unset, with an empty salt, the info string `libredb-studio/storage-encryption/v1`, a 12-byte random IV, the 16-byte
 * tag appended, and no additional authenticated data.
 *
 * It exists for upgrade tests only: a store a previous version wrote holds these values, and this version must read
 * them until the operator re-seal retires them (docs/STORAGE.md, "Upgrading to envelope v2"). No production code writes
 * this format any more, so the tests build it themselves rather than through a sealer the server keeps.
 */
export function sealVersionOne(plaintext: string): string {
  const material = process.env.STORAGE_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!material) throw new Error("sealVersionOne needs STORAGE_ENCRYPTION_KEY or JWT_SECRET in the environment");
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      new TextEncoder().encode(material),
      new Uint8Array(0),
      "libredb-studio/storage-encryption/v1",
      32,
    ),
  );
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `v1:${iv.toString("base64url")}:${body.toString("base64url")}`;
}

/** A spelling of an envelope other than the unpadded base64url Studio writes, which Node's base64url decoder also reads. */
export type EnvelopeSpelling = "padded" | "standard-alphabet";

/**
 * Seals `plaintext` as `sealVersionOne` does and spells its IV and body another way: `padded` adds the `=` padding of
 * the body, `standard-alphabet` writes both in the standard base64 alphabet, padded, with at least one `+` or `/`.
 * Neither writer of Studio ever wrote these spellings; a hand edit or another writer can, and `openSecret` opens them,
 * because `Buffer.from(text, "base64url")` reads padding and both alphabets on Node and Bun alike.
 */
export function sealVersionOneSpelled(plaintext: string, spelling: EnvelopeSpelling): string {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const [tag, iv64, body64] = sealVersionOne(plaintext).split(":");
    const iv = Buffer.from(iv64!, "base64url");
    const body = Buffer.from(body64!, "base64url");
    if (spelling === "padded") {
      const padding = "=".repeat((4 - (body64!.length % 4)) % 4);
      if (padding === "") throw new Error("sealVersionOneSpelled: this plaintext's body needs no padding");
      return `${tag}:${iv64}:${body64}${padding}`;
    }
    const standard = `${tag}:${iv.toString("base64")}:${body.toString("base64")}`;
    if (/[+/]/.test(standard)) return standard;
  }
  throw new Error("sealVersionOneSpelled: no standard-alphabet spelling with + or / in 64 seals");
}
