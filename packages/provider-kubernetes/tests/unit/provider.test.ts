/**
 * The Kubernetes record's sessions, through the SDK's `serve` as Studio's host reaches it: the open and its reads, a
 * failed open that closes its transport, the console's run with its page, its bound, its registry and its refusals,
 * the agent's read-only execute on a session opened for it, the tree, the YAML view, health, the overview panel, and
 * Test Connection's check.
 *
 * Ported from Studio's legacy provider test with its titles where the body is the same call: a legacy `connect` is the
 * record's open, `query` a console execute of every row, `queryReadOnly` a read-only execute on a session opened under
 * the agent's profile, and `connectWarnings` the open's declared cautions with the check's. The lifecycle of a provider
 * object (a second connect, a disconnect or a health check while a session is opening, a call before connect) is the
 * host's session cache now, and the declarations are the manifest's; the case table names each title's home.
 *
 * A held request is waited for by the signal the transport gives when it reaches it, never by a timer, and every
 * refusal is read by a plain await.
 */
import { describe, expect, test } from "bun:test";
import { cautionText, checkOpenCautions } from "@libredb/provider-sdk/calls";
import type { ProviderManifest } from "@libredb/provider-sdk/manifest";
import manifestJson from "../../libredb-provider.json" with { type: "json" };
import { MACHINE_ESTIMATE_SENTENCE } from "../../src/machine-read";
import { VERSION_FLOOR_SENTENCE } from "../../src/discovery";
import {
  AuthenticationError,
  DatabaseConfigError,
  QueryCancelledError,
  QueryError,
  RefusedBeforeSendError,
} from "../../src/failures";
import { KUBERNETES_MAX_EMPTY_PAGES } from "../../src/limits";
import { kubernetesProviderImpl } from "../../src/provider";
import { MACHINE_REDACTED } from "../../src/redaction";
import { EMPTY_PAGES_SENTENCE } from "../../src/table";
import { KUBERNETES_FAILURES, KubernetesTransportFailure } from "../../src/transport-failures";
import { fakeCluster, type FakeClusterOptions, manyRows } from "../helpers/cluster";
import { jwt } from "../helpers/connection";
import { discoveryList, resource } from "../helpers/discovery";
import { markerSecret, secretMarker } from "../helpers/marked-secret";
import { KUBERNETES_SAMPLE_MARKERS as marker } from "../helpers/markers";
import { AGENT_STATEMENTS, type Opening, openContext, refusalOf, rejection, servedProvider } from "../helpers/served";
import { jsonAnswer, type KubernetesAnswerFn, recordingKubernetesTransport, statusAnswer } from "../helpers/transport";

const [engine] = (manifestJson as unknown as ProviderManifest).engines;

function providerWith(answer: KubernetesAnswerFn, opening: Opening = {}) {
  const transport = recordingKubernetesTransport(answer);
  const provider = servedProvider(transport, opening);
  return { provider, transport };
}

/** What Test Connection shows for one open: the open's declared cautions with their counts, then the check's texts. */
async function connectWarnings(provider: ReturnType<typeof servedProvider>): Promise<string[]> {
  const read = checkOpenCautions(engine?.cautions, provider.opened().cautions ?? []);
  if (read.kind !== "named") throw new Error(`the cautions were refused: ${JSON.stringify(read.refusals)}`);
  const checked = await provider.testConnectionCautions();
  return [...read.named.map((named) => cautionText(named)), ...checked.map((caution) => caution.text)];
}

const SHOP: FakeClusterOptions = {
  lists: {
    "/api/v1/namespaces": [{ name: "default" }, { name: "shop" }],
    "/api/v1/namespaces/shop/pods": [{ name: "web-1", ready: "1/1", status: "Running" }],
  },
  objects: { "/api/v1/namespaces/shop/pods/web-1": { kind: "Pod", metadata: { name: "web-1", namespace: "shop" } } },
};

