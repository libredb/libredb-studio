import { ApiErrorCode } from "@/lib/api/error-codes";

const ACCOUNT_STORE_UNAVAILABLE_MESSAGE = "Account store unavailable";

export const ACCOUNT_STORE_UNAVAILABLE_BODY = {
  error: ACCOUNT_STORE_UNAVAILABLE_MESSAGE,
  code: ApiErrorCode.ACCOUNT_STORE_UNAVAILABLE,
} as const;

export const IDENTITY_PROVIDER_SESSION_UNAVAILABLE_BODY = {
  error: "The identity provider could not be reached to verify the session. Try again.",
  code: ApiErrorCode.IDENTITY_PROVIDER_UNAVAILABLE,
} as const;
