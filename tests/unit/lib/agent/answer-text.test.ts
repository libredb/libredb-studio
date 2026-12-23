import { afterEach, describe, expect, test } from "bun:test";
import { type AgentAnswerTextEntry, AnswerTextWriter } from "@/lib/agent/answer-text";
import { type ProviderTextScrub, PROVIDER_TEXT_WITHHELD } from "@/lib/db/operations/provider-text";
import { secretForms } from "@/lib/db/utils/server-text";

/** The text of a turn on its way to the run's second stream (#3890): its batches, its ending and its secrets. */

const NO_SECRET: ProviderTextScrub = { type: undefined, forms: [] };
const writers: Promise<unknown>[] = [];

afterEach(async () => {
  await Promise.allSettled(writers.splice(0));
});

function harness(scrub: ProviderTextScrub = NO_SECRET, lastTurn = 0) {
  const written: AgentAnswerTextEntry[] = [];
  const writer = new AnswerTextWriter({ write: async (entry) => void written.push(entry), scrub, lastTurn });
  const texts = (turn?: number) =>
    written.flatMap((entry) =>
      entry.kind === "answer-text" && (turn === undefined || entry.turn === turn) ? [entry.text] : [],
    );
  /** A turn that says `deltas` one after the other and calls `calls` tools. */
  const say = (deltas: readonly string[], calls = 0, finishReason: string | null = "stop") => {
    const turn = writer.during(async (onText) => {
      for (const delta of deltas) onText(delta);
      return { toolCalls: Array.from({ length: calls }), finishReason };
    });
    writers.push(turn);
    return turn;
  };
  return { writer, written, texts, say };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("batches", () => {
  test("are written at 400 characters, and the rest when the turn ends", async () => {
    const h = harness();
    await h.say(Array.from({ length: 90 }, () => "0123456789"));
    expect(h.texts().map(({ length }) => length)).toEqual([400, 400, 100]);
    expect(h.written.every(({ turn }) => turn === 1)).toBe(true);
  });

  test("are written after 250 ms when fewer characters came, while the turn goes on", async () => {
    const h = harness();
    let end = () => {};
    const turn = h.writer.during(async (onText) => {
      onText("There ");
      onText("are 12");
      await new Promise<void>((resolve) => (end = resolve));
      return { toolCalls: [], finishReason: "stop" };
    });
    await pause(100);
    expect(h.written).toEqual([]);
    await pause(300);
    expect(h.texts()).toEqual(["There are 12"]);
    end();
    await turn;
    expect(h.written).toHaveLength(1);
  });

  test("are written one at a time and in order, also by a store that answers late", async () => {
    let busy = 0;
    const written: string[] = [];
    const writer = new AnswerTextWriter({
      scrub: NO_SECRET,
      lastTurn: 0,
      write: async (entry) => {
        expect(++busy).toBe(1);
        await pause(5);
        busy -= 1;
        if (entry.kind === "answer-text") written.push(entry.text);
      },
    });
    const text = Array.from({ length: 200 }, (_, n) => `${n} is a number. `);
    await writer.during(async (onText) => {
      text.forEach(onText);
      return { toolCalls: [], finishReason: "stop" };
    });
    expect(written.length).toBeGreaterThan(3);
    expect(written.join("")).toBe(text.join(""));
  });

  test("a turn without text writes nothing", async () => {
    const h = harness();
    await h.say([], 1);
    await h.writer.notTheAnswer();
    expect(h.written).toEqual([]);
  });
});

describe("a turn that was not the answer", () => {
  test("ends with final false as soon as it called a tool, once", async () => {
    const h = harness();
    await h.say(["Let me look."], 1);
    const lines: AgentAnswerTextEntry[] = [
      { kind: "answer-text", turn: 1, text: "Let me look." },
      { kind: "answer-text-end", turn: 1, final: false },
    ];
    expect(h.written).toEqual(lines);
    await h.writer.notTheAnswer();
    expect(h.written).toEqual(lines);
  });

  test("ends with final false when the drive says so, and the next turn has the next number", async () => {
    const h = harness();
    await h.say(["I think so."]);
    expect(h.written).toHaveLength(1);
    await h.writer.notTheAnswer();
    await h.say(["There are 12."]);
    expect(h.written.slice(1)).toEqual([
      { kind: "answer-text-end", turn: 1, final: false },
      { kind: "answer-text", turn: 2, text: "There are 12." },
    ]);
  });

  test("a later drive goes on after the turns that are there", async () => {
    const h = harness(NO_SECRET, 4);
    await h.say(["More."]);
    expect(h.written).toEqual([{ kind: "answer-text", turn: 5, text: "More." }]);
  });
});

describe("a failure", () => {
  test("in the middle of a turn keeps the text so far and is thrown as it was", async () => {
    const h = harness();
    const broke = h.writer.during(async (onText) => {
      onText("There are");
      throw new Error("the model went away");
    });
    await expect(broke).rejects.toThrow("the model went away");
    expect(h.texts()).toEqual(["There are"]);
  });

  test("of the store ends the turn with the store's own error", async () => {
    const writer = new AnswerTextWriter({
      scrub: NO_SECRET,
      lastTurn: 0,
      write: async () => {
        throw new Error("the disk is full");
      },
    });
    const turn = writer.during(async (onText) => {
      onText("x".repeat(900));
      await pause(5);
      return { toolCalls: [], finishReason: "stop" };
    });
    await expect(turn).rejects.toThrow("the disk is full");
  });
});

describe("a secret of the connection", () => {
  // Made here, so no credential stands in a file.
  const secret = `S${crypto.randomUUID().slice(0, 10)}"é`;
  const scrub: ProviderTextScrub = { type: undefined, forms: secretForms([secret]) };
  const longest = Math.max(...scrub.forms.map(({ length }) => length));

  /** No piece of the secret longer than what two texts share by chance may stand before the sentence. */
  const leaked = (texts: readonly string[], spelled: string) => {
    const said = texts.join("");
    for (let from = 0; from + 4 <= spelled.length; from += 1) {
      if (said.includes(spelled.slice(from, from + 4))) return spelled.slice(from, from + 4);
    }
    return null;
  };

  const spellings: readonly (readonly [string, string])[] = [
    ["as it is", secret],
    ["as base64", Buffer.from(secret, "utf8").toString("base64")],
    ["in a JSON string", JSON.stringify(secret).slice(1, -1)],
    [
      "with every character escaped",
      [...secret].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""),
    ],
    ["with a control character in it", [...secret].join("\u0001")],
  ];

  test.each(spellings)("%s, split at every position over two batches, is never written", async (_, spelled) => {
    for (let split = 0; split <= spelled.length; split += 1) {
      const h = harness(scrub);
      // The first part ends a batch by its length, so whatever is not held back is written before the rest comes.
      await h.say(["-".repeat(400 + longest) + spelled.slice(0, split), `${spelled.slice(split)} and more`]);
      // A batch was written before the secret was whole, or there would be nothing to look at.
      if (split < 6) expect(h.texts().length, `split at ${split}`).toBe(2);
      const texts = h.texts();
      expect(texts.at(-1), `split at ${split}`).toBe(PROVIDER_TEXT_WITHHELD);
      expect(leaked(texts.slice(0, -1), spelled), `split at ${split}`).toBeNull();
    }
  });

  test.each(spellings)("%s, arriving one character at a time, is never written", async (_, spelled) => {
    const h = harness(scrub);
    await h.say([..."-".repeat(390), ...spelled, ..."-".repeat(900)]);
    expect(leaked(h.texts().slice(0, -1), spelled)).toBeNull();
    expect(h.texts().at(-1)).toBe(PROVIDER_TEXT_WITHHELD);
  });

  test("whose rest is still coming is held back when the 250 ms are over", async () => {
    const h = harness(scrub);
    const start = "-".repeat(20);
    const turn = h.writer.during(async (onText) => {
      onText(start.repeat(5) + secret.slice(0, -2));
      await pause(400);
      expect(h.texts().join("")).toStartWith(start);
      expect(leaked(h.texts(), secret)).toBeNull();
      return { toolCalls: [], finishReason: "stop" };
    });
    writers.push(turn);
    await turn;
  });

  test.each([null, "length", "content-filter", "error", "other"])(
    "is held back by a turn that did not end by itself (%p), in what is recorded of it too",
    async (finishReason) => {
      const h = harness(scrub);
      const start = "-".repeat(100);
      const { said } = await h.say([start, secret.slice(0, -2)], 0, finishReason);
      expect(said.length).toBeGreaterThan(0);
      expect(h.texts().join("")).toBe(said);
      expect(leaked([said], secret)).toBeNull();
      expect((await harness(scrub).say([start, secret.slice(0, -2)])).said).toBe(start + secret.slice(0, -2));
      expect((await harness(scrub).say([start, secret, start], 0, finishReason)).said).toBe(PROVIDER_TEXT_WITHHELD);
    },
  );

  test("ends the text of its turn, and the next turn is written again", async () => {
    const h = harness(scrub);
    await h.say([`It is ${secret}.`, "x".repeat(2_000)]);
    await h.writer.notTheAnswer();
    await h.say(["There are 12."]);
    expect(h.texts(1)).toEqual([PROVIDER_TEXT_WITHHELD]);
    expect(h.texts(2)).toEqual(["There are 12."]);
  });

  test("a text without it is written whole, held back only until the turn ends", async () => {
    const h = harness(scrub);
    const text = "A path C:\\new\\table and a word. ".repeat(60);
    await h.say([text]);
    expect(h.texts().length).toBeGreaterThan(1);
    expect(h.texts().join("")).toBe(text);
  });

  test("that is a long key does not keep a text from being shown as it comes, nor a cut one from being kept", async () => {
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(2_250))).toString("base64");
    const keyScrub: ProviderTextScrub = { type: undefined, forms: secretForms([key]) };
    expect(key).toHaveLength(3_000);
    const text = "There are 12 orders. ".repeat(60);
    for (const finishReason of ["stop", "length", null]) {
      const h = harness(keyScrub);
      const words = text.split(/(?<= )/);
      let shown = 0;
      const { said } = await h.writer.during(async (onText) => {
        for (const word of words) onText(word);
        await pause(0);
        shown = h.texts().join("").length;
        return { toolCalls: [], finishReason };
      });
      expect(shown).toBeGreaterThanOrEqual(1_200);
      expect(said).toBe(text);
      expect(h.texts().join("")).toBe(text);
    }
    const inside = harness(keyScrub);
    expect((await inside.say([text, key.slice(0, 2_000)], 0, "length")).said).toBe(text);
  });

  test("split over two, three and many batches at random places never reaches the stream", async () => {
    let state = 3_890;
    const next = (below: number) => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return Math.floor((state / 2 ** 32) * below);
    };
    for (let round = 0; round < 150; round += 1) {
      const form = scrub.forms[next(scrub.forms.length)] ?? "";
      const before = "It is a word. ".repeat(40 + next(60)).slice(next(14));
      const text = `${before}${form}${" And more.".repeat(next(60))}`;
      const parts = [2, 3, 200][round % 3];
      const cuts = Array.from({ length: parts - 1 }, () =>
        round % 2 ? next(text.length) : before.length + next(form.length),
      ).sort((a, b) => a - b);
      const h = harness(scrub);
      const said = await h.say([0, ...cuts].map((from, at) => text.slice(from, cuts[at])));
      const shown = h.texts();
      expect(shown.at(-1), `round ${round}`).toBe(PROVIDER_TEXT_WITHHELD);
      expect(said.said).toBe(PROVIDER_TEXT_WITHHELD);
      expect(before.startsWith(shown.slice(0, -1).join("")), `round ${round}`).toBe(true);
    }
  });
});
