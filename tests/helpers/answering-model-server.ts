/**
 * A model server on the loopback address that answers every request, whatever its path, as the test says: for the
 * refusals and broken answers of each provider, whose paths differ. `stand-in-model-server.ts` plays the agent's turns.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type ModelAnswer = (response: ServerResponse, request: IncomingMessage) => void;

export interface AnsweringModelServer {
  /** `127.0.0.1:<port>`, for an address the test writes around it. */
  readonly host: string;
  answer: ModelAnswer;
  stop(): Promise<void>;
}

/** Refuses with this status and this body, as JSON unless it is a text already. */
export function refusal(status: number, body: unknown): ModelAnswer {
  return (response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  };
}

export async function startAnsweringModelServer(): Promise<AnsweringModelServer> {
  const server = createServer((request, response) => {
    request.resume();
    request.once("end", () => running.answer(response, request));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const running: AnsweringModelServer = {
    host: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    answer: refusal(500, { error: { message: "The test gave no answer." } }),
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return running;
}
