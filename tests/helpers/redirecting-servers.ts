import http from "node:http";
import type { AddressInfo } from "node:net";

export interface Arrival {
  /** The origin that was asked. */
  readonly origin: string;
  readonly method: string;
  readonly path: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

export interface RedirectingServers {
  /** Two origins: one address, two ports. */
  readonly first: string;
  readonly second: string;
  /** Every request since the last `redirect`, in order. */
  readonly arrivals: Arrival[];
  /** What a path answers: a status and a Location. Any other path answers an event stream with one empty event. */
  redirect(answers: Readonly<Record<string, { status: number; location?: string }>>): void;
  stop(): Promise<void>;
}

/** Two model servers on 127.0.0.1 that answer as `redirect` says. A path that ends in `*` stands for all that begin so. */
export async function startRedirectingServers(): Promise<RedirectingServers> {
  const arrivals: Arrival[] = [];
  let answers: Readonly<Record<string, { status: number; location?: string }>> = {};
  const answerTo = (path: string) =>
    answers[path] ??
    Object.entries(answers).find(([key]) => key.endsWith("*") && path.startsWith(key.slice(0, -1)))?.[1];

  const servers = [0, 1].map(() =>
    http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const { method = "", url: path = "", headers } = request;
        arrivals.push({
          origin: `http://${headers.host}`,
          method,
          path,
          headers,
          body: Buffer.concat(chunks).toString(),
        });
        const answer = answerTo(path);
        if (answer === undefined) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end("data: {}\n\n");
          return;
        }
        response.writeHead(answer.status, answer.location === undefined ? {} : { location: answer.location });
        response.end("moved");
      });
    }),
  );
  await Promise.all(servers.map((server) => new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))));
  const [first, second] = servers.map((server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`);

  return {
    first,
    second,
    arrivals,
    redirect(next) {
      answers = next;
      arrivals.length = 0;
    },
    async stop() {
      await Promise.all(
        servers.map((server) => {
          server.closeAllConnections();
          return new Promise<void>((closed) => server.close(() => closed()));
        }),
      );
    },
  };
}
