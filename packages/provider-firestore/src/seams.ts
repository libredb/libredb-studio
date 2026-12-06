/**
 * Every effect of the Firestore provider goes through one FirestoreSeams record: the transport factory with the lane
 * it is for, the clock, sleeps and deadlines, the call's declared environment, files, the home directory and the
 * platform. This is the one module of the package that touches node:fs, node:os, the clock or timers, and it reads
 * no variable itself: the environment is the call's reader (`ctx.env`), which reads only the names the manifest
 * declares in `runtime.env`. A test hands in fakes and needs no mock.module(), no real variable, no real file and no
 * real wait.
 */
import { readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import type { EnvReader } from "@libredb/provider-sdk/calls";
import { createTextTransport, type TextTransport, type TextTransportOptions } from "@libredb/provider-sdk/net";
import type { GoogleAuthLane } from "./google/token-source";

/** Which lane a transport serves: Firestore's API, the emulator, or a credential endpoint of the Google sign-in. */
export type LaneKind = "api" | "emulator" | GoogleAuthLane;

export interface FirestoreSeams {
  createTransport(options: TextTransportOptions, lane: LaneKind): TextTransport;
  /** Milliseconds since the epoch. */
  now(): number;
  /** Resolves after `ms`, or rejects with the signal's reason when it aborts first. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** A signal that aborts with a TimeoutError DOMException after `ms`, as AbortSignal.timeout does. */
  timeoutSignal(ms: number): AbortSignal;
  /** The call's declared environment (`ctx.env`). */
  readonly env: EnvReader;
  /** UTF-8; throws on any failure, with the runtime's errno `code`. */
  readFile(path: string): string;
  homeDir(): string;
  readonly platform: string;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The real seams over the call's environment `env`, with any member `partial` names in its place. The transport factory
 * drops the lane, which only a test's fake reads.
 */
export function resolveSeams(env: EnvReader, partial: Partial<Omit<FirestoreSeams, "env">> = {}): FirestoreSeams {
  return Object.freeze({
    createTransport: partial.createTransport ?? ((options: TextTransportOptions) => createTextTransport(options)),
    now: partial.now ?? (() => Date.now()),
    sleep: partial.sleep ?? sleep,
    timeoutSignal: partial.timeoutSignal ?? ((ms: number) => AbortSignal.timeout(ms)),
    env,
    readFile: partial.readFile ?? ((path: string) => readFileSync(path, "utf8")),
    homeDir: partial.homeDir ?? (() => homedir()),
    platform: partial.platform ?? platform(),
  });
}
