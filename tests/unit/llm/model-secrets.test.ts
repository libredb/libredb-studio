/** What a text of the model's server keeps, and what it never shows, for the configuration it was called with. */
import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import {
  LLMAuthError,
  type LLMConfig,
  LLMConfigError,
  LLMContextLengthError,
  LLMOwnStreamError,
  LLMRateLimitError,
  LLMSafetyError,
  LLMStreamError,
  isContextLengthError,
  refusedStream,
} from "@/lib/llm/types";
import { MODEL_KEY_WITHHELD, failureWithoutModelSecrets, withoutModelSecrets } from "@/lib/llm/utils/model-secrets";

const key = `sk-${randomUUID()}`;

const config = (overrides: Partial<LLMConfig> = {}): LLMConfig => ({
  provider: "custom",
  model: "m",
  apiKey: key,
  apiUrl: "https://gateway.test/v1",
  ...overrides,
});

describe("withoutModelSecrets", () => {
  test("a text of the server's own words stays as it is", () => {
    for (const text of ["The model m is not loaded.", "", "Still loading... wait.", '{"detail":"no such model"}']) {
      expect(withoutModelSecrets(text, config())).toBe(text);
    }
  });

  test.each([
    ["as it is", (secret: string) => secret],
    ["percent-encoded", encodeURIComponent],
    ["percent-encoded in lower case", (secret: string) => encodeURIComponent(secret).toLowerCase()],
    ["percent-encoded but for its slash", (secret: string) => encodeURIComponent(secret).replaceAll("%2F", "/")],
    ["in Base64", (secret: string) => Buffer.from(secret).toString("base64")],
    ["in Base64 behind a name", (secret: string) => Buffer.from(`studio:${secret}`).toString("base64")],
    ["escaped in JSON", (secret: string) => JSON.stringify(secret).slice(1, -1)],
  ])("the key %s", (_, written) => {
    const apiKey = `k/"+${randomUUID()}`;
    expect(withoutModelSecrets(`Refused: ${written(apiKey)}.`, config({ apiKey }))).toBe(MODEL_KEY_WITHHELD);
  });

  test("a key that holds what reads as an escape", () => {
    const apiKey = `k%41${randomUUID()}`;
    expect(withoutModelSecrets(`Refused: ${apiKey}.`, config({ apiKey }))).toBe(MODEL_KEY_WITHHELD);
  });

  test("a key with blanks around it, which are not sent", () => {
    const apiKey = ` ${key}\n`;
    expect(withoutModelSecrets(`Refused: ${key}.`, config({ apiKey }))).toBe(MODEL_KEY_WITHHELD);
    expect(withoutModelSecrets(`Refused: ${key.slice(0, 9)}...`, config({ apiKey }))).toBe("Refused: ***");
  });

  test("a key of any length counts, so a short one withholds every text that has it", () => {
    expect(withoutModelSecrets("The model is busy.", config({ apiKey: "busy" }))).toBe(MODEL_KEY_WITHHELD);
    expect(withoutModelSecrets("The model is gone.", config({ apiKey: "busy" }))).toBe("The model is gone.");
  });

  test("a key of blanks is no key", () => {
    expect(withoutModelSecrets("The model m is not loaded.", config({ apiKey: " \n" }))).toBe(
      "The model m is not loaded.",
    );
  });

  test.each([
    ["stars", `${key.slice(0, 7)}****${key.slice(-4)}`],
    ["bullets", `${key.slice(0, 7)}\u2022\u2022\u2022\u2022${key.slice(-4)}`],
    ["larger bullets", `${key.slice(0, 7)}\u25cf\u25cf\u25cf${key.slice(-4)}`],
    ["dots between its start and its end", `sk-...${key.slice(-4)}`],
    ["dots between its start and another end", `${key.slice(0, 3)}...zzzz`],
    ["dots between another start and its end", `key\u2026${key.slice(-3)}`],
    ["dots after its start", `${key.slice(0, 7)}\u2026`],
    ["dots before its end", `...${key.slice(-4)}`],
    ["stars, as another key", "pk-ab****wxyz"],
  ])("a key the server masked with %s", (_, part) => {
    expect(withoutModelSecrets(`Incorrect key: ${part} Check it.`, config())).toBe("Incorrect key: *** Check it.");
  });

  test("a piece of the key without a mask, from eight characters in a row", () => {
    for (const piece of [key.slice(0, 16), key.slice(5, 13), `x${key.slice(-8)}x`]) {
      expect(withoutModelSecrets(`Incorrect key: ${piece} Check it.`, config())).toBe("Incorrect key: *** Check it.");
    }
    const shorter = `Incorrect key: ${key.slice(0, 7)} Check it.`;
    expect(withoutModelSecrets(shorter, config())).toBe(shorter);
    expect(withoutModelSecrets("Incorrect key: abc Check it.", config({ apiKey: "abcdefg" }))).toContain("abc");
  });

  test("a piece of the key at the end of the text", () => {
    expect(withoutModelSecrets(key.slice(5, 13), config())).toBe("***");
  });

  test("a short piece beside dots counts where it is all that stands on its side, and something on the other", () => {
    const called = config({ apiKey: "qrstuvwxyz" });
    for (const masked of ["abc...yz", "qr...abc", "qrst...", "...wxyz"]) {
      expect(withoutModelSecrets(`key ${masked} end`, called)).toBe("key *** end");
    }
    for (const kept of ["...yz", "qr...", "abc...yza", "aqr...abc"]) {
      expect(withoutModelSecrets(`key ${kept} end`, called)).toBe(`key ${kept} end`);
    }
  });

  test("a key that holds dots itself", () => {
    expect(withoutModelSecrets("qr...zz", config({ apiKey: "qr..stuvwxyz" }))).toBe("***");
  });

  test("a piece of a key that holds a separator", () => {
    expect(withoutModelSecrets("no ab:ab...zz", config({ apiKey: "ab:abcdefgh" }))).toBe("no ***:***");
    const apiKey = `team:${randomUUID()}`;
    expect(withoutModelSecrets(`Unknown ${apiKey.slice(0, 12)} here.`, config({ apiKey }))).toBe(
      "Unknown ***:*** here.",
    );
  });

  test("dots that mask no part of the key keep their words", () => {
    for (const text of ["Loading...please wait", "ask-...me", "see https://x.test/... for details", "sk... wait"]) {
      expect(withoutModelSecrets(text, config())).toBe(text);
    }
  });

  test("a body of JSON keeps the words around a masked key", () => {
    const body = (shown: string) => JSON.stringify({ error: "no_model", key: shown, model: "llama3.9" });
    expect(withoutModelSecrets(body(`sk-...${key.slice(-4)}`), config())).toBe(body("***"));
    expect(withoutModelSecrets(body("sk-****wxyz"), config())).toBe(body("***"));
    expect(withoutModelSecrets(body("pk-...wxyz"), config({ apiKey: randomUUID() }))).toBe(body("pk-...wxyz"));
  });

  test.each(['"', "'", "`", "\u201c", ",", ":", ";", "=", "(", ")", "[", "]", "{", "}", "<", ">", " "])(
    "a word ends at %s",
    (separator) => {
      expect(withoutModelSecrets(`model${separator}ab***yz${separator}gone`, config())).toBe(
        `model${separator}***${separator}gone`,
      );
    },
  );

  test("no key and no address leave nothing to look for", () => {
    const none = config({ apiKey: undefined, apiUrl: undefined });
    expect(withoutModelSecrets("The model m is not loaded.", none)).toBe("The model m is not loaded.");
  });

  // Characters an address needs written as %XX, so that what was typed, what the URL holds and what it means differ.
  const typed = (start: string) => `${start}${randomUUID()}`;
  const name = typed("studio ");
  const password = typed("p@ss^");
  test.each([
    ["an address that can be read", `https://${name}:${password}@gateway.test/v1`],
    ["one written with escapes", `https://${encodeURIComponent(name)}:${encodeURIComponent(password)}@gateway.test/v1`],
    ["one whose host cannot be read", `https://${name}:${password}@gate way.test/v1`],
    ["one without its scheme", `${name}:${password}@gateway.test/v1`],
  ])("the user name and the password of %s", (_, apiUrl) => {
    const called = config({ apiUrl });
    for (const secret of [name, password]) {
      for (const text of [secret, encodeURIComponent(secret), Buffer.from(`u:${secret}`).toString("base64")]) {
        expect(withoutModelSecrets(`no route for ${text}`, called)).toBe(MODEL_KEY_WITHHELD);
      }
    }
    const refused = withoutModelSecrets(`Failed to parse URL from ${apiUrl}/chat/completions`, called);
    expect(refused).toMatch(
      /^Failed to parse URL from (https:\/\/gateway\.test\/v1|\(an address Studio cannot read\))\/chat\/completions$/,
    );
    expect(withoutModelSecrets("no route to gateway.test", called)).toBe("no route to gateway.test");
  });

  test("a password that ends the host, so that the address cannot be read", () => {
    const [user, secret] = [randomUUID(), `p#/?${randomUUID()}`];
    const called = config({ apiUrl: `https://${user}:${secret}@gateway.test/v1` });
    expect(withoutModelSecrets(`no route for ${user}`, called)).toBe(MODEL_KEY_WITHHELD);
    expect(withoutModelSecrets(`no route for ${secret}`, called)).toBe(MODEL_KEY_WITHHELD);
  });

  test("a user name alone, which some gateways take the key as, also with a stray percent sign", () => {
    const token = `100%zz${randomUUID()}`;
    expect(withoutModelSecrets(`no user ${token}`, config({ apiUrl: `https://${token}@gateway.test/v1` }))).toBe(
      MODEL_KEY_WITHHELD,
    );
  });

  test("an address in a text is shown without its user name and password, also with another path behind the host", () => {
    const apiUrl = `https://${name.replaceAll(" ", "")}:${randomUUID()}@gateway.test/v1/`;
    const origin = apiUrl.slice(0, apiUrl.indexOf("/v1"));
    for (const path of ["/v1//chat/completions", "/v1beta/models/m", "/other"]) {
      expect(withoutModelSecrets(`Will not call ${origin}${path}`, config({ apiUrl }))).toBe(
        `Will not call https://gateway.test${path}`,
      );
    }
  });

  test("an address whose path holds the key is shown as its origin, also with another version behind it", () => {
    const apiUrl = `https://gateway.test/${key}/v1`;
    for (const [path, shown] of [
      ["v1/chat/completions", "/v1/chat/completions"],
      ["v1beta/models/m", "/v1beta/models/m"],
    ]) {
      expect(withoutModelSecrets(`Error fetching from https://gateway.test/${key}/${path}`, config({ apiUrl }))).toBe(
        `Error fetching from https://gateway.test${shown}`,
      );
    }
  });

  test("an address without a path, or with blanks around it", () => {
    const address = `https://ada:${randomUUID()}@gateway.test`;
    for (const apiUrl of [address, ` ${address} `]) {
      expect(withoutModelSecrets(`Will not call ${address}/chat`, config({ apiUrl }))).toBe(
        "Will not call https://gateway.test/chat",
      );
    }
  });

  test("an address that cannot be read, with a blank behind it", () => {
    const apiUrl = `ada:${randomUUID()}@gateway.test/v1`;
    expect(withoutModelSecrets(`Failed to parse URL from ${apiUrl}/chat`, config({ apiUrl: `${apiUrl} ` }))).toBe(
      "Failed to parse URL from (an address Studio cannot read)/chat",
    );
  });

  test("a password of blanks is not looked for", () => {
    expect(withoutModelSecrets("no route", config({ apiUrl: "https://ada:%20@gateway.test/v1" }))).toBe("no route");
  });

  test("the sentence in place of a text names all that may have been in it", () => {
    expect(MODEL_KEY_WITHHELD).toContain("contained the key of the model server, or the user name, the password or");
  });

  describe("the query of an address", () => {
    const token = `a+b ${randomUUID()}`;
    const apiUrl = `https://gateway.test/v1?tenant=t&token=${token}//`;
    const sent = `?tenant=t&token=${token.replaceAll(" ", "%20")}`;

    test.each([
      [
        "in the address",
        `Error fetching from ${apiUrl}/models/m`,
        "Error fetching from https://gateway.test/v1///models/m",
      ],
      [
        "in a path",
        `Route POST:/v1${sent}///chat/completions not found`,
        "Route POST:/v1///chat/completions not found",
      ],
      ["without the slashes", `Route POST:/v1${sent}/v1beta not found`, "Route POST:/v1/v1beta not found"],
    ])("%s", (_, text, shown) => {
      expect(withoutModelSecrets(text, config({ apiUrl }))).toBe(shown);
    });

    test.each([
      ["without its question mark", sent.slice(1)],
      ["read", `tenant=t&token=${token}`],
      ["percent-encoded once more", encodeURIComponent(sent)],
      ["escaped in JSON", sent.replaceAll("&", "\\u0026")],
    ])("%s", (_, written) => {
      expect(withoutModelSecrets(`No route for ${written}.`, config({ apiUrl }))).toBe(MODEL_KEY_WITHHELD);
    });

    test("a lone question mark and a word without a value withhold nothing", () => {
      expect(withoutModelSecrets("Why? No.", config({ apiUrl: "https://gateway.test/v1?/" }))).toBe("Why? No.");
      expect(withoutModelSecrets("a debug build", config({ apiUrl: "https://gateway.test/v1?debug" }))).toBe(
        "a debug build",
      );
    });
  });
});