const NAMESPACE_LIST = "GET /api/v1/namespaces?limit=500&includeObject=None";
const REVIEW = "POST /apis/authorization.k8s.io/v1/selfsubjectaccessreviews";

describe("declarations", () => {
  test("building a provider sends nothing", () => {
    const { transport } = providerWith(fakeCluster());
    expect(transport.calls).toEqual([]);
    expect(transport.built).toEqual([]);
  });
});

describe("connect", () => {
  test("reads discovery, the namespace list and the six reviews, then answers its warnings", async () => {
    const { provider, transport } = providerWith(
      fakeCluster({ ...SHOP, allows: (attributes) => attributes.verb === "*" }),
    );
    await provider.connect();
    const lines = transport.calls.map((entry) => entry.method);
    // The open reads discovery and the namespace list alone; the six reviews are Test Connection's check's.
    expect(lines).toEqual(["GET /api", "GET /apis", NAMESPACE_LIST]);
    const warnings = await connectWarnings(provider);
    expect(transport.calls.map((entry) => entry.method).filter((line) => line.startsWith("POST"))).toHaveLength(6);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("do anything to every resource (* on *)");
  });

  test("a rejected token fails connect with the 401 sentence after one request, and closes the transport", async () => {
    const { provider, transport } = providerWith(() => statusAnswer(401, "Unauthorized"));
    expect(await rejection(provider.connect())).toBeInstanceOf(AuthenticationError);
    expect(transport.calls.map((entry) => entry.method)).toEqual(["GET /api"]);
    expect(transport.closed()).toBe(1);
  });

  test("a 1.27 cluster is refused with the sentence naming the floor, after discovery alone", async () => {
    const groups = discoveryList(
      [
        {
          name: "authentication.k8s.io",
          versions: [
            {
              version: "v1beta1",
              resources: [resource("selfsubjectreviews", "SelfSubjectReview", "Cluster", { verbs: ["create"] })],
            },
          ],
        },
      ],
      "apidiscovery.k8s.io/v2beta1",
    );
    const { provider, transport } = providerWith(fakeCluster({ groups }));
    expect(((await rejection(provider.connect())) as Error).message).toBe(VERSION_FLOOR_SENTENCE);
    expect(transport.calls.map((entry) => entry.method)).toEqual(["GET /api", "GET /apis"]);
    expect(transport.closed()).toBe(1);
  });

  test("a refused connection is refused before any transport is built", async () => {
    // A token with a Bearer prefix, which Studio adds itself.
    const { provider, transport } = providerWith(fakeCluster(), {
      connection: { password: `Bearer ${crypto.randomUUID()}` },
    });
    expect(await rejection(provider.connect())).toBeInstanceOf(DatabaseConfigError);
    expect(transport.built).toEqual([]);
  });

  test("each open is a session of its own, and its close closes its transport once", async () => {
    const transport = recordingKubernetesTransport(fakeCluster(SHOP));
    const first = servedProvider(transport);
    const second = servedProvider(transport);
    await first.connect();
    await second.connect();
    expect(transport.built).toHaveLength(2);
    await first.disconnect();
    expect(transport.closed()).toBe(1);
    await second.disconnect();
    expect(transport.closed()).toBe(2);
  });

  test("an open whose call was stopped before it began builds no transport and sends nothing", async () => {
    // An already-aborted signal never fires its abort again, so the open reads it before it builds anything. Studio's
    // host and the SDK's serve refuse such a call before they call the open (`checkCallStart`), so the record is
    // called here directly, as a caller that skipped that check reaches it.
    const stop = new AbortController();
    stop.abort();
    const transport = recordingKubernetesTransport(fakeCluster(SHOP));
    const record = kubernetesProviderImpl({ createTransport: transport.factory });
    const thrown = await rejection(record.open(openContext({ signal: stop.signal })));
    const refused = (thrown as Error).cause;
    expect(refused).toBeInstanceOf(KubernetesTransportFailure);
    expect((refused as KubernetesTransportFailure).failureKind).toBe("aborted");
    expect((refused as Error).message).toBe("The open was stopped before anything was sent to the API server.");
    expect(transport.built).toEqual([]);
    expect(transport.calls).toEqual([]);
  });

  test("a stop of the open's call during discovery ends the open: nothing more is sent and the transport is closed", async () => {
    const stop = new AbortController();
    let reached: () => void = () => {};
    const atDiscovery = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const server = fakeCluster(SHOP);
    const { provider, transport } = providerWith(
      (request, line) => {
        if (line !== "GET /apis") return server(request, line);
        reached();
        return new Promise((_resolve, reject) => {
          request.signal?.addEventListener("abort", () => reject(new Error("socket destroyed")), { once: true });
        });
      },
      { signal: stop.signal },
    );
    const opening = provider.connect();
    await atDiscovery;
    const sent = transport.calls.length;
    stop.abort();
    // The race's timer does not settle the open: the open's outcome is awaited as a plain value, then asserted.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stillOpening = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("still opening after 2 s"), 2_000);
    });
    const outcome = await Promise.race([
      opening.then(
        () => "opened",
        () => "ended",
      ),
      stillOpening,
    ]);
    clearTimeout(timer);
    expect(outcome).toBe("ended");
    expect(transport.calls).toHaveLength(sent);
    expect(transport.closed()).toBe(1);
  });
});

