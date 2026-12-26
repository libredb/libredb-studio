"use client";

import { RefreshCw, Search } from "lucide-react";
import { useRef, useState } from "react";
import { Time } from "@/components/admin/providers/screen-parts";
import { canBeCopied } from "@/components/admin/settings/copy-choices";
import { CopyDialog } from "@/components/admin/settings/CopyDialog";
import { CopyToStudio, ENVIRONMENT_HEADING, EnvironmentLines } from "@/components/admin/settings/EnvironmentLines";
import { HISTORY_HEADING } from "@/components/admin/settings/history-texts";
import { GoingBackNotice, HistoryCard } from "@/components/admin/settings/HistoryCard";
import { RevertDialog } from "@/components/admin/settings/RevertDialog";
import { bySettingGroup, matchingSettings } from "@/components/admin/settings/setting-groups";
import { AgentCard } from "@/components/admin/settings/AgentCard";
import { McpCard } from "@/components/admin/settings/McpCard";
import { ModelCard } from "@/components/admin/settings/ModelCard";
import type { EditedRow } from "@/components/admin/settings/SettingField";
import { PlaceLink } from "@/components/admin/settings/PlaceLink";
import { SettingsCard } from "@/components/admin/settings/SettingsCard";
import { isAboutPage, RequestNotice, SignInElsewhere, StoreNotices } from "@/components/admin/settings/SettingsNotices";
import { RECORD_HEADING, SettingsRecordPanel } from "@/components/admin/settings/SettingsRecordPanel";
import { SettingsTable } from "@/components/admin/settings/SettingsTable";
import { useKeptFocus } from "@/components/admin/settings/use-kept-focus";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { type AdminSettings, useAdminSettings } from "@/hooks/use-admin-settings";
import { useEnvironmentCopy } from "@/hooks/use-environment-copy";
import { useGoingBack } from "@/hooks/use-going-back";
import type { SettingGroup, SettingRow, SettingsRecord } from "@/lib/settings/answer";

const HEADING = "settings-heading";
const cardId = (group: SettingGroup) => `settings-card-${group}`;

const EVERY_SETTING = "Every setting of this server: what it was given, or what applies without it.";
const IN_ENVIRONMENT = "set its variable in the environment of the server and restart Studio.";

/** What the cards of some groups say under their heading. */
const INTROS: Partial<Record<SettingGroup, string>> = {
  "rate-limits":
    "A window that is already running keeps its end, also when you shorten it. To let a refused person in now, raise the limit above what they have used, or save 0 until the window has ended.",
  mcp: "MCP runs once it is on and has an address and a label. Changing the address or the label ends every MCP token made before.",
};

/**
 * Every setting of the server (GET /api/admin/settings): cards for those that are changed here, and below them all of
 * them by group and with a search, each with its value or that it is set and where the value comes from. Above the cards
 * stands what holds for every one: why nothing can be saved, what is the matter with the store, and the decision about
 * stored settings that are not in force.
 */
export function SettingsTab() {
  const edit = useAdminSettings();
  const { view, refresh } = edit;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const canEdit = view.kind === "ready" && view.answer.readOnly === null;

  function retry() {
    refresh();
    // The button goes away with the failure it stands under, and focus would fall to the page.
    headingRef.current?.focus();
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 id={HEADING} ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-fg outline-none">
          Settings
        </h2>
        <p className="text-xs text-fg-tertiary">
          {canEdit
            ? `${EVERY_SETTING} A change saved in a card needs no restart. To change any other setting, ${IN_ENVIRONMENT}`
            : `${EVERY_SETTING} To change one, ${IN_ENVIRONMENT}`}
        </p>
        {view.kind === "ready" && <SavedLast record={view.answer.record} />}
      </div>
      <SettingsBody edit={edit} onRetry={retry} />
    </div>
  );
}

/** The version of the stored settings in force, and who saved it. */
function SavedLast({ record }: { record: SettingsRecord }) {
  if (record.state !== "applied" || record.at === null) return null;
  return (
    <p className="text-xs text-fg-tertiary">
      {`Version ${record.version}, saved by ${record.by} on `}
      <Time iso={record.at} />
      {". "}
      <PlaceLink place={HISTORY_HEADING} className="text-brand underline underline-offset-4 hover:text-brand-bright">
        History
      </PlaceLink>
    </p>
  );
}

