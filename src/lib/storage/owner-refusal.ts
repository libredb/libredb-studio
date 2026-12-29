/**
 * Why a signed-in user gets no server storage (409). Both are settled by someone other than the caller, so sending the
 * request again changes nothing: an administrator confirms whose the earlier rows are, or the operator corrects
 * `OIDC_ISSUER`. The sentences name no user and no key; `GET /api/storage/owner` answers the caller's own keys.
 */
const SENTENCES = {
  STORAGE_OWNER_PENDING:
    "Saved work from an earlier version may be yours, and an administrator has to confirm it first. Until then nothing is read from or saved to the server.",
  STORAGE_OWNER_ISSUER:
    "This account was signed in by another issuer than the one OIDC_ISSUER names, so it has no server storage. Ask your administrator to set OIDC_ISSUER to the issuer of your account.",
} as const;

export type StorageOwnerRefusalCode = keyof typeof SENTENCES;

export class StorageOwnerRefused extends Error {
  constructor(readonly code: StorageOwnerRefusalCode) {
    super(SENTENCES[code]);
    this.name = "StorageOwnerRefused";
  }
}
