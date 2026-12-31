"use client";

import { useEffect, useState } from "react";
import {
  readScreenAnswer,
  type ScreenFailure,
  type ScreenRead,
  unexpected,
  unreachable,
} from "@/components/admin/providers/screen-answer";
import type { CardChange } from "@/hooks/use-admin-settings";
import { appFetch } from "@/lib/config/base-path";
import type { ModelTestAnswer, SettingRow, SettingsModelTest } from "@/lib/settings/answer";

export type ModelTestView =
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | { readonly kind: "cancelled"; readonly because: "asked" | "changed" }
  | { readonly kind: "answered"; readonly answer: ModelTestAnswer }
  /** `isOutdated`: Studio refused because its settings are not what the page shows. */
  | { readonly kind: "failed"; readonly sentence: string; readonly isOutdated: boolean }
  /** No test: the settings were read again after a refusal. */
  | { readonly kind: "read-again" };

/** What a test is of: the change, made on this version of the stored settings, over what the card shows of each. */
export interface ModelTestSubject {
  readonly change: CardChange;
  readonly version: number;
  /** The environment behind a value can change with a restart, which leaves the version as it is. */
  readonly shown: readonly Pick<SettingRow, "value" | "lockedBy">[];
}

interface ModelTest {
  /** Null until the next drawing, which then holds the settings that were read. */
  readonly of: ModelTestSubject | null;
  readonly view: ModelTestView;
  readonly request: AbortController | null;
}

const IDLE: ModelTestView = { kind: "idle" };

const isSame = (one: ModelTestSubject, other: ModelTestSubject): boolean =>
  JSON.stringify(one) === JSON.stringify(other);

async function ask({ change, version }: ModelTestSubject, signal: AbortSignal): Promise<ScreenRead<ModelTestAnswer>> {
  try {
    const response = await appFetch("/api/admin/settings/model-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // As a save names them, so a typed key goes only to the provider and the address the person sees.
      body: JSON.stringify({ baseVersion: version, ...change } satisfies SettingsModelTest),
      signal,
    });
    const read = await readScreenAnswer<Partial<ModelTestAnswer>>(response);
    if (!read.ok) return read;
    const { result, sentence } = read.body;
    if (result === undefined || sentence === undefined) return { ok: false, failure: unexpected(read.status) };
    return { ...read, body: { result, sentence } };
  } catch (error) {
    return { ok: false, failure: unreachable(error) };
  }
}

/**
 * Asks for a test of the AI model (POST /api/admin/settings/model-test) with `subject`, one at a time. A result belongs
 * to the values it was made with: once one of them changes it goes, and a test that runs ends, as it does when the card
 * goes away. `onRefused` is told of a refusal first, and answers what is left to say here, null for nothing.
 */
export function useModelTest(subject: ModelTestSubject, onRefused: (failure: ScreenFailure) => string | null) {
  const [test, setTest] = useState<ModelTest | null>(null);
  if (test?.of === null) {
    setTest({ ...test, of: subject });
  } else if (test && !isSame(test.of, subject)) {
    const isRunning = test.view.kind === "running";
    setTest(isRunning ? { of: subject, view: { kind: "cancelled", because: "changed" }, request: null } : null);
  }

  // The request ends with the test it was sent for, whatever ended that.
  const request = test?.request ?? null;
  useEffect(() => (request === null ? undefined : () => request.abort()), [request]);

  async function run(): Promise<void> {
    if (request !== null) return;
    const sent = new AbortController();
    setTest({ of: subject, view: { kind: "running" }, request: sent });
    const read = await ask(subject, sent.signal);
    if (sent.signal.aborted) return;
    const answered = (view: ModelTestView) =>
      setTest((now) => (now?.request === sent ? { of: now.of, view, request: null } : now));
    if (read.ok) return answered({ kind: "answered", answer: read.body });
    const { status, reason } = read.failure;
    const sentence = onRefused(read.failure);
    const isOutdated = reason !== null && (status === 409 || status === 503);
    answered(sentence === null ? IDLE : { kind: "failed", sentence, isOutdated });
  }

  function cancel() {
    setTest({ of: subject, view: { kind: "cancelled", because: "asked" }, request: null });
  }

  function sayReadAgain() {
    setTest({ of: null, view: { kind: "read-again" }, request: null });
  }

  return { view: test?.view ?? IDLE, run, cancel, forget: () => setTest(null), sayReadAgain };
}
