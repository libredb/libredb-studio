import { PERMISSIONS } from "@/components/agent/permission-labels";
import type { LoginCatalogFacts } from "@/lib/catalog/client-catalog";
import { LIVE_CHANNELS, LIVE_PLATFORMS } from "@/lib/distribution/channels.generated";
import { DEPLOY_GROUP_LABELS, DEPLOY_GROUP_ORDER } from "@/lib/distribution/deploy-groups";

/** The word beside a count of engines: a server can have one in use. */
const engineNoun = (count: number): string => (count === 1 ? "engine" : "engines");

/**
 * The two permissions a person gives the agent, under the names of its permission menu, for `agentExecutionEngines`
 * engines it reads.
 *
 * The descriptions are pinned to `docs/AGENT.md` and the split is load-bearing: an agent that only suggests
 * executes nothing on any engine, one that reads executes read-only and only on an engine whose
 * record Studio grants agent execution. The engine count in the second line is the login page's
 * prop, counted on the server from the served records (`loginCatalogFacts` in
 * src/lib/catalog/served-client-catalog.ts), so an engine granted agent execution updates this
 * claim without a copy edit - and the count of permissions below is this array's length, never a typed "2".
 *
 * A count rather than the engine names: the names used to be listed here, and each engine
 * the agent came to read added a word until the hero no longer fit a 1280x800 screen
 * without scrolling. The names stay in the posture popover.
 *
 * `tests/components/LoginPage.test.tsx` pins the claim rather than the wording: dropping a
 * permission, or naming an engine the agent cannot read, fails CI.
 */
function agentPermissions(agentExecutionEngines: number): readonly { label: string; detail: string }[] {
  return [
    { label: PERMISSIONS["suggest-only"].name, detail: "drafts one statement, runs nothing" },
    {
      label: PERMISSIONS["read-data"].name,
      detail: `runs read-only on ${agentExecutionEngines} ${engineNoun(agentExecutionEngines)}`,
    },
  ];
}

/**
 * Three claims, three derived numbers, nothing else.
 *
 * This replaces the four feature cards that used to sit here. The cards said the same
 * things at four different lengths, which is what made the panel ragged: the agent card ran
 * to four lines while the engine card ran to two, so the 2x2 grid never had a baseline.
 * A number, a noun and one qualifying line give each claim the same shape, and the reader
 * can compare them at a glance instead of reading four paragraphs.
 *
 * Every count is derived, never typed. That is the whole point of issue #425:
 * "7+" was written when the answer was 7, and it stayed while the answer became 11.
 */
/**
 * The three claims of `catalog`, the login page's engine facts, shared by both login surfaces
 * so they cannot drift: the desktop hero renders them as a three-column figure, the mobile
 * block joins the same strings into one line.
 */
export function heroClaims(
  catalog: LoginCatalogFacts,
): readonly { key: string; value: number; unit: string; detail: string }[] {
  const permissions = agentPermissions(catalog.agentExecutionEngines);
  return [
    {
      key: "engines",
      // The served engines whose location is external, not the showcase length. The two
      // differ by one and the one is the embedded store: it is a provider this app carries,
      // not a database anyone points us at, so counting it here claimed one external engine
      // more than the product has and put this page one out of step with the number
      // README.md publishes. The pill for it stays - it is a provider the connection picker
      // offers - marked as embedded so the reader can see why the pills outnumber the claim
      // by exactly one.
      value: catalog.databaseEngines,
      unit: `database ${engineNoun(catalog.databaseEngines)}`,
      detail: "one client, one workspace, every one of them",
    },
    {
      key: "channels",
      value: LIVE_CHANNELS.length,
      unit: "install channels",
      detail: DEPLOY_GROUP_ORDER.map((group) => DEPLOY_GROUP_LABELS[group]).join(", "),
    },
    {
      key: "agent",
      value: permissions.length,
      unit: "agent permissions",
      detail: permissions.map(({ label, detail }) => `${label}: ${detail}`).join(" · "),
    },
  ];
}

/**
 * The workstation and server operating systems, taken from `LIVE_PLATFORMS`.
 *
 * Filtered rather than rendered whole, and the filter is the point: `container`,
 * `kubernetes` and `cloud` are already the first three channel groups above, so printing
 * them again here would say Containers and Kubernetes twice in adjacent lines. What is left
 * is the question this line answers and the claim above cannot - whether the machine in
 * front of you can run it.
 */
const OS_PLATFORM_LABELS: Record<string, string> = { linux: "Linux", macos: "macOS", windows: "Windows" };
const OS_PLATFORMS = LIVE_PLATFORMS.filter((platform) => platform in OS_PLATFORM_LABELS);

interface HeroProofProps {
  /** The login page's engine facts, composed on the server from the served records. */
  catalog: LoginCatalogFacts;
}

export function HeroProof({ catalog }: HeroProofProps) {
  const claims = heroClaims(catalog);

  return (
    // `space-y-1`, and no wider: the agent claim's detail states the count of engines the
    // agent reads, from the page's props, and at 1280x800 the login page fits without
    // scrolling (#541) with a few pixels to spare, so a wider gap here, or one more wrapped
    // line in the detail, scrolls it. Why the claim should stop growing with the engine list is backlog U139.
    <div className="space-y-1">
      <dl data-testid="hero-proof" className="grid grid-cols-3 gap-x-6 gap-y-2 select-none">
        {claims.map((claim) => (
          <div key={claim.key} className="space-y-0.5">
            <dt className="flex items-baseline gap-1.5">
              <span className="text-2xl xl:text-3xl font-semibold text-white tabular-nums tracking-tight">
                {claim.value}
              </span>
              <span className="text-xs text-fg-tertiary">{claim.unit}</span>
            </dt>
            <dd
              // `leading-snug`, not `leading-normal`: at 1280x800 the agent detail wraps to
              // six lines, which at 12px pay 9px for the wider leading, and the row this
              // cell sets is the row the page's 800px budget feels. The 1.375 leading still
              // reads as prose at this size.
              className="text-xs text-fg-tertiary leading-snug"
              data-testid={claim.key === "agent" ? "agent-claim" : undefined}
            >
              {claim.detail}
            </dd>
          </div>
        ))}
      </dl>

      <p data-testid="platform-line" className="text-xs text-fg-tertiary select-none">
        Runs on {OS_PLATFORMS.map((platform) => OS_PLATFORM_LABELS[platform]).join(" · ")}
      </p>
    </div>
  );
}
