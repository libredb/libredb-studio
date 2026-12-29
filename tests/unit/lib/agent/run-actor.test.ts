import { describe, expect, test } from "bun:test";
import { runActorIdentity, runActorOf } from "@/lib/agent/run-actor";
import type { UserPayload } from "@/lib/auth";

describe("runActorIdentity", () => {
  test("a username actor's identity carries no subject", () => {
    expect(runActorIdentity({ sessionId: "ada", role: "user" })).toEqual({ role: "user", username: "ada" });
  });

  test("a username actor named like a subject principal carries no subject", () => {
    const name = JSON.stringify(["a@b", "https://idp.example"]);
    expect(runActorIdentity(runActorOf({ username: name, role: "user" } as UserPayload))).toEqual({
      role: "user",
      username: name,
    });
  });

  test("a subject actor's identity carries its subject and comparable issuer", () => {
    const actor = runActorOf({
      username: "ada@example.com",
      role: "user",
      idpSubject: "sub-1",
      idpIssuer: "https://idp.example/",
    } as UserPayload);
    expect(runActorIdentity(actor)).toEqual({
      role: "user",
      username: "ada@example.com",
      idpSubject: "sub-1",
      idpIssuer: "https://idp.example",
    });
  });
});