describe("the open's cautions", () => {
  test("an open over more than 1,000 namespaces names the capped list, as the manifest declares it", async () => {
    const lists = { ...SHOP.lists, "/api/v1/namespaces": manyRows("ns", 1_001) };
    const { provider } = providerWith(fakeCluster({ lists }));
    await provider.connect();
    expect(provider.opened().cautions).toEqual([{ id: "namespaces-capped" }]);
    expect(await connectWarnings(provider)).toEqual([
      "This cluster lists more than 1,000 namespaces, so the tree shows the first 1,000; list the ones to show in the connection's Namespaces field.",
    ]);
  });
});

describe("the namespace walk Test Connection runs", () => {
  test("a server answering empty pages with a fresh continue token is stopped, and connect answers", async () => {
    let lists = 0;
    const answer = fakeCluster(SHOP);
    const { provider, transport } = providerWith((request, line) => {
      if (!line.startsWith("GET /api/v1/namespaces?")) return answer(request, line);
      lists += 1;
      return jsonAnswer({ kind: "Table", columnDefinitions: [], rows: [], metadata: { continue: `t${lists}` } });
    });
    expect(((await rejection(provider.connect())) as Error).message).toBe(EMPTY_PAGES_SENTENCE);
    expect(lists).toBe(KUBERNETES_MAX_EMPTY_PAGES);
    expect(transport.closed()).toBe(1);
  });
});