function SettingsBody({ edit: page, onRetry }: { edit: AdminSettings; onRetry: () => void }) {
  const { view } = page;
  const keepFocus = useKeptFocus(page.saving);
  const goingBack = useGoingBack(page);
  const copying = useEnvironmentCopy(page, ENVIRONMENT_HEADING, keepFocus);
  // A card that waits for a new sign-in reads the settings when the tab is shown again, and one request runs at a time:
  // while the dialog is open, that is the look of the dialog, whichever of them asks first.
  const edit = copying.open === null ? page : { ...page, readAgain: copying.lookAgain };

  if (view.kind === "loading") {
    return (
      <div aria-busy="true" className="space-y-3">
        <span className="sr-only">Loading settings</span>
        <Skeleton className="h-9 w-full bg-fill-strong sm:w-72" />
        <Skeleton className="h-64 w-full bg-fill-strong" />
      </div>
    );
  }

  if (view.kind === "failed") {
    return (
      // A key of its own, so that each failure is a new element, which a screen reader announces.
      <div key="failed" role="alert" className="space-y-3">
        <p className="text-sm text-danger">{`The settings could not be read. ${view.sentence}`}</p>
        {view.next === "sign-in" ? (
          <SignInElsewhere onBack={onRetry} />
        ) : (
          <Button variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw aria-hidden className="size-3.5" />
            Try again
          </Button>
        )}
      </div>
    );
  }

  const { answer } = view;
  const { readOnly, record, settings } = answer;
  // Over a record nobody has read or decided about, a save would be refused.
  const isOff = readOnly !== null || record.state === "refused" || record.state === "unread";

  function decide(set: Readonly<Record<string, string>>, unset: readonly string[]) {
    keepFocus(HEADING);
    void edit.startOver(set, unset);
  }

  function readAgain(...targets: readonly string[]) {
    keepFocus(...targets);
    void edit.readAgain();
  }

  const readPageAgain = () => readAgain(RECORD_HEADING, HEADING);

  const cards = bySettingGroup(settings.filter((setting): setting is EditedRow => setting.control !== null));
  return (
    <>
      <StoreNotices answer={answer} isBusy={edit.saving} onReadAgain={readPageAgain} />
      <RequestNotice
        edit={edit}
        isHere={(notice) => record.state !== "refused" && isAboutPage(notice)}
        onReadAgain={readPageAgain}
      />
      <GoingBackNotice answer={answer} goingBack={goingBack} from="panel" />
      {record.state === "refused" && (
        <SettingsRecordPanel
          answer={answer}
          edit={edit}
          onDecide={decide}
          onGoBack={(version) => goingBack.open(version, "panel")}
          onReadAgain={readPageAgain}
        />
      )}
      {cards.map(({ group, label, settings: rows }) => {
        const id = cardId(group);
        const action = rows.some(canBeCopied) && (
          <CopyToStudio of={label} id={`${id}-copy`} onClick={() => copying.start(group, `${id}-copy`, id)} />
        );
        const card = { id, label, settings: rows, edit, isOff, action };
        if (group === "ai") return <ModelCard key={group} {...card} answer={answer} onReadAgain={readPageAgain} />;
        if (group === "agent") return <AgentCard key={group} {...card} answer={answer} modelCard={cardId("ai")} />;
        const intro = INTROS[group];
        return group === "mcp" ? (
          <McpCard key={group} {...card} intro={intro} answer={answer} onReadAgain={readPageAgain} />
        ) : (
          <SettingsCard key={group} {...card} intro={intro} />
        );
      })}
      <EnvironmentLines
        answer={answer}
        copied={copying.copied}
        onCopy={(opener) => copying.start(null, opener, HEADING)}
      />
      {copying.open !== null && (
        <CopyDialog
          open={copying.open}
          answer={answer}
          copying={copying}
          isBusy={edit.saving}
          hasDrafts={Object.keys(edit.drafts).length > 0}
        />
      )}
      <h3 className="text-base font-semibold text-fg">All settings</h3>
      <SettingsList settings={settings} cards={readOnly === null ? cards.map(({ group }) => group) : []} />
      {readOnly === null && (
        <HistoryCard
          answer={answer}
          goingBack={goingBack}
          isBusy={edit.saving}
          onReadAgain={() => readAgain(HISTORY_HEADING)}
        />
      )}
      {goingBack.asked !== null && (
        <RevertDialog
          asked={goingBack.asked}
          answer={answer}
          goingBack={goingBack}
          isPageBusy={edit.saving}
          drafts={edit.drafts}
          focusAfter={[RECORD_HEADING, goingBack.asked.from === "history" ? HISTORY_HEADING : HEADING]}
        />
      )}
    </>
  );
}

function SettingsList({ settings, cards }: { settings: readonly SettingRow[]; cards: readonly SettingGroup[] }) {
  const [query, setQuery] = useState("");
  const found = matchingSettings(settings, query);

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative sm:w-72">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-subtle"
          />
          <Input
            type="search"
            aria-label="Search settings"
            placeholder="Search settings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-9 border-hairline-strong bg-panel dark:bg-panel pl-9"
          />
        </div>
        <p aria-live="polite" className="text-xs text-fg-tertiary sm:ml-auto">
          {found.length === settings.length
            ? `${settings.length} settings`
            : `${found.length} of ${settings.length} settings`}
        </p>
      </div>
      {found.length === 0 && (
        <p className="text-sm break-words text-fg-tertiary">{`No setting matches "${query.trim()}".`}</p>
      )}
      {bySettingGroup(found).map(({ group, label, settings: rows }) => (
        <section key={group} className="space-y-2">
          <h4 id={`settings-${group}`} className="text-sm font-semibold text-fg">
            {label}
          </h4>
          <SettingsTable
            labelledBy={`settings-${group}`}
            settings={rows}
            changedIn={cards.includes(group) ? { id: cardId(group), label } : null}
          />
        </section>
      ))}
    </>
  );
}
