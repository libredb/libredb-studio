/**
 * The seals of an upload (src/lib/api/object-upload-token.ts): a token verifies only as the kind it was minted as, for the
 * server and the person it was minted for, until its own time, and answers the seal as it was handed in; a changed token,
 * one of another kind, one signed with the session's own key and any other text do not verify, each in a sentence that
 * says what to do next and never why it was refused beyond that.
 */
import { describe, expect, test } from "bun:test";
import { decodeJwt, SignJWT } from "jose";
import {
  type LookSeal,
  mintUploadToken,
  UPLOAD_TOKEN_TTL_SECONDS,
  type UploadSeal,
  type UploadSealHolder,
  verifyUploadToken,
} from "@/lib/api/object-upload-token";
import { getJwtSecret } from "@/lib/config/auth-env";

const HOLDER: UploadSealHolder = Object.freeze({ fingerprint: "server-1", session: { username: "ada" } });
const LOOK: LookSeal = {
  path: ["bucket", "reports/2026 \ud83d\udcc8.csv"],
  kind: "object",
  expected: { state: "revision", revision: '"etag-1"' },
};
const UPLOAD: UploadSeal = { ...LOOK, id: "id-1", size: 20_000_000, upload: "id:upload-1" };

const invalid = (reason: string) => ({ valid: false, reason }) as const;
const LOOK_AGAIN = invalid("What Studio read of this object could not be verified, so it has to look again.");
const START_AGAIN = invalid("This upload could not be verified, so it has to be started again.");

/** `token` with its payload replaced by `edit`'s answer, its signature kept. */
function forged(token: string, edit: (claims: Record<string, unknown>) => unknown): string {
  const [header, , signature] = token.split(".");
  return [header, Buffer.from(JSON.stringify(edit(decodeJwt(token)))).toString("base64url"), signature].join(".");
}

describe("an upload's tokens", () => {
  test("answer the seal they were minted of, each as its own kind alone", async () => {
    const look = await mintUploadToken("look", LOOK, HOLDER);
    const upload = await mintUploadToken("upload", UPLOAD, HOLDER);
    expect(await verifyUploadToken("look", look, HOLDER)).toEqual({ valid: true, seal: LOOK });
    expect(await verifyUploadToken("upload", upload, HOLDER)).toEqual({ valid: true, seal: UPLOAD });
    // A look stands for no upload that was begun, and an upload's old look for no new one.
    expect(await verifyUploadToken("upload", look, HOLDER)).toEqual(START_AGAIN);
    expect(await verifyUploadToken("look", upload, HOLDER)).toEqual(LOOK_AGAIN);
  });

  test("verify until their own time and say that they have expired after it", async () => {
    const now = 1_800_000_000_000;
    const at = (seconds: number) => () => now + seconds * 1000;
    // A look lives as long as an upload: the reader may be asked again at the end of one, and answer late.
    expect(UPLOAD_TOKEN_TTL_SECONDS).toBe(12 * 60 * 60);
    const look = await mintUploadToken("look", LOOK, HOLDER, at(0));
    const upload = await mintUploadToken("upload", UPLOAD, HOLDER, at(0));
    expect((await verifyUploadToken("look", look, HOLDER, at(UPLOAD_TOKEN_TTL_SECONDS - 1))).valid).toBe(true);
    expect(await verifyUploadToken("look", look, HOLDER, at(UPLOAD_TOKEN_TTL_SECONDS))).toEqual(
      invalid("What Studio read of this object is more than twelve hours old, so it has to look again."),
    );
    expect((await verifyUploadToken("upload", upload, HOLDER, at(UPLOAD_TOKEN_TTL_SECONDS - 1))).valid).toBe(true);
    expect(await verifyUploadToken("upload", upload, HOLDER, at(UPLOAD_TOKEN_TTL_SECONDS))).toEqual(
      invalid("This upload was begun more than twelve hours ago, so it has to be started again."),
    );
  });

  test("verify for the connection and the person they were minted for, and for no other", async () => {
    const token = await mintUploadToken("upload", UPLOAD, HOLDER);
    expect(await verifyUploadToken("upload", token, { ...HOLDER, fingerprint: "server-2" })).toEqual(
      invalid("This upload was prepared on a different connection."),
    );
    const others = [
      { username: "bob" },
      // The same name signed in by an identity provider is another person.
      { username: "ada", idpSubject: "7", idpIssuer: "https://idp.example" },
    ];
    for (const session of others) {
      // oxlint-disable-next-line no-await-in-loop -- one verification at a time, so each verdict is its own case's.
      expect(await verifyUploadToken("upload", token, { ...HOLDER, session })).toEqual(
        invalid("This upload was prepared in another Studio session."),
      );
    }
  });

  test("do not verify once any part of the seal was changed, signed with the session's key, or as any other text", async () => {
    const token = await mintUploadToken("upload", UPLOAD, HOLDER);
    const changed = (Object.keys(UPLOAD) as (keyof UploadSeal)[]).map((name) =>
      forged(token, (claims) => ({ ...claims, seal: { ...UPLOAD, [name]: "other" } })),
    );
    const claims = decodeJwt(token);
    const session = await new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).sign(getJwtSecret());
    for (const text of [...changed, session, "", "x.y.z"]) {
      // oxlint-disable-next-line no-await-in-loop -- one verification at a time, so each verdict is its own case's.
      expect(await verifyUploadToken("upload", text, HOLDER)).toEqual(START_AGAIN);
    }
  });
});
