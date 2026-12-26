/**
 * How the provider install screen reads an answer (src/components/admin/providers/screen-answer.ts): a success's body,
 * or a failure with Studio's own sentence and reason code, its refusals, the catalog row reasons and the packages a
 * downgrade names; an answer Studio did not write, such as a proxy's timeout page, is said to come from in front of
 * Studio, and a fetch that never reached it says so.
 */
import { describe, expect, test } from "bun:test";
import { readScreenAnswer, unreachable } from "@/components/admin/providers/screen-answer";
import { createErrorResponse } from "@/lib/api/errors";
import { RateLimitError } from "@/lib/api/rate-limit";

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

describe("readScreenAnswer", () => {
  test("a success answers its status and body", async () => {
    expect(await readScreenAnswer<{ a: number }>(json(201, { a: 1 }))).toEqual({
      ok: true,
      status: 201,
      body: { a: 1 },
    });
  });

  test("a refusal answers Studio's sentence, its reason code, refusals, row reasons and downgraded packages", async () => {
    const read = await readScreenAnswer(
      json(409, {
        error: "It cannot be installed here.",
        reason: "not-installable",
        refusals: [{ rule: "install-registry", subject: "https://registry.npmjs.org/x", sentence: "HTTP 503" }],
        reasons: [{ rule: "install-native", sentence: "It holds a native addon." }],
        packages: ["@libredb/provider-redis"],
        installerOutput: ["Error: the child admission ended with exit code 1"],
      }),
    );
    expect(read).toEqual({
      ok: false,
      failure: {
        status: 409,
        reason: "not-installable",
        sentence: "It cannot be installed here.",
        refusals: [{ rule: "install-registry", subject: "https://registry.npmjs.org/x", sentence: "HTTP 503" }],
        reasons: [{ rule: "install-native", sentence: "It holds a native addon." }],
        packages: ["@libredb/provider-redis"],
        installerOutput: ["Error: the child admission ended with exit code 1"],
      },
    });
  });

  test("a refusal with no reason code, such as the admin check's 403, answers its sentence alone", async () => {
    const read = await readScreenAnswer(json(403, { error: "Unauthorized. Admin access required.", code: "X" }));
    expect(read).toEqual({
      ok: false,
      failure: {
        status: 403,
        reason: null,
        sentence: "Unauthorized. Admin access required.",
        refusals: [],
        reasons: [],
        packages: [],
        installerOutput: [],
      },
    });
  });

  test("a refused save of the settings names what is wrong with each", async () => {
    const problems = { OBJECT_UPLOAD_MAX_BYTES: "Type a whole number of bytes, or 0: uploads are off." };
    const error = "Nothing was saved: some values cannot be used.";
    const read = await readScreenAnswer(json(400, { error, reason: "settings-invalid", problems }));
    expect(read.ok ? null : read.failure).toMatchObject({ reason: "settings-invalid", sentence: error, problems });
  });

  test("a 429 answers Studio's sentence, which names the wait once", async () => {
    const response = createErrorResponse(new RateLimitError(12), { route: "GET /api/admin/providers/catalog" });
    expect(response.headers.get("retry-after")).toBe("12");
    const read = await readScreenAnswer(response);
    expect(read.ok ? null : read.failure).toMatchObject({
      status: 429,
      sentence: "Too many requests. Try again in 12 seconds.",
    });
  });

  test("an answer Studio did not write is said to come from in front of Studio, success status or not", async () => {
    const sentence =
      "HTTP 504 came from something in front of Studio, not from Studio: a proxy that stops waiting before Studio answers ends the request while Studio goes on.";
    const page = await readScreenAnswer(new Response("<html>Gateway Timeout</html>", { status: 504 }));
    expect(page).toEqual({
      ok: false,
      failure: { status: 504, reason: null, sentence, refusals: [], reasons: [], packages: [], installerOutput: [] },
    });
    const noSentence = await readScreenAnswer(json(502, { message: "bad gateway" }));
    expect(noSentence.ok ? null : noSentence.failure.sentence).toBe(sentence.replace("504", "502"));
    const okPage = await readScreenAnswer(new Response("<html></html>", { status: 200 }));
    expect(okPage.ok ? null : okPage.failure.sentence).toBe(sentence.replace("504", "200"));
  });
});

describe("unreachable", () => {
  test("names why the fetch did not reach Studio", () => {
    expect(unreachable(new TypeError("Failed to fetch"))).toEqual({
      status: null,
      reason: null,
      sentence: "Studio could not be reached (Failed to fetch).",
      refusals: [],
      reasons: [],
      packages: [],
      installerOutput: [],
    });
    expect(unreachable("offline").sentence).toBe("Studio could not be reached (offline).");
  });
});