describe("Test Connection's check", () => {
  test("answers legacy's credential warning byte for byte, naming the Default namespace", async () => {
    const { provider } = providerWith(fakeCluster({ ...SHOP, allows: () => true }), {
      connection: { database: "shop" },
    });
    await provider.connect();
    expect(await provider.testConnectionCautions()).toEqual([
      {
        id: "held-rights",
        text: "This connection's identity may run commands in pods (create pods/exec in the namespace shop); open exec sessions on clusters before 1.35 (get pods/exec in the namespace shop); reach every node's kubelet API (get nodes/proxy); do anything to every resource (* on *); read every Secret value in the namespace shop (list secrets); read every Secret value in the cluster (list secrets). Studio stays read-only and never uses these rights, but a token bound to view or studio-reader is safer.",
      },
    ]);
  });

  test("answers legacy's could-not-check and namespace warnings byte for byte, in legacy's order", async () => {
    const server = fakeCluster({ ...SHOP, forbidden: ["/api/v1/namespaces"] });
    const { provider } = providerWith(
      (request, line) => (line === REVIEW ? statusAnswer(403, "Forbidden") : server(request, line)),
      { connection: { database: "shop" } },
    );
    await provider.connect();
    expect(await provider.testConnectionCautions()).toEqual([
      {
        id: "rights-unchecked",
        text: "Studio could not check which rights this identity holds: This connection's identity may not create selfsubjectaccessreviews.authorization.k8s.io in the cluster (403 Forbidden).",
      },
      {
        id: "namespaces-unlisted",
        text: "This identity may not list namespaces, so the tree shows the Default namespace (shop) alone; list the others in the connection's Namespaces field.",
      },
    ]);
  });

  test("answers only its own words: no server message and no part of the token reaches a caution", async () => {
    const server = fakeCluster(SHOP);
    const { provider } = providerWith((request, line) =>
      line === REVIEW
        ? jsonAnswer(
            { kind: "Status", status: "Failure", message: `leaked-status-message ${jwt}`, reason: "Forbidden" },
            403,
          )
        : server(request, line),
    );
    await provider.connect();
    const texts = JSON.stringify(await provider.testConnectionCautions());
    expect(texts).toContain("Studio could not check which rights this identity holds");
    expect(texts).not.toContain("leaked-status-message");
    for (const segment of jwt.split(".")) expect(texts).not.toContain(segment);
    // An error that is no failure of the package's, which the package's transport never raises, carries no words of
    // the package's, so it is no caution of the check's: the check raises it, and Studio shows its own caution that the
    // check did not finish, never this error's words.
    const broken = providerWith((request, line) => {
      if (line === REVIEW) throw new Error(`leaked-socket-text ${jwt}`);
      return server(request, line);
    });
    await broken.provider.connect();
    const raised = await rejection(broken.provider.testConnectionCautions());
    expect((raised as Error).message).toContain("leaked-socket-text");
  });

  test("answers a review that fails on the way, a timeout or a reset, as legacy's could-not-check warning with that failure's sentence", async () => {
    // Legacy's connect sent the reviews and failed whole on such a failure. Here the open has succeeded, so the check
    // answers legacy's could-not-check warning with the failure's own sentence, never a throw, and the person keeps
    // the reason.
    const server = fakeCluster(SHOP);
    const failingOnTheWay = (failure: unknown) =>
      providerWith((request, line) => {
        if (line === REVIEW) throw failure;
        return server(request, line);
      });
    const reset = failingOnTheWay(
      KUBERNETES_FAILURES.failure("network", "The request failed before a complete response arrived (ECONNRESET)"),
    );
    await reset.provider.connect();
    expect(await reset.provider.testConnectionCautions()).toEqual([
      {
        id: "rights-unchecked",
        text: "Studio could not check which rights this identity holds: The request failed before a complete response arrived (ECONNRESET)",
      },
    ]);
    const timedOut = failingOnTheWay(
      KUBERNETES_FAILURES.failure("timeout", "the SDK's sentence, reworded by errors.ts"),
    );
    await timedOut.provider.connect();
    const [caution, ...rest] = await timedOut.provider.testConnectionCautions();
    expect(rest).toEqual([]);
    expect(caution?.id).toBe("rights-unchecked");
    expect(caution?.text).toMatch(
      /^Studio could not check which rights this identity holds: The API server did not answer the request to .+ within \d+(\.\d+)? s\.$/,
    );
  });

  test("sends the six reviews on the check alone, never on an open", async () => {
    const { provider, transport } = providerWith(fakeCluster(SHOP));
    await provider.connect();
    expect(transport.calls.filter((entry) => entry.method === REVIEW)).toEqual([]);
    expect(await provider.testConnectionCautions()).toEqual([]);
    expect(transport.calls.filter((entry) => entry.method === REVIEW)).toHaveLength(6);
  });
});

