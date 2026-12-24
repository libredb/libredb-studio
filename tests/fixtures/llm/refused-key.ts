/**
 * What Google answers to an API key it does not know, read from its public endpoint on 2026-12-24 with an invented key.
 *
 * `generateContent` and `streamGenerateContent?alt=sse` of `gemini-2.5-flash` gave this same JSON body with status 400,
 * the second one under the content type `text/event-stream`.
 */
export const GOOGLE_KEY_REFUSED_STATUS = 400;

export const GOOGLE_KEY_REFUSED = {
  error: {
    code: 400,
    message: "API key not valid. Please pass a valid API key.",
    status: "INVALID_ARGUMENT",
    details: [
      {
        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
        reason: "API_KEY_INVALID",
        domain: "googleapis.com",
        metadata: { service: "generativelanguage.googleapis.com" },
      },
      {
        "@type": "type.googleapis.com/google.rpc.LocalizedMessage",
        locale: "en-US",
        message: "API key not valid. Please pass a valid API key.",
      },
    ],
  },
};

/** The same day's answer of its OpenAI-compatible endpoint, status 400 too. It states no reason. */
export const GOOGLE_COMPATIBLE_KEY_REFUSED = [
  { error: { code: 400, message: "Please pass a valid API key", status: "INVALID_ARGUMENT" } },
];
