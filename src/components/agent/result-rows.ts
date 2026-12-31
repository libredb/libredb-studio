/**
 * The rows of the results a conversation names (#3891). The server holds them for a while after an answer, so each
 * result's rows are read once, when its card needs them, and kept as long as the shell is on the page.
 */
import { hydrateAgentArtifact } from "./hydration";
import { answered, sentenceOf } from "./conversation-wire";
import { gridBar, ROWS_NOT_HELD, ROWS_UNREADABLE } from "./copy";
import type { AgentResultRows } from "./ResultCard";
import type { AgentTurnResult } from "./turn-types";
import type { ReadArtifact } from "./use-agent-artifact";

type ReadResult = Pick<AgentTurnResult, "runId" | "correlationId" | "resultId">;

const UNASKED: AgentResultRows = Object.freeze({ state: "unasked" });
const READING: AgentResultRows = Object.freeze({ state: "reading" });

/** The server's answer where it held the rows once and does not any more. */
const RELEASED_STATUS = 410;

const keyOf = ({ runId, correlationId }: ReadResult): string => `${runId}/${correlationId}`;
const runPath = (runId: string): string => `/api/agent/runs/${encodeURIComponent(runId)}`;
const timeOf = (atMs: number): string =>
  new Date(atMs).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export class ResultRows {
  private readonly known = new Map<string, AgentResultRows>();
  private readonly onTheirWay = new Map<string, Promise<void>>();
  private readonly bodies = new Map<string, unknown>();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly of = (result: ReadResult): AgentResultRows => this.known.get(keyOf(result)) ?? UNASKED;

  /** Reads the held rows, unless they are here. Two that ask at once wait for the same answer. */
  readonly read = async (result: ReadResult): Promise<void> => {
    const { state } = this.of(result);
    if (state === "held" || state === "released") return;
    const key = keyOf(result);
    const reading = this.onTheirWay.get(key) ?? this.readHeld(result);
    this.onTheirWay.set(key, reading);
    await reading;
    this.onTheirWay.delete(key);
  };

  private async readHeld(result: ReadResult): Promise<void> {
    this.set(result, READING);
    const answer = await answered(`${runPath(result.runId)}/artifacts/${encodeURIComponent(result.correlationId)}`);
    if ("value" in answer) this.hold(result, answer.value, null);
    else if (answer.status === RELEASED_STATUS) this.set(result, { state: "released" });
    else this.set(result, { state: "unreadable", sentence: sentenceOf(answer.refusal) });
  }

  /** Runs the result's query again, by a press, after its rows were gone. */
  readonly readAgain = async (result: ReadResult): Promise<void> => {
    if (result.resultId === null || this.of(result).state === "reading") return;
    this.set(result, READING);
    const answer = await answered(`${runPath(result.runId)}/results/${encodeURIComponent(result.resultId)}/read`, {
      method: "POST",
    });
    if ("refusal" in answer) {
      this.set(result, { state: "unreadable", sentence: sentenceOf(answer.refusal) });
      return;
    }
    const body = answer.value as { readonly readAtMs?: unknown } | null;
    const readAtMs = typeof body?.readAtMs === "number" ? body.readAtMs : Date.now();
    this.hold(result, { ...body, correlationId: result.correlationId }, timeOf(readAtMs));
  };

  /** What the bottom panel shows of this result: its rows, or its plan, and the chart the answer asked for. */
  readonly forPanel = async (result: AgentTurnResult, question: string): Promise<ReadArtifact> => {
    await this.read(result);
    const shown = hydrateAgentArtifact(this.bodies.get(keyOf(result)), result.chart ?? undefined);
    const rows = this.of(result);
    if (shown !== null) {
      const readAgain = rows.state === "held" && rows.readAgainAt !== null;
      return { shown: { ...shown, provenance: gridBar(question, readAgain) } };
    }
    if (rows.state === "released") return { refused: ROWS_NOT_HELD };
    return { refused: (rows.state === "unreadable" ? rows.sentence : null) ?? ROWS_UNREADABLE };
  };

  private hold(result: ReadResult, body: unknown, readAgainAt: string | null): void {
    const served = hydrateAgentArtifact(body);
    if (served === null) {
      this.set(result, { state: "unreadable", sentence: null });
      return;
    }
    this.bodies.set(keyOf(result), body);
    const { result: rows, maskingExemptColumns } = served;
    this.set(result, {
      state: "held",
      result: rows,
      ...(maskingExemptColumns === undefined ? {} : { maskingExemptColumns }),
      readAgainAt,
    });
  }

  private set(result: ReadResult, rows: AgentResultRows): void {
    this.known.set(keyOf(result), rows);
    for (const listener of this.listeners) listener();
  }
}