describe("the console", () => {
  test("pages the list form of a get, and pages it through the prepared statement", async () => {
    const { provider, transport } = providerWith(fakeCluster(SHOP), { connection: { database: "shop" } });
    await provider.connect();
    const answer = await provider.execute("kubectl get pods", { limit: 50, offset: 0 });
    expect(answer.pageApplied).toBe(true);
    expect(answer.boundApplied).toBeUndefined();
    expect(transport.calls.at(-1)?.method).toBe("GET /api/v1/namespaces/shop/pods?limit=50&includeObject=None");
    const [result] = answer.results;
    expect(result?.columns.map((column) => column.name)).toEqual(["Name", "Ready", "Status", "Age"]);
    const unpaged = await provider.execute("kubectl version", { limit: 50, offset: 50 });
    expect(unpaged.pageApplied).toBe(false);
  });

  test("an unpaged list past 5,000 rows says the provider bounded it", async () => {
    const lists = { ...SHOP.lists, "/api/v1/namespaces/shop/pods": manyRows("p", 5_001) };
    const { provider } = providerWith(fakeCluster({ lists }), { connection: { database: "shop" } });
    await provider.connect();
    const answer = await provider.execute("get pods", { unlimited: true });
    expect(answer.boundApplied).toBe(true);
    expect(answer.pageApplied).toBe(false);
    expect(answer.results[0]?.rowCount).toBe(5_000);
    expect(answer.warnings[0]?.message).toContain("more than 5,000 objects");
  });

  test("a refused statement sends nothing, and is refused before send", async () => {
    const { provider, transport } = providerWith(fakeCluster(SHOP));
    await provider.connect();
    const before = transport.calls.length;
    const refused = await rejection(provider.query("kubectl delete pod web-1"));
    expect(refused).toBeInstanceOf(RefusedBeforeSendError);
    expect((refused as Error).message).toContain("it is not read-only");
    // The host reads it as a refusal before send, outcome not-sent, in the parser's own sentence.
    const read = refusalOf(await provider.refusedExecute("kubectl delete pod web-1"));
    expect(read).toEqual({ kind: "refused-before-send", outcome: "not-sent", message: (refused as Error).message });
    expect(transport.calls).toHaveLength(before);
  });

  test("a cancel stops the run and answers the cancel sentence; an unknown id answers false", async () => {
    const answer = fakeCluster(SHOP);
    let started: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { provider } = providerWith(
      (request, line) => {
        if (!line.startsWith("GET /api/v1/namespaces/shop/pods?")) return answer(request, line);
        started();
        return new Promise((_resolve, reject) => {
          request.signal?.addEventListener("abort", () => reject(new Error("socket destroyed")), { once: true });
        });
      },
      { connection: { database: "shop" } },
    );
    await provider.connect();
    const running = provider.query("get pods", "run-1");
    await waiting;
    expect(await provider.cancelQuery("run-1")).toBe(true);
    expect(await rejection(running)).toBeInstanceOf(QueryCancelledError);
    expect(await provider.cancelQuery("run-1")).toBe(false);
  });

  test("a failure that is not a cancel passes as it was raised", async () => {
    const { provider } = providerWith(fakeCluster({ ...SHOP, forbidden: ["/api/v1/namespaces/shop/pods"] }), {
      connection: { database: "shop" },
    });
    await provider.connect();
    const refused = await rejection(provider.query("get pods", "run-2"));
    expect(refused).toBeInstanceOf(QueryError);
    expect((refused as Error).message).toBe(
      "This connection's identity may not list pods in the namespace shop (403 Forbidden).",
    );
  });

  test("a Secret's data reaches no answer, on the editor's console or the agent's read", async () => {
    const answer = fakeCluster({
      ...SHOP,
      objects: { "/api/v1/namespaces/shop/secrets/db": markerSecret("db") },
    });
    const statement = "get secret db -n shop -o yaml";
    const editor = providerWith(answer, { connection: { database: "shop" } });
    await editor.provider.connect();
    const shown = JSON.stringify(await editor.provider.query(statement));
    expect(shown).toContain("db");
    expect(shown).not.toContain(secretMarker);
    const agent = providerWith(answer, { connection: { database: "shop" }, policy: AGENT_STATEMENTS });
    await agent.provider.connect();
    const read = JSON.stringify(await agent.provider.queryReadOnly(statement, BUDGET));
    expect(read).not.toContain(secretMarker);
  });
});

