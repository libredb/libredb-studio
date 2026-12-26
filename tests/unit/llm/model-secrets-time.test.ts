/**
 * How long the scrub of a model server's text takes on long texts. The server chooses the text, so no text may hold the
 * event loop. The texts are read in a child process, which is killed when one of them does not end.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import path from "node:path";
import { boundedChild } from "../../helpers/bounded-node-child";

/** What each text of 300,000 characters repeats. The keys below begin and end with it too. */
const PIECES = [
  ...["a", ".", "..a", "*", "**a", "***a", "\u2022", "%", "%2b", "@", "/", " ", "\\", '"', '"a",'],
  ...["a...", "aaaa...", "...aaaa"],
];
/** Each call took under 50 ms on a developer's machine. A CI runner is several times slower, a square many thousand. */
const LONGEST_MS = 1_000;

interface Deps {
  withoutModelSecrets: typeof import("@/lib/llm/utils/model-secrets").withoutModelSecrets;
  failureWithoutModelSecrets: typeof import("@/lib/llm/utils/model-secrets").failureWithoutModelSecrets;
}

const child = boundedChild({
  label: "model-secrets-time",
  imports: [
    {
      from: path.resolve(import.meta.dir, "../../../src/lib/llm/utils/model-secrets.ts"),
      names: ["withoutModelSecrets", "failureWithoutModelSecrets"],
    },
  ],
  runCase: ({ withoutModelSecrets, failureWithoutModelSecrets }: Deps, pieces: string) => {
    const took: [string, number][] = [];
    for (const piece of JSON.parse(pieces) as string[]) {
      const text = piece.repeat(300_000 / piece.length);
      const called = { provider: "custom", model: "m", apiKey: `aaaa${piece}zzzz${piece}aaaa` } as const;
      // Nothing of this address is in a text: one that is withheld at once would measure nothing.
      const address = "https://name:password@gateway.test/v1?token=value";
      const calls: Record<string, () => unknown> = {
        "a text": () => withoutModelSecrets(text, { ...called, apiUrl: address }),
        "a failure": () => failureWithoutModelSecrets(new Error(text), { ...called, apiUrl: address }),
        "an address": () => withoutModelSecrets("refused", { ...called, apiUrl: text }),
        "an address with a scheme": () => withoutModelSecrets("refused", { ...called, apiUrl: `http://${text}` }),
        "a query": () => withoutModelSecrets("refused", { ...called, apiUrl: `http://h?${text}x` }),
      };
      for (const [name, call] of Object.entries(calls)) {
        const start = performance.now();
        call();
        took.push([`${name} of ${piece}`, performance.now() - start]);
      }
    }
    return took;
  },
  heapLimitMiB: 256,
  caseBudgetMs: 30_000,
});

beforeAll(() => child.build());
afterAll(() => child.remove());

test("no long text, address or query takes long to read", async () => {
  const took = await child.run<[string, number][]>(JSON.stringify(PIECES));
  expect(took).toHaveLength(PIECES.length * 5);
  expect(took.filter(([, ms]) => ms > LONGEST_MS)).toEqual([]);
}, 45_000);
