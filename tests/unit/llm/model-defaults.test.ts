import { describe, expect, test } from "bun:test";
import { addressIdentity, ownAddress, PROVIDERS, providerOf, withoutTrailingSlashes } from "@/lib/llm/model-defaults";

describe("providerOf", () => {
  test("knows the four providers, in any letter case", () => {
    expect([...PROVIDERS].sort()).toEqual(["custom", "gemini", "ollama", "openai"]);
    for (const provider of PROVIDERS) expect(providerOf(provider.toUpperCase())).toBe(provider);
  });

  test("anything else is the default", () => {
    for (const text of [undefined, "", " openai ", "opnai", "constructor"]) expect(providerOf(text)).toBe("gemini");
  });
});

describe("ownAddress", () => {
  // Written out by hand on purpose. A stored key is kept for one address, and none typed means the provider's own: after
  // a change here an administrator who typed the old address out is asked for the key again.
  test("a changed address of a provider asks for saved keys again", () => {
    expect(Object.fromEntries(PROVIDERS.map((provider) => [provider, ownAddress(provider)]))).toEqual({
      gemini: "https://generativelanguage.googleapis.com/v1beta",
      openai: "https://api.openai.com/v1",
      ollama: "http://localhost:11434/v1",
      custom: null,
    });
  });

  test("a provider Studio does not know has none", () => {
    for (const name of ["opnai", "constructor", ""]) expect(ownAddress(name)).toBeNull();
  });
});

describe("addressIdentity", () => {
  // The identity is a final format: it decides which saved keys open in a later version.
  test.each([
    // The provider's own address, typed or not.
    ["openai", "", ""],
    ["openai", "   ", ""],
    ["openai", "https://api.openai.com/v1", ""],
    ["openai", "https://API.openai.com/v1/", ""],
    ["openai", "HTTPS://API.OPENAI.COM:443/v1//", ""],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta/", ""],
    ["ollama", " http://LOCALHOST:11434/v1 ", ""],
    // The same address is not the own one of another provider.
    ["custom", "https://api.openai.com/v1", "https://api.openai.com/v1"],
    ["gemini", "https://generativelanguage.googleapis.com", "https://generativelanguage.googleapis.com"],
    // Letter case of the host, a default port and slashes at the end do not count.
    ["custom", "http://LLM.test:80/v1/", "http://llm.test/v1"],
    ["custom", "http://llm.test/", "http://llm.test"],
    ["openai", "https://proxy.test/v1", "https://proxy.test/v1"],
    // Another port, path, user, scheme or query does.
    ["custom", "http://llm.test:8080/v1", "http://llm.test:8080/v1"],
    ["custom", "http://llm.test/V1", "http://llm.test/V1"],
    ["custom", "https://llm.test/v1", "https://llm.test/v1"],
    ["custom", "http://ada@llm.test/v1", "http://ada@llm.test/v1"],
    ["custom", "http://llm.test/v1/?a=/", "http://llm.test/v1/?a=/"],
    ["custom", "http://llm.test/v1/#a/", "http://llm.test/v1/#a/"],
    // Slashes and blanks at the end do not count, also where the path that is called keeps them.
    ["custom", "http://h.test/v1", "http://h.test/v1"],
    ["custom", "http://h.test/v1//", "http://h.test/v1"],
    ["custom", "http://h.test/v1 ", "http://h.test/v1"],
    ["custom", "http://h.test/v1\u00a0", "http://h.test/v1"],
    ["custom", "http://h.test/v1\\", "http://h.test/v1"],
    // A text that is no http address is itself, without the space around it.
    ["custom", " llm.test/v1/ ", "llm.test/v1/"],
    ["custom", "ftp://llm.test/", "ftp://llm.test/"],
  ])("%s at %j is %j", (provider, address, identity) => {
    expect(addressIdentity(address, provider)).toBe(identity);
  });

  test("the identity of an identity is itself", () => {
    for (const address of ["http://LLM.test:80/v1//", "http://llm.test/v1/?a=/", "llm.test/v1/"]) {
      const identity = addressIdentity(address, "custom");
      expect(addressIdentity(identity, "custom")).toBe(identity);
    }
  });
});

test("withoutTrailingSlashes leaves an address with a query or a fragment as it is", () => {
  expect(withoutTrailingSlashes("http://llm.test/v1//")).toBe("http://llm.test/v1");
  expect(withoutTrailingSlashes("http://llm.test/v1")).toBe("http://llm.test/v1");
  expect(withoutTrailingSlashes("http://llm.test//a/b//")).toBe("http://llm.test//a/b");
  expect(withoutTrailingSlashes("///")).toBe("");
  expect(withoutTrailingSlashes("http://llm.test/v1?a=/")).toBe("http://llm.test/v1?a=/");
  expect(withoutTrailingSlashes("http://llm.test/v1#a/")).toBe("http://llm.test/v1#a/");
});