const BUDGET = { statementTimeoutMs: 10_000, maxResultRows: 200, maxResultBytes: 262_144 };

describe("queryReadOnly", () => {
  test("reads under the profile, masked, while query() on the same provider is unmasked", async () => {
    const deployment = {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "web", namespace: "shop" },
      spec: {
        template: {
          spec: {
            containers: [{ name: "web", image: "nginx:1.27", env: [{ name: "MARKER_ENV", value: marker.envValue }] }],
          },
        },
      },
    };
    const answer = fakeCluster({ ...SHOP, objects: { "/apis/apps/v1/namespaces/shop/deployments/web": deployment } });
    const statement = "get deploy web -n shop -o yaml";
    const agent = providerWith(answer, { policy: AGENT_STATEMENTS });
    await agent.provider.connect();
    const machine = JSON.stringify((await agent.provider.queryReadOnly(statement, BUDGET)).rows);
    const editor = providerWith(answer);
    await editor.provider.connect();
    const shown = JSON.stringify((await editor.provider.query(statement)).rows);
    expect(machine).toContain("MARKER_ENV");
    expect(machine).not.toContain(marker.envValue);
    expect(machine).toContain(MACHINE_REDACTED);
    expect(shown).toContain(marker.envValue);
    expect(shown).not.toContain(MACHINE_REDACTED);
  });

  test("query() never sets the machine context: its answer is the editor's, past the agent's row budget", async () => {
    const lists = { ...SHOP.lists, "/api/v1/namespaces/shop/pods": manyRows("p", 600) };
    const editor = providerWith(fakeCluster({ lists }));
    await editor.provider.connect();
    const result = await editor.provider.query("get pods -n shop");
    expect(result.rowCount).toBe(600);
    expect(result.warnings ?? []).toEqual([]);
    // The same statement on the agent's path is refused rather than truncated past its 200 rows.
    const agent = providerWith(fakeCluster({ lists }), { policy: AGENT_STATEMENTS });
    await agent.provider.connect();
    const refused = await rejection(agent.provider.queryReadOnly("get pods -n shop", BUDGET));
    expect(refusalOf(refused).message).toContain("Read-only execution exceeded the row budget");
    expect((refused as QueryError).kind).toBe("row-budget-refusal");
  });

  test("a list-form get under the host's page of one row past the budget answers its rows", async () => {
    const lists = { ...SHOP.lists, "/api/v1/namespaces/shop/pods": manyRows("p", 3) };
    const { provider } = providerWith(fakeCluster({ lists }), { policy: AGENT_STATEMENTS });
    await provider.connect();
    const result = await provider.queryReadOnly("get pods -n shop", BUDGET);
    expect(result.rowCount).toBe(3);
  });

  test("a non-zero offset is refused before anything is sent, in legacy's words", async () => {
    // Legacy's read-only bridge refused an offset its prepare did not apply, and the agent's read is never paged, so
    // its first rows would be answered as the page the offset names.
    const { provider, transport } = providerWith(fakeCluster(SHOP), { policy: AGENT_STATEMENTS });
    await provider.connect();
    const before = transport.calls.length;
    const statements = ["get pods -n shop", "version"];
    const refused = await Promise.all(
      statements.map((statement) => rejection(provider.queryReadOnly(statement, BUDGET, "execute", 50))),
    );
    for (const error of refused) {
      expect(error).toBeInstanceOf(RefusedBeforeSendError);
      expect((error as Error).message).toBe(
        'The "kubernetes" provider did not apply offset 50 to this statement, so Studio did not send it: its first rows would have been answered as the page that offset names.',
      );
    }
    expect(transport.calls).toHaveLength(before);
    expect((await provider.queryReadOnly("get pods -n shop", BUDGET, "execute", 0)).rowCount).toBe(1);
  });

  test("an estimated plan is refused before anything is sent", async () => {
    const { provider, transport } = providerWith(fakeCluster(SHOP), { policy: AGENT_STATEMENTS });
    await provider.connect();
    const before = transport.calls.length;
    const refused = await rejection(provider.queryReadOnly("get pods -n shop", BUDGET, "estimate-plan"));
    expect((refused as Error).message).toBe(MACHINE_ESTIMATE_SENTENCE);
    expect(transport.calls).toHaveLength(before);
  });

  test("the agent's read runs reads only: a write, a watch and the paging line are refused before any request", async () => {
    const { provider, transport } = providerWith(fakeCluster(SHOP), { policy: AGENT_STATEMENTS });
    await provider.connect();
    const before = transport.calls.length;
    const texts = [
      "kubectl delete pod web-1 -n shop",
      "kubectl get pods -n shop -w",
      "kubectl get pods -n shop\n# libredb:page offset=0 limit=5",
    ];
    const refused = await Promise.all(texts.map((text) => rejection(provider.queryReadOnly(text, BUDGET))));
    expect(refused.map((error) => (error as QueryError).kind)).toEqual(texts.map(() => "refused-before-send"));
    expect(transport.calls).toHaveLength(before);
  });
});