describe("failureWithoutModelSecrets", () => {
  test("a failure that shows nothing is handed on itself", () => {
    const failure = new TypeError("terminated");
    expect(failureWithoutModelSecrets(failure, config())).toBe(failure);
  });

  test("Studio's own sentences are never withheld, whatever word the key is", () => {
    const auth = new LLMAuthError("Invalid API Key.", "custom");
    const setup = new LLMConfigError("Model not found.", "custom");
    expect(failureWithoutModelSecrets(auth, config({ apiKey: "Key" }))).toBe(auth);
    expect(failureWithoutModelSecrets(setup, config({ apiKey: "Model" }))).toBe(setup);
    const limited = new LLMRateLimitError("Rate limit exceeded.", "custom");
    const blocked = new LLMSafetyError("The prompt was blocked.", "gemini");
    expect(failureWithoutModelSecrets(limited, config({ apiKey: "limit" }))).toBe(limited);
    expect(failureWithoutModelSecrets(blocked, config({ apiKey: "prompt" }))).toBe(blocked);
  });

  test("a stream error in Studio's own words is handed on, whatever word the key is", () => {
    const down = new LLMOwnStreamError("Cannot connect to Ollama at http://ollama:11434/v1.", "ollama");
    expect(down).toBeInstanceOf(LLMStreamError);
    expect(down.name).toBe("LLMStreamError");
    expect(failureWithoutModelSecrets(down, config({ apiKey: "ollama" }))).toBe(down);
  });

  test("the status stays in front of a text that is withheld, and only there", () => {
    const cleaned = failureWithoutModelSecrets(refusedStream(`Bad key ${key}`, "custom", 400), config());
    expect(cleaned).toMatchObject({ message: `HTTP 400: ${MODEL_KEY_WITHHELD}`, stated: { status: 400 } });
    const masked = failureWithoutModelSecrets(refusedStream("Bad key ab***yz", "custom", 400), config());
    expect((masked as Error).message).toBe("Bad key ***");
  });

  test("a message that is not in what is printed of its error", () => {
    const failure = Object.assign(new Error(`Bad key ${key}`), { [inspect.custom]: () => "Error: terminated" });
    expect((failureWithoutModelSecrets(failure, config()) as Error).message).toBe(MODEL_KEY_WITHHELD);
  });

  test("a part of the key that only a log line would print", () => {
    const failure = new Error("terminated", { cause: new Error(`Bad key ${key.slice(0, 12)}`) });
    expect(inspect(failureWithoutModelSecrets(failure, config()))).not.toContain(key.slice(0, 12));
  });

  test("any other is replaced by a stream error that holds the key nowhere", () => {
    const failures = [
      new LLMStreamError(`Bad key ${key}`, "custom"),
      new Error("terminated", { cause: new Error(`Bad key ${key}`) }),
      Object.assign(new Error("terminated"), { data: `Bad key ${key}` }),
      `Bad key ${key}`,
    ];
    for (const failure of failures) {
      const cleaned = failureWithoutModelSecrets(failure, config());
      expect(cleaned).toBeInstanceOf(LLMStreamError);
      expect((cleaned as LLMStreamError).provider).toBe("custom");
      expect(inspect(cleaned)).not.toContain(key);
    }
  });

  test("a request that was too large is still known as one", () => {
    const refused = new LLMStreamError(`${key}: maximum context length is 10 tokens. However, you sent more`, "custom");
    expect(isContextLengthError(refused)).toBe(true);
    const cleaned = failureWithoutModelSecrets(refused, config());
    expect(cleaned).toBeInstanceOf(LLMContextLengthError);
    expect((cleaned as Error).message).toBe(MODEL_KEY_WITHHELD);
  });
});
