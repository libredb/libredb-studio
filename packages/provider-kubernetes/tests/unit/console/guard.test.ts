/**
 * The confirmation gate's view of a kubectl statement, ported from Studio's legacy guard test with its titles: what
 * the parser refuses is refused with the same sentence before anything is sent; a read is sent. The read-only reach
 * titles are the package's own: the command table holds only reads, and the guard refuses every command that writes,
 * every flag outside a command's column and every connection flag, on every command of the table.
 */
import { describe, expect, test } from "bun:test";
import {
  commandSpec,
  connectionFlagSentence,
  KUBECTL_COMMAND_TABLE,
  KUBECTL_SENTENCES,
  type KubectlCommandName,
  notInV1FlagSentence,
  notReadOnlySentence,
} from "../../../src/commands";
import { kubectlRefusal } from "../../../src/guard";
import { PAGING_CLAUSE_SENTENCE } from "../../../src/paging";
import { parseKubectl } from "../../../src/parse";

describe("kubectlRefusal", () => {
  test.each([
    "kubectl delete pod web",
    "kubectl exec -it pod/x -- sh",
    "kubectl get pods -o jsonpath='{.items[*].metadata.name}'",
    "kubectl logs -f deploy/web",
    "kubectl get events --sort-by=.lastTimestamp",
    "kubectl get all -n shop",
    "kubectl get pods --token=abc",
    "get pods | head",
    "get pods\nget nodes",
    "",
  ])("%j is refused with the parser's own sentence", (text) => {
    const parsed = parseKubectl(text);
    expect(parsed.ok).toBe(false);
    expect(kubectlRefusal(text)).toBe(parsed.ok ? "unreachable" : parsed.refusal.message);
  });

  test("a read is sent", () => {
    expect(kubectlRefusal("kubectl get pods -n shop")).toBeUndefined();
    expect(kubectlRefusal("$ kubectl describe deployment/web -n shop")).toBeUndefined();
    expect(kubectlRefusal("kubectl get pods\n# libredb:page offset=0 limit=5")).toBeUndefined();
  });

  test("a paging line typed under a statement that cannot page is refused as the provider refuses it", () => {
    expect(kubectlRefusal("kubectl describe pod web\n# libredb:page offset=0 limit=5")).toBe(PAGING_CLAUSE_SENTENCE);
  });
});

/** kubectl's commands that write, run code or open a tunnel, and the subcommands that do, as kubectl groups them. */
const KUBECTL_WRITES = [
  "create",
  "expose",
  "run",
  "set",
  "edit",
  "delete",
  "scale",
  "autoscale",
  "certificate",
  "cordon",
  "uncordon",
  "drain",
  "taint",
  "apply",
  "patch",
  "replace",
  "label",
  "annotate",
  "debug",
  "exec",
  "attach",
  "cp",
  "port-forward",
  "proxy",
  "rollout restart",
  "rollout undo",
  "rollout pause",
  "rollout resume",
  "auth reconcile",
] as const;

/** kubectl's global flags that choose the cluster, the identity or the client's own files. */
const KUBECTL_CONNECTION_FLAGS = [
  "--kubeconfig",
  "--context",
  "--cluster",
  "--user",
  "--token",
  "--server",
  "-s",
  "--as",
  "--as-group",
  "--as-uid",
  "--as-user-extra",
  "--username",
  "--password",
  "--certificate-authority",
  "--client-certificate",
  "--client-key",
  "--insecure-skip-tls-verify",
  "--tls-server-name",
  "--cache-dir",
  "--kuberc",
  "-v",
  "--v",
] as const;

/** One statement each command of the table admits as it stands, so a refusal of it with a flag is the flag's. */
const ADMITTED: Readonly<Record<KubectlCommandName, string>> = {
  get: "kubectl get pods",
  describe: "kubectl describe pod web",
  logs: "kubectl logs web",
  "top pod": "kubectl top pod",
  "top node": "kubectl top node",
  events: "kubectl events",
  "api-resources": "kubectl api-resources",
  "api-versions": "kubectl api-versions",
  explain: "kubectl explain pods",
  "auth can-i": "kubectl auth can-i get pods",
  "auth whoami": "kubectl auth whoami",
  version: "kubectl version",
};

/** Flags of kubectl's writing commands that no command of the table holds. */
const WRITE_FLAGS = ["--dry-run", "--force", "--grace-period", "--overwrite", "--cascade", "--filename"];

describe("the read-only reach", () => {
  test("the command table holds kubectl's reads only, and none of the commands that write, run code or open a tunnel", () => {
    const commands = KUBECTL_COMMAND_TABLE.map((entry) => entry.command);
    expect(Object.keys(ADMITTED).sort()).toEqual([...commands].sort());
    for (const command of commands) {
      const writes: readonly string[] = KUBECTL_WRITES;
      expect(writes).not.toContain(command);
      expect(writes).not.toContain(command.split(" ")[0]);
      expect(kubectlRefusal(ADMITTED[command])).toBeUndefined();
    }
  });

  test("the guard refuses every command that writes, runs code or opens a tunnel, as not read-only", () => {
    for (const write of KUBECTL_WRITES) {
      expect(kubectlRefusal(`kubectl ${write} web`)).toBe(notReadOnlySentence(write));
      expect(kubectlRefusal(`kubectl -n shop ${write} web`)).toBe(notReadOnlySentence(write));
    }
  });

  test("the guard refuses every flag outside a command's column, on every command, naming the flag", () => {
    const longs = new Set(
      [...KUBECTL_COMMAND_TABLE.flatMap((entry) => commandSpec(entry.command).flags)].map((spec) => `--${spec.name}`),
    );
    const shorts = new Set(
      KUBECTL_COMMAND_TABLE.flatMap((entry) => commandSpec(entry.command).flags)
        .filter((spec) => spec.shorthand !== undefined)
        .map((spec) => `-${spec.shorthand}`),
    );
    for (const entry of KUBECTL_COMMAND_TABLE) {
      const column = commandSpec(entry.command).flags;
      const held = new Set(
        column.flatMap((spec) =>
          spec.shorthand === undefined ? [`--${spec.name}`] : [`--${spec.name}`, `-${spec.shorthand}`],
        ),
      );
      for (const spelling of [...longs, ...shorts, ...WRITE_FLAGS]) {
        if (held.has(spelling)) continue;
        const expected =
          entry.command === "describe" && (spelling === "-l" || spelling === "--selector")
            ? KUBECTL_SENTENCES.describeOne
            : notInV1FlagSentence(spelling, entry.command);
        expect(kubectlRefusal(`${ADMITTED[entry.command]} ${spelling}=value`)).toBe(expected);
      }
    }
  });

  test("the guard refuses every connection flag, before or after the command, on every command", () => {
    for (const command of KUBECTL_COMMAND_TABLE.map((entry) => entry.command)) {
      const [, ...words] = ADMITTED[command].split(" ");
      for (const spelling of KUBECTL_CONNECTION_FLAGS) {
        expect(kubectlRefusal(`${ADMITTED[command]} ${spelling}=value`)).toBe(connectionFlagSentence(spelling));
        expect(kubectlRefusal(`kubectl ${spelling}=value ${words.join(" ")}`)).toBe(connectionFlagSentence(spelling));
      }
    }
  });
});