describe("the tree", () => {
  test("containers, counts, listings, descriptions and the YAML view go through the session", async () => {
    const { provider } = providerWith(fakeCluster(SHOP), { connection: { database: "shop" } });
    await provider.connect();
    expect((await provider.listContainers()).map((container) => container.name)).toEqual([
      "Cluster",
      "default",
      "shop",
    ]);
    expect((await provider.countObjects(["shop"])).pods).toEqual({ count: 1 });
    expect(await provider.listObjects(["shop"], "pods")).toEqual([
      { path: ["shop", "pod/web-1"], name: "web-1", kind: "pods" },
    ]);
    expect((await provider.describeObject(["shop", "pod/web-1"], "pods")).columns).toEqual([]);
    expect(await provider.describeObjects(["shop"], "pods")).toEqual({ details: [] });
    const document = await provider.readObjectSource(["shop", "pod/web-1"], "pods");
    expect(document.parts[0]).toMatchObject({ language: "yaml" });
  });
});

describe("monitoring", () => {
  test("health reads /readyz, then /version, and nothing else", async () => {
    const { provider, transport } = providerWith(fakeCluster(SHOP));
    await provider.connect();
    const before = transport.calls.length;
    await provider.getHealth();
    expect(transport.calls.slice(before).map((entry) => entry.method)).toEqual(["GET /readyz", "GET /version"]);
  });

  test("a failing health check on a connected session keeps it", async () => {
    let ready = true;
    const answer = fakeCluster(SHOP);
    const { provider, transport } = providerWith((request, line) =>
      line === "GET /readyz" && !ready ? statusAnswer(503, "ServiceUnavailable") : answer(request, line),
    );
    await provider.connect();
    ready = false;
    expect(((await rejection(provider.getHealth())) as Error).message).toContain(
      "(HTTP 503, reason ServiceUnavailable)",
    );
    expect(transport.closed()).toBe(0);
    expect((await provider.listContainers()).length).toBeGreaterThan(0);
  });

  test("the overview reads through the session", async () => {
    const { provider } = providerWith(
      fakeCluster({ ...SHOP, lists: { ...SHOP.lists, "/api/v1/nodes": [{ name: "n1" }] } }),
    );
    await provider.connect();
    expect(await provider.getOverview()).toMatchObject({
      version: "v1.35.5+k3s1",
      tableCount: 2,
      databaseSize: "1 node",
    });
  });
});
